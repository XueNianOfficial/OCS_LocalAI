import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, get } from 'node:http'
import { Store } from '../src/store.js'
import { makeServer } from '../src/server.js'

const question = { title: '地球的天然卫星是？', type: 'single', options: ['木星', '月球'] }
const source = { title: '天文资料', url: 'https://example.org/moon', snippet: '月球围绕地球公转。' }

async function listen(t, server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server[Symbol.asyncDispose]())
  return 'http://127.0.0.1:' + server.address().port
}

async function fixture(t) {
  const calls = []
  const upstream = await listen(t, createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : {}
    calls.push({ path: req.url, auth: req.headers.authorization, body })
    const json = value => res.end(JSON.stringify(value))
    if (req.url.endsWith('/models')) return json({ data: [{ id: 'test-model' }] })
    if (req.url === '/search') {
      if (body.query.includes('降级')) {
        res.statusCode = 503
        return json({ error: req.headers.authorization })
      }
      return json({ results: [{ title: source.title, url: source.url, content: source.snippet }] })
    }
    if (req.url === '/v1/chat/completions') {
      const content = JSON.stringify({ answers: ['B'], explanation: '模型解析' })
      return json({ choices: [{ message: { content } }] })
    }
    res.writeHead(404).end()
  }))
  const store = new Store(':memory:')
  const origin = await listen(t, makeServer(store))
  t.after(() => store.close())
  const model = { type: 'openai', baseUrl: upstream + '/v1', model: 'test-model', apiKey: 'model-secret' }
  const search = { type: 'tavily', baseUrl: upstream, apiKey: 'search-secret', enabled: true }
  async function api(path, body, status = 200) {
    const res = await fetch(origin + '/api/' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'X-Local-UI': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })
    const text = await res.text()
    assert.doesNotMatch(text, /model-secret|search-secret/)
    assert.equal(res.status, status, path + ' ' + text.slice(0, 150))
    return JSON.parse(text)
  }
  return { origin, calls, model, search, api }
}

test('控制台只接受本机 Host、同源及带标记的管理请求', async t => {
  const { origin, api } = await fixture(t)
  assert.equal((await fetch(origin + '/health')).status, 200)
  const url = origin + '/api/integrations'
  assert.equal((await fetch(url)).status, 403)
  const headers = { 'X-Local-UI': '1', Origin: 'https://example.org' }
  assert.equal((await fetch(url, { headers })).status, 403)
  const req = get(url, { headers: { 'X-Local-UI': '1', Host: 'example.org' } })
  const [response] = await once(req, 'response')
  response.resume()
  assert.equal(response.statusCode, 403)
  const { ocs, mcp } = await api('integrations')
  assert.equal(ocs[0].url, origin + '/ocs/answer')
  assert.match(mcp.mcpServers['ocs-local-ai'].args[0], /mcp\.js$/)
})

test('OCS 配置可探测，密钥轮换后旧请求被拒，本地命中和未配置错误均不联网', async t => {
  const { api, calls } = await fixture(t)
  const { ocs: [config] } = await api('integrations')
  const post = (q, headers = config.headers) => fetch(config.url, {
    method: config.method, headers, body: JSON.stringify(q)
  })
  assert.equal((await fetch(config.url, { method: 'HEAD' })).status, 200)
  assert.equal((await post(question, {})).status, 401)
  const miss = await (await post(question)).json()
  assert.equal(miss.code, 0)
  assert.equal(miss.answer, undefined)
  const { examples } = await api('state')
  const q = examples.find(row => row.type === 'single')
  const result = await (await post({ ...q, options: q.options.join('\n') })).json()
  assert.equal(result.code, 1)
  assert.equal(result.source, 'local')
  assert.deepEqual(Function(config.handler)()(result), [q.title, '队列', { ai: false }])
  await api('rotate', {})
  assert.equal((await post(q)).status, 401)
  const { ocs: [updated] } = await api('integrations')
  assert.equal((await post(q, updated.headers)).status, 200)
  assert.equal(calls.length, 0)
})

test('已保存的供应商密钥仅在地址匹配时复用，控制台响应不回传密钥', async t => {
  const { api, calls, model, search } = await fixture(t)
  await api('model', model)
  await api('search', search)
  const state = await api('state')
  for (const kind of ['model', 'search']) {
    const active = state[kind].profiles.find(p => p.id === state[kind].active)
    assert.equal(active.hasKey, true)
    assert.equal('apiKey' in active, false)
  }
  await api('integrations')
  const saved = { ...model, apiKey: undefined }
  assert.deepEqual(await api('models', saved), { models: ['test-model'] })
  await api('models', { ...saved, baseUrl: model.baseUrl + '/other' }, 400)
  await api('search/test', { ...search, apiKey: undefined, baseUrl: search.baseUrl + '/other', query: '月球' }, 400)
  const result = await api('search/test', { ...search, apiKey: undefined, query: '月球' })
  assert.deepEqual(result.sources, [source])
  assert.deepEqual(calls.map(c => c.auth), ['Bearer model-secret', 'Bearer search-secret'])
})

test('OCS 未命中时调用模型，换序后仍可命中缓存并按客户端记录历史', async t => {
  const { api, model, calls } = await fixture(t)
  await api('model', model)
  const { ocs: [config] } = await api('integrations')
  const response = await fetch(config.url, {
    method: config.method, headers: config.headers,
    body: JSON.stringify({ ...question, options: 'A. 木星\nB. 月球' })
  })
  const ai = await response.json()
  assert.equal(ai.source, 'ai')
  assert.equal(ai.answer, '月球')
  const cached = await api('answer', { ...question, options: ['月球', '木星'] })
  assert.equal(cached.source, 'local')
  assert.deepEqual(cached.answers, ['月球'])
  assert.equal(calls.length, 1)
  assert.equal(calls[0].body.model, model.model)
  const history = await api('history')
  assert.deepEqual(history.items.map(item => [item.client, item.source]), [['web', 'local'], ['ocs', 'ai']])
  const bank = await api('bank?q=' + encodeURIComponent(question.title))
  assert.equal(bank.total, 1)
  assert.equal(bank.items[0].id, cached.bankId)
})

test('联网仅检索题干，摘要送入模型，提供商报错后保留警告并继续作答', async t => {
  const { api, model, search, calls } = await fixture(t)
  await api('model', model)
  await api('search', search)
  const answer = await api('answer', question)
  assert.deepEqual(answer.sources, [source])
  assert.equal(calls[0].body.query, question.title)
  const prompt = JSON.parse(calls[1].body.messages.at(-1).content)
  assert.equal(prompt.references[0].snippet, source.snippet)
  const fallback = await api('answer', { ...question, title: '降级测试' })
  assert.match(fallback.warning, /503/)
  assert.deepEqual(fallback.sources, [])
  assert.deepEqual(fallback.answers, ['月球'])
  assert.equal((await api('answer', { ...question, web: false })).source, 'local')
  assert.deepEqual(calls.map(c => c.path), ['/search', '/v1/chat/completions', '/search', '/v1/chat/completions'])
})

test('批量导入失败时回滚新增和修改，成功导入后可本地作答', async t => {
  const { api, calls } = await fixture(t)
  const row = { ...question, answers: ['月球'] }
  const { id } = await api('bank', row)
  const more = { title: 'HTTP 测试填空', type: 'completion', answers: ['甲', '乙'] }
  const invalid = [{ ...row, answers: ['木星'] }, more, { ...row, answers: ['太阳'] }]
  const { error } = await api('bank/import', { items: invalid }, 400)
  assert.match(error, /第 3 题/)
  assert.equal((await api('bank?q=HTTP')).total, 0)
  assert.deepEqual((await api('answer', question)).answers, ['月球'])
  assert.deepEqual(await api('bank/import', { items: [row, more] }), { imported: 2 })
  assert.deepEqual((await api('answer', { title: more.title })).answers, more.answers)
  const edited = await api('bank', { ...row, id, explanation: '已复核' })
  assert.equal(edited.id, id)
  assert.equal((await api('answer', question)).explanation, '已复核')
  assert.equal(calls.length, 0)
})
