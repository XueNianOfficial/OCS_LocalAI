const preset = (id, label, baseUrl, defaultModel, requiresKey = true) =>
  ({ id, label, baseUrl, defaultModel, requiresKey });

export const PROVIDERS = [
  preset('ollama', 'Ollama', 'http://127.0.0.1:11434', 'qwen3:4b', false),
  preset('lmstudio', 'LM Studio', 'http://127.0.0.1:1234/v1', '', false),
  preset('deepseek', 'DeepSeek', 'https://api.deepseek.com', 'deepseek-flash'),
  preset('qwen', '通义千问', 'https://dashscope.aliyuncs.com/compatible-mode/v1', 'qwen-plus'),
  preset('siliconflow', '硅基流动', 'https://api.siliconflow.cn/v1', 'Qwen/Qwen3-8B'),
  preset('moonshot', 'Kimi', 'https://api.moonshot.cn/v1', 'kimi-k3.1-pro'),
  preset('openai', 'OpenAI', 'https://api.openai.com/v1', 'gpt-5-mini'),
  preset('gemini', 'Google Gemini', 'https://generativelanguage.googleapis.com/v1beta', 'gemini-3.8-flash'),
  preset('anthropic', 'Anthropic Claude', 'https://api.anthropic.com/v1', 'claude-haiku-4-5'),
  preset('openrouter', 'OpenRouter', 'https://openrouter.ai/api/v1', 'openai/gpt-5-mini'),
  preset('custom', '自定义 OpenAI 兼容', 'http://127.0.0.1:1234/v1', '', false)
];

function field(value, label, max) {
  if (typeof value !== 'string' || value.length > max || /[\x00-\x1f\x7f]/.test(value)) {
    throw new Error(`${label} 格式无效`);
  }
  return value.trim();
}

export function normalizeProvider(input) {
  const spec = PROVIDERS.find(p => p.id === input?.type);
  if (!spec) throw new Error('请选择支持的模型供应商');
  const raw = field(input.baseUrl ?? '', 'API 地址', 2048) || spec.baseUrl;
  const url = URL.parse(raw);
  if (!url || !/^https?:\/\/[^/]/i.test(raw) || /[\\\s?#@]/.test(raw)) {
    throw new Error('请填写 HTTP(S) API 基础地址，不要包含账号、查询参数或片段');
  }
  const apiKey = field(input.apiKey ?? '', 'API Key', 4096);
  if (/[^\x21-\x7e]/.test(apiKey)) throw new Error('API Key 含无效字符');
  const local = /^(?:localhost|\[::1\]|(?:127|10|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.[\d.]+)$/.test(url.hostname);
  if (apiKey && url.protocol === 'http:' && !local) {
    throw new Error('发送 API Key 到公网服务需使用 HTTPS 地址');
  }
  const baseUrl = url.href.replace(/\/+$/, '');
  const model = field(input.model ?? spec.defaultModel, '模型名称', 512);
  return { type: spec.id, baseUrl, apiKey, model };
}

function headersFor({ type, apiKey }) {
  if (!apiKey) {
    if (PROVIDERS.find(p => p.id === type).requiresKey) throw new Error('请先填写模型供应商的 API Key');
    return {};
  }
  if (type === 'gemini') return { 'x-goog-api-key': apiKey };
  if (type === 'anthropic') return { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' };
  return { Authorization: `Bearer ${apiKey}` };
}

// Some Qwen reasoning models require streaming. Keep only final answer deltas.
function decode(text) {
  if (!/^data:/m.test(text)) return JSON.parse(text);
  let content = '', finish_reason;
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const data = line.slice(5).trim();
    if (data === '[DONE]') return { choices: [{ message: { content }, finish_reason }] };
    const chunk = JSON.parse(data);
    if (chunk.error) throw new Error();
    const choice = chunk.choices?.[0];
    content += choice?.delta?.content ?? '';
    finish_reason = choice?.finish_reason ?? finish_reason;
  }
  throw new Error();
}

const statusHints = {
  400: '请检查模型名称和请求参数', 401: '请检查 API Key', 402: '请检查余额',
  403: '请检查访问权限', 404: '请检查 API 地址和模型名称', 429: '请检查配额或稍后重试'
};

async function request(provider, path, signal, body) {
  const headers = headersFor(provider);
  if (body) headers['Content-Type'] = 'application/json';
  let response, text;
  try {
    response = await fetch(provider.baseUrl + path, {
      method: body ? 'POST' : 'GET', headers, body: JSON.stringify(body), signal, redirect: 'manual'
    });
    if (response.ok) {
      const chunks = [];
      let size = 0;
      for await (const chunk of response.body ?? []) {
        size += chunk.length;
        if (size > 8 * 1024 * 1024) throw new RangeError();
        chunks.push(chunk);
      }
      text = Buffer.concat(chunks).toString('utf8');
    } else {
      await response.body?.cancel();
    }
  } catch (error) {
    if (signal.aborted) throw new Error(signal.reason?.name === 'TimeoutError' ? '模型服务请求超时' : '模型请求已取消');
    if (error instanceof RangeError) throw new Error('模型服务响应过大');
    throw new Error('无法连接模型服务，请检查 API 地址和服务状态');
  }
  // Provider error bodies may echo credentials and question text.
  if (!response.ok) {
    const code = response.status;
    const hint = code < 400 ? '已阻止重定向，请填写最终 API 地址' : statusHints[code] || '请稍后重试';
    throw new Error(`模型服务返回 HTTP ${code}，${hint}`);
  }
  let result;
  try {
    result = decode(text);
  } catch {
    throw new Error('模型服务返回的内容无法解析，请检查 API 地址或协议');
  }
  if (result?.error) throw new Error('模型服务报告错误，请检查模型名称和访问权限');
  const stop = result?.choices?.[0]?.finish_reason ?? result?.done_reason ??
    result?.stop_reason ?? result?.candidates?.[0]?.finishReason;
  if (['length', 'max_tokens', 'MAX_TOKENS'].includes(stop)) {
    throw new Error('模型输出达到长度上限，回答不完整，请精简题目或切换模型');
  }
  return result;
}

function deadline(signal, ms) {
  const timeout = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export async function listModels(input, { signal } = {}) {
  const provider = normalizeProvider(input);
  const { type } = provider;
  const limit = deadline(signal, 15_000);
  const models = new Set();
  let path = type === 'ollama' ? '/api/tags' : '/models';
  const visited = new Set();
  while (path) {
    if (visited.has(path) || visited.size >= 20) throw new Error('模型列表分页异常');
    visited.add(path);
    const res = await request(provider, path, limit);
    const rows = type === 'ollama' || type === 'gemini' ? res?.models : res?.data;
    if (!Array.isArray(rows)) throw new Error('无法识别模型列表，可手动填写模型名称');
    for (const item of rows) {
      let name = item?.id;
      if (type === 'ollama') name = item?.name ?? item?.model;
      if (type === 'gemini') {
        const methods = item?.supportedGenerationMethods;
        if (Array.isArray(methods) && !methods.includes('generateContent')) continue;
        if (typeof item?.name !== 'string') continue;
        name = item.name.replace(/^models\//, '');
      }
      if (typeof name === 'string' && name.trim()) models.add(name.trim());
    }
    path = '';
    if (type === 'gemini' && res.nextPageToken) path = '/models?pageToken=' + encodeURIComponent(res.nextPageToken);
    if (type === 'anthropic' && res.has_more && res.last_id) path = '/models?after_id=' + encodeURIComponent(res.last_id);
  }
  return [...models];
}

export async function chat(input, { system = '', user, signal }) {
  const provider = normalizeProvider(input);
  const { type, model } = provider;
  if (!model) throw new Error('请先选择或填写模型名称');
  const limit = deadline(signal, 120_000);
  const messages = [{ role: 'user', content: user }];
  let answer;
  if (type === 'gemini') {
    const name = encodeURIComponent(model.replace(/^models\//, ''));
    const res = await request(provider, `/models/${name}:generateContent`, limit, {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: user }] }]
    });
    answer = res?.candidates?.[0]?.content?.parts;
  } else if (type === 'anthropic') {
    const res = await request(provider, '/messages', limit, { model, system, messages, max_tokens: 4096 });
    answer = res?.content;
  } else {
    if (system) messages.unshift({ role: 'system', content: system });
    const path = type === 'ollama' ? '/api/chat' : '/chat/completions';
    const res = await request(provider, path, limit, { model, messages, stream: type === 'qwen' });
    answer = type === 'ollama' ? res?.message?.content : res?.choices?.[0]?.message?.content;
  }
  if (Array.isArray(answer)) {
    answer = answer.filter(p => !p?.thought && (!p?.type || p.type === 'text')).map(p => p?.text).join('');
  }
  if (typeof answer !== 'string' || !answer.trim()) throw new Error('模型未返回文本，请检查所选模型是否支持对话');
  return answer.trim();
}
