import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { PROVIDERS, normalizeProvider, listModels, chat } from '../src/providers.js';

const prompt = { system: '请简答', user: '1 + 1 等于多少？' };
const apiKey = 'local-test-key';

async function mock(t, ...replies) {
  const calls = [];
  const server = createServer(async (req, res) => {
    let body = '';
    req.setEncoding('utf8');
    for await (const chunk of req) body += chunk;
    calls.push({ method: req.method, url: req.url, headers: req.headers, body: body && JSON.parse(body) });
    const reply = replies.shift();
    if (typeof reply === 'function') return reply(res);
    res.end(typeof reply === 'string' ? reply : JSON.stringify(reply));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  return { calls, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

test('预设地址有效，拒绝未知供应商、含密钥的 URL 和不安全的公网传输', () => {
  for (const p of PROVIDERS) {
    assert.deepEqual(normalizeProvider({ type: p.id }), {
      type: p.id, model: p.defaultModel, baseUrl: p.baseUrl, apiKey: ''
    });
  }
  const config = { type: 'custom', model: ' org/model ', apiKey };
  assert.equal(normalizeProvider({ ...config, baseUrl: 'http://[::1]:1234/v1///' }).baseUrl, 'http://[::1]:1234/v1');
  assert.equal(normalizeProvider(config).model, 'org/model');
  assert.throws(() => normalizeProvider({ type: 'unknown' }), /供应商/);
  assert.throws(() => normalizeProvider({ ...config, apiKey: 'abc\r\nxyz' }), /API Key/);
  for (const baseUrl of ['file:///c:/', 'http:/abc', 'https://user:pwd@example.com',
    'https://example.com?q=key', 'https://example.com/#section', 'http://127.0.0.1.example.com']) {
    assert.throws(() => normalizeProvider({ ...config, baseUrl }), /地址/);
  }
});

test('OpenAI 兼容接口保留基础路径、去重模型名、按需携带凭据', async t => {
  const { baseUrl, calls } = await mock(t,
    { data: [{ id: 'text' }, {}, { id: 'text' }, { id: 'qwen/qwen' }] },
    { choices: [{ message: { content: ' 2 ' } }] },
    { data: [] });
  const p = { type: 'deepseek', apiKey, baseUrl: baseUrl + '/v1/', model: 'text' };
  assert.deepEqual(await listModels(p), ['text', 'qwen/qwen']);
  assert.equal(await chat(p, prompt), '2');
  assert.equal(calls[0].url, '/v1/models');
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].headers.authorization, 'Bearer ' + apiKey);
  assert.equal(calls[1].url, '/v1/chat/completions');
  assert.equal(calls[1].method, 'POST');
  assert.deepEqual(calls[1].body, {
    model: 'text', stream: false,
    messages: [{ role: 'system', content: prompt.system }, { role: 'user', content: prompt.user }]
  });
  assert.deepEqual(await listModels({ type: 'lmstudio', baseUrl }), []);
  assert.equal(calls[2].headers.authorization, undefined);
  await assert.rejects(chat({ type: 'lmstudio', baseUrl }, prompt), /模型名称/);
  await assert.rejects(listModels({ type: 'openai', baseUrl }), /API Key/);
  assert.equal(calls.length, 3);
});

test('Ollama 使用原生 tags 与非流式 chat，忽略思考内容', async t => {
  const { baseUrl, calls } = await mock(t,
    { models: [{ name: 'qwen:4b' }, { model: 'test' }] },
    { message: { thinking: '思考', content: '二' } });
  const p = { type: 'ollama', baseUrl, model: 'qwen:4b' };
  assert.deepEqual(await listModels(p), ['qwen:4b', 'test']);
  assert.equal(await chat(p, prompt), '二');
  assert.deepEqual(calls.map(c => c.url), ['/api/tags', '/api/chat']);
  assert.equal(calls[1].body.stream, false);
  assert.equal(calls[1].headers.authorization, undefined);
});

test('Gemini 按页筛选对话模型，密钥只在请求头中传输', async t => {
  const { baseUrl, calls } = await mock(t,
    { models: [{ name: 'models/embed', supportedGenerationMethods: ['embedContent'] }], nextPageToken: 'a&b' },
    { models: [{ name: 'models/flash', supportedGenerationMethods: ['generateContent'] }] },
    { candidates: [{ content: { parts: [{ thought: true, text: '思考' }, { text: '二' }] } }] });
  const p = { type: 'gemini', baseUrl, apiKey, model: 'models/flash' };
  assert.deepEqual(await listModels(p), ['flash']);
  assert.equal(await chat(p, prompt), '二');
  assert.deepEqual(calls.map(c => c.url), ['/models', '/models?pageToken=a%26b', '/models/flash:generateContent']);
  assert.ok(calls.every(c => c.headers['x-goog-api-key'] === apiKey));
  assert.equal(calls[2].body.systemInstruction.parts[0].text, prompt.system);
  assert.equal(calls[2].body.contents[0].parts[0].text, prompt.user);
});

test('Claude Messages 使用独立系统指令，合并文本块并忽略其他类型', async t => {
  const { baseUrl, calls } = await mock(t,
    { data: [{ id: 'one' }], has_more: true, last_id: 'one' },
    { data: [{ id: 'two' }] },
    { content: [{ type: 'thinking', text: '思考' }, { type: 'text', text: '答' }, { type: 'text', text: '二' }] });
  const p = { type: 'anthropic', baseUrl, apiKey, model: 'two' };
  assert.deepEqual(await listModels(p), ['one', 'two']);
  assert.equal(await chat(p, prompt), '答二');
  assert.deepEqual(calls.map(c => c.url), ['/models', '/models?after_id=one', '/messages']);
  assert.ok(calls.every(c => c.headers['x-api-key'] === apiKey && c.headers['anthropic-version']));
  assert.equal(calls[2].body.system, prompt.system);
  assert.deepEqual(calls[2].body.messages, [{ role: 'user', content: prompt.user }]);
});

test('千问只拼接最终回答，拒绝中途断开的 SSE 响应', async t => {
  const stream = [{ reasoning_content: '思考' }, { content: '答' }, { content: '二' }]
    .map(delta => 'data: ' + JSON.stringify({ choices: [{ delta }] }) + '\r\n\r\n').join('');
  const { baseUrl, calls } = await mock(t, stream + 'data: [DONE]\r\n', stream);
  const p = { type: 'qwen', baseUrl, apiKey };
  assert.equal(await chat(p, prompt), '答二');
  assert.equal(calls[0].body.stream, true);
  await assert.rejects(chat(p, prompt), /解析/);
});

test('不会把达到输出长度上限的半截回答写入后续流程', async t => {
  const { baseUrl } = await mock(t,
    { choices: [{ finish_reason: 'length', message: { content: '不完整' } }] },
    { done_reason: 'length', message: { content: '不完整' } },
    { stop_reason: 'max_tokens', content: [{ type: 'text', text: '不完整' }] },
    { candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: '不完整' }] } }] });
  for (const type of ['openai', 'ollama', 'anthropic', 'gemini']) {
    await assert.rejects(chat({ type, baseUrl, apiKey }, prompt), /回答不完整/);
  }
});

test('拒绝重定向、上游回显密钥的错误、空响应及无限分页', async t => {
  const page = { models: [], nextPageToken: 'repeated' };
  const { baseUrl, calls } = await mock(t,
    res => res.writeHead(307, { location: '/other' }).end(),
    res => res.writeHead(401).end(apiKey),
    { error: { message: apiKey } }, '<html>' + apiKey, {}, page, page);
  const p = { type: 'gemini', baseUrl, apiKey };
  for (const reason of [/重定向/, /401/, /报告错误/, /解析/, /未返回文本/]) {
    await assert.rejects(chat(p, prompt), error => reason.test(error.message) && !error.message.includes(apiKey));
  }
  await assert.rejects(listModels(p), /分页/);
  assert.equal(calls.length, 7);
  assert.ok(calls.every(c => c.url !== '/other'));
});

test('模型请求可取消，超时后不泄露上游信息', async t => {
  const { baseUrl } = await mock(t, () => {});
  const p = { type: 'ollama', baseUrl };
  await assert.rejects(listModels(p, { signal: AbortSignal.abort() }), /取消/);
  await assert.rejects(chat(p, { ...prompt, signal: AbortSignal.timeout(50) }), /超时/);
});
