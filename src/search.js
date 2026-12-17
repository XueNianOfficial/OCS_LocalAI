export const SEARCH_PROVIDERS = [
  { id: 'wikipedia', label: '中文维基百科', baseUrl: 'https://zh.wikipedia.org', requiresKey: false },
  { id: 'duckduckgo', label: 'DuckDuckGo', baseUrl: 'https://html.duckduckgo.com', requiresKey: false },
  { id: 'tavily', label: 'Tavily', baseUrl: 'https://api.tavily.com', requiresKey: true },
  { id: 'brave', label: 'Brave Search', baseUrl: 'https://api.search.brave.com/res/v1', requiresKey: true },
  { id: 'searxng', label: 'SearXNG', baseUrl: 'http://127.0.0.1:8080', requiresKey: false },
];

const MAX_BYTES = 1024 * 1024;
class SearchError extends Error {}

export function normalizeSearch(input = {}) {
  const type = input?.type ?? 'wikipedia';
  const preset = SEARCH_PROVIDERS.find(provider => provider.id === type);
  if (!preset) throw new SearchError('不支持的搜索服务。');
  const raw = input?.baseUrl ?? '';
  if (typeof raw !== 'string') throw new SearchError('搜索地址格式有误。');
  const address = raw.trim() || preset.baseUrl;
  const url = address.length <= 2048 && URL.parse(address);
  if (!url || !/^https?:\/\/[^/]/i.test(address) || !url.hostname || /[?#@\\\s]/.test(address)) {
    throw new SearchError('搜索地址须为 HTTP(S) 地址，不能包含账号、密码、查询参数或片段。');
  }
  if (preset.requiresKey && url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    throw new SearchError('携带搜索密钥的远程请求须使用 HTTPS。');
  }
  const key = preset.requiresKey ? input.apiKey ?? '' : '';
  if (typeof key !== 'string' || !/^[ -~]{0,2048}$/.test(key) || /\s/.test(key.trim())) {
    throw new SearchError('搜索 API Key 格式有误。');
  }
  const limit = Math.trunc(Number(input?.limit ?? 5));
  return {
    type, baseUrl: url.href.replace(/\/+$/, ''), apiKey: key.trim(),
    limit: Number.isFinite(limit) ? Math.max(1, Math.min(10, limit)) : 5,
    enabled: input?.enabled === true,
  };
}

// MediaWiki full-text search is sensitive to question boilerplate and unfilled blanks.
function wikiTerms(q) {
  const terms = q
    .replace(/^(?:请问|请简述|请说明|简述|试述|下列|以下)[，,\s]*/, '')
    .replace(/^哪(?:一?[个种项]|些)(?:属于|是|关于)?/, '')
    .replace(/是?[？?]+$|。+$/, '').trim()
    .replace(/(?:是(?:什[么麼]|谁|誰|哪(?:一?[个個种项]|些|里|裡)|多少)|有(?:哪些|多少)|叫什[么麼](?:名字)?)(?:呢|吗|嗎)?$/, '')
    .replace(/(?:遵循|采用|符合)?[“《「]|[”》」](?:原则)?|_{2,}/g, ' ')
    .replace(/\s+/g, ' ').trim();
  return terms || q;
}

function makeRequest(q, { type, baseUrl, apiKey, limit }) {
  const paths = { wikipedia: '/w/api.php', duckduckgo: '/html', tavily: '/search', brave: '/web/search', searxng: '/search' };
  const endpoint = baseUrl.endsWith(paths[type]) ? baseUrl : baseUrl + paths[type];
  const url = new URL(endpoint);
  const headers = { Accept: 'application/json', 'User-Agent': 'OCS-LocalAI/1.0 (personal study app)' };
  const options = { headers, redirect: 'manual' };
  if (type === 'wikipedia') {
    url.search = new URLSearchParams({ action: 'query', list: 'search', srsearch: wikiTerms(q), srlimit: limit, format: 'json' });
  } else if (type === 'duckduckgo') {
    headers.Accept = 'text/html';
    url.pathname += '/';
    url.searchParams.set('q', q);
  } else if (type === 'searxng') {
    url.search = new URLSearchParams({ q, format: 'json' });
  } else {
    options.method = 'POST';
    headers['Content-Type'] = 'application/json';
    if (type === 'tavily') {
      headers.Authorization = `Bearer ${apiKey}`;
      options.body = JSON.stringify({ query: q, search_depth: 'basic', max_results: limit });
    } else {
      headers['X-Subscription-Token'] = apiKey;
      options.body = JSON.stringify({ q, count: limit });
    }
  }
  return { url, options };
}

async function readResponse(response, type) {
  if (!response.ok || (type === 'duckduckgo' && response.status === 202)) {
    await response.body?.cancel();
    const status = response.status;
    if (status >= 300 && status < 400) throw new SearchError('搜索地址发生重定向，请填写最终地址。');
    if (type === 'duckduckgo' && [202, 403, 429].includes(status)) {
      throw new SearchError('DuckDuckGo 要求验证或限制访问，请稍后重试或切换搜索服务。');
    }
    if (type === 'searxng' && status === 403) {
      throw new SearchError('SearXNG 拒绝请求，请确认已在 search.formats 中启用 json。');
    }
    if (status === 401 || status === 403) throw new SearchError('搜索授权失败，请检查 API Key 和权限。');
    if (status === 429) throw new SearchError('搜索请求过于频繁或额度不足。');
    throw new SearchError(`搜索服务请求失败（HTTP ${status}）。`);
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body ?? []) {
    bytes += chunk.length;
    if (bytes > MAX_BYTES) throw new SearchError('搜索响应超过 1 MiB。');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const entities = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', hellip: '…', ndash: '–', mdash: '—' };
function decodeEntities(value) {
  return value.replace(/&(#[0-9]{1,7}|#x[0-9a-f]{1,6}|[a-z]{2,8});/gi, (match, entity) => {
    if (entity[0] !== '#') return entities[entity.toLowerCase()] ?? match;
    const n = Number(entity.slice(1).replace(/^x/i, '0x'));
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
  });
}

function plainText(value, size) {
  if (typeof value !== 'string') return '';
  return decodeEntities(value.replace(/<\/?[a-z][^<>]{0,256}>/gi, '')).replace(/\s+/g, ' ').trim().slice(0, size);
}

function parseDuckDuckGo(html) {
  if (/anomaly-modal|challenge-form/i.test(html)) throw new SearchError('DuckDuckGo 要求验证，请切换搜索服务。');
  const rows = [];
  let current;
  // Pair result links with their snippets. Never follow a link from the HTML.
  for (const anchor of html.split(/<a\s+/i).slice(1)) {
    const start = anchor.indexOf('>');
    const end = anchor.indexOf('</a>');
    if (start < 0 || end <= start) continue;
    const attrs = anchor.slice(0, start);
    const classes = /\bclass\s*=\s*["']([^"']*)/i.exec(attrs)?.[1].split(/\s+/);
    if (classes?.includes('result__a')) {
      current = null;
      const href = /\bhref\s*=\s*["']([^"']+)/i.exec(attrs)?.[1];
      if (!href) continue;
      const link = URL.parse(decodeEntities(href), 'https://duckduckgo.com');
      if (!link) continue;
      const url = /(^|\.)duckduckgo\.com$/i.test(link.hostname) ? link.searchParams.get('uddg') : link.href;
      if (!url) continue;
      current = { title: anchor.slice(start + 1, end), url };
      rows.push(current);
    } else if (current && classes?.includes('result__snippet')) {
      current.snippet = anchor.slice(start + 1, end);
    }
  }
  if (!rows.length && !/no-results|no results found/i.test(html)) {
    throw new SearchError('无法读取 DuckDuckGo 搜索结果，请切换搜索服务。');
  }
  return rows;
}

function collectResults(body, { type, baseUrl, limit }) {
  let rows;
  if (type === 'duckduckgo') {
    rows = parseDuckDuckGo(body);
  } else {
    let data;
    try { data = JSON.parse(body); } catch { throw new SearchError('搜索服务未返回有效 JSON，请检查接口地址。'); }
    if (type === 'wikipedia') rows = data?.query?.search;
    else if (type === 'brave') rows = data?.web?.results ?? (data?.query ? [] : null);
    else rows = data?.results;
  }
  if (!Array.isArray(rows)) throw new SearchError('无法解析搜索结果，请检查搜索服务的配置。');
  const results = [];
  const seen = new Set();
  for (const row of rows) {
    if (!row || typeof row.title !== 'string') continue;
    const raw = type === 'wikipedia' ? new URL('/wiki/' + encodeURIComponent(row.title), baseUrl).href : row.url;
    const link = typeof raw === 'string' && raw.length <= 2048 && URL.parse(raw);
    if (!link || !['https:', 'http:'].includes(link.protocol) || link.username || link.password || seen.has(link.href)) continue;
    seen.add(link.href);
    results.push({
      title: plainText(row.title, 180) || link.hostname,
      url: link.href,
      snippet: plainText(row.snippet ?? row.content ?? row.description, 600),
    });
    if (results.length === limit) break;
  }
  return results;
}

// The caller decides whether to search. Explicit tests can use a saved but disabled profile.
export async function searchWeb(query, config, { signal } = {}) {
  const settings = normalizeSearch(config);
  const provider = SEARCH_PROVIDERS.find(item => item.id === settings.type);
  if (provider.requiresKey && !settings.apiKey) throw new SearchError(`请先填写 ${provider.label} 的 API Key。`);
  const q = typeof query === 'string' && query.replace(/\s+/g, ' ').trim().slice(0, 300);
  if (!q) throw new SearchError('请输入搜索内容。');
  const timeout = AbortSignal.timeout(12000);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    combined.throwIfAborted();
    const { url, options } = makeRequest(q, settings);
    const response = await fetch(url, { ...options, signal: combined });
    return collectResults(await readResponse(response, settings.type), settings);
  } catch (error) {
    if (combined.aborted) {
      if (timeout.aborted) throw new SearchError('联网搜索超时，请稍后重试。');
      throw new DOMException('联网搜索已取消。', 'AbortError');
    }
    if (error instanceof SearchError) throw error;
    // Network and parser errors can contain the query or credentials.
    throw new SearchError(`无法访问 ${provider.label}，请检查网络或搜索服务地址。`);
  }
}
