import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createInterface } from 'node:readline'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Store } from '../src/store.js'

const script = fileURLToPath(new URL('../src/mcp.js',import.meta.url))
const metadata = {
  'io.modelcontextprotocol/protocolVersion':'2026-07-28',
  'io.modelcontextprotocol/clientCapabilities':{}
}

function client(t) {
  const base = resolve(tmpdir())
  const dir = mkdtempSync(join(base,'ocs-mcp-test-'))
  const store = new Store(dir)
  const child = spawn(process.execPath,[script],{ env:{...process.env,OCS_DATA_DIR:dir}, windowsHide:true })
  const closed = once(child,'close')
  const lines = createInterface({input:child.stdout})[Symbol.asyncIterator]()
  let stderr = ''
  child.stderr.setEncoding('utf8').on('data',s => { stderr += s })
  t.after(async () => {
    child.stdin.end()
    const timer = setTimeout(() => child.kill(),2500)
    const [code] = await closed
    clearTimeout(timer)
    store.close()
    assert.equal(dirname(dir),base)
    rmSync(dir,{recursive:true,maxRetries:3})
    assert.equal(code,0,stderr)
    assert.ok((await lines.next()).done,'Unexpected extra stdout')
  })
  const raw = text => child.stdin.write(text+'\n')
  const send = (id,method,params) => raw(JSON.stringify({ jsonrpc:'2.0', id, method, params }))
  async function next() {
    const { value,done } = await lines.next()
    assert.ok(!done,stderr)
    const response = JSON.parse(value)
    assert.equal(response.jsonrpc,'2.0')
    return response
  }
  async function request(id,method,params) {
    send(id,method,params)
    const message = await next()
    assert.equal(message.id,id)
    return message
  }
  return { store, raw, send, next, request }
}

for (const version of ['2025-11-25','2024-11-05']) {
  test('MCP stdio 初始化及本地题库共享 '+version,{timeout:10000},async t => {
    const { store, send, request } = client(t)
    const init = await request(0,'initialize',{protocolVersion:version,capabilities:{},clientInfo:{name:'test',version:'1'}})
    assert.equal(init.result.protocolVersion,version)
    assert.deepEqual(init.result.capabilities,{tools:{}})
    send(undefined,'notifications/initialized')
    const list = await request('list','tools/list')
    assert.deepEqual(list.result.tools.map(t => t.name),['answer_question','search_bank','web_search','list_models'])
    const title = '本机 MCP 子进程共享测试题'
    store.upsert({title,type:'short',answers:['共享成功']})
    const bank = await request(2,'tools/call',{name:'search_bank',arguments:{q:title,limit:1}})
    assert.equal(JSON.parse(bank.result.content[0].text).items[0].title,title)
    const {result} = await request(3,'tools/call',{name:'answer_question',arguments:{title,type:'short'}})
    const row = JSON.parse(result.content[0].text)
    assert.deepEqual(row.answers,['共享成功'])
    assert.equal(row.source,'local')
    assert.equal(store.list('history').items[0].client,'mcp')
    if (version === '2025-11-25') assert.deepEqual(result.structuredContent,row)
    else assert.equal(result.structuredContent,undefined)
  })
}

test('MCP 新协议按请求协商版本、验证元数据并区分协议错误和工具错误',{timeout:10000},async t => {
  const {request} = client(t)
  const params = {_meta:metadata}
  const {result} = await request('probe','server/discover',params)
  assert.ok(result.supportedVersions.includes('2026-07-28'))
  assert.equal(result.resultType,'complete')
  assert.equal(result._meta['io.modelcontextprotocol/serverInfo'].name,'ocs-local-ai')
  const badVersion = await request(2,'server/discover',{_meta:{...metadata,'io.modelcontextprotocol/protocolVersion':'2099-01-01'}})
  assert.equal(badVersion.error.code,-32022)
  assert.deepEqual(badVersion.error.data.supported,result.supportedVersions)
  assert.equal((await request(3,'tools/list')).error.code,-32602)
  assert.equal((await request(4,'tools/list',params)).result.tools.length,4)
  assert.equal((await request(5,'missing',params)).error.code,-32601)
  assert.equal((await request(6,'tools/call',{...params,name:'missing'})).error.code,-32602)
  let id = 6
  for (const [name,args] of [
    ['answer_question',{}], ['answer_question',{title:'x',options:[123]}],
    ['answer_question',{title:'x',web:'false'}], ['answer_question',{title:'x',type:'bad'}],
    ['search_bank',{limit:21}], ['search_bank',{limit:1.5}],
    ['web_search',{query:' '.repeat(5)}], ['list_models',{baseUrl:'https://invalid.example'}]
  ]) {
    const response = await request(++id,'tools/call',{...params,name,arguments:args})
    assert.equal(response.result.resultType,'complete')
    assert.ok(response.result.isError)
  }
})

test('MCP 异步工具使用实时配置，支持联网作答与取消，避免回显密钥',{timeout:15000},async t => {
  const {store,send,request} = client(t)
  const began = Promise.withResolvers(), cancelled = Promise.withResolvers()
  let stall = false
  const server = createServer(async (req,res) => {
    if (req.url === '/models') {
      if (!stall) return res.end('{"data":[{"id":"text-model"}]}')
      res.on('close',cancelled.resolve)
      began.resolve()
      return
    }
    if (req.url.startsWith('/search?')) {
      return res.end(JSON.stringify({results:[{title:'本地模拟网页',url:'https://example.org/',content:'参考值 42'}]}))
    }
    let body = ''
    req.setEncoding('utf8')
    for await (const chunk of req) body += chunk
    if (req.url !== '/chat/completions' || !body.includes('参考值 42')) return res.writeHead(400).end()
    res.end(JSON.stringify({choices:[{message:{content:'{"answers":["42"]}'}}]}))
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(() => { server.close(); server.closeAllConnections() })
  const baseUrl = 'http://127.0.0.1:'+server.address().port
  await request(0,'ping',{_meta:metadata})
  const apiKey = 'do-not-echo-this-key'
  store.save('model',{type:'custom',model:'text-model',apiKey,baseUrl})
  store.save('search',{type:'searxng',baseUrl})
  const models = await request(1,'tools/call',{_meta:metadata,name:'list_models'})
  assert.deepEqual(models.result.structuredContent.models,['text-model'])
  const web = await request(2,'tools/call',{_meta:metadata,name:'web_search',arguments:{query:'模拟检索'}})
  assert.equal(web.result.structuredContent.results[0].title,'本地模拟网页')
  const answer = await request(3,'tools/call',{_meta:metadata,name:'answer_question',arguments:{title:'模拟联网作答',web:true}})
  assert.deepEqual(answer.result.structuredContent.answers,['42'])
  assert.equal(answer.result.structuredContent.sources[0].url,'https://example.org/')
  assert.ok(!JSON.stringify([models,web,answer]).includes(apiKey))
  stall = true
  send('pending','tools/call',{_meta:metadata,name:'list_models'})
  await began.promise
  send(undefined,'notifications/cancelled',{requestId:'pending'})
  await cancelled.promise
  assert.equal((await request(4,'ping',{_meta:metadata})).result.resultType,'complete')
})

test('MCP 限制行大小，错误后继续处理后续消息',{timeout:10000},async t => {
  const {raw,next,request} = client(t)
  raw('{"invalid"')
  assert.equal((await next()).error.code,-32700)
  raw('[]')
  assert.equal((await next()).error.code,-32600)
  raw('大'.repeat(200000))
  assert.equal((await next()).error.code,-32600)
  assert.deepEqual((await request(7,'ping')).result,{})
})
