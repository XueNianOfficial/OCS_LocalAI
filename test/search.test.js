import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSearch, searchWeb } from '../src/search.js';

test('search is opt-in, limits results, and discards keys for keyless services', () => {
  assert.deepEqual(normalizeSearch(), {
    type: 'wikipedia', baseUrl: 'https://zh.wikipedia.org', apiKey: '', limit: 5, enabled: false,
  });
  assert.deepEqual(normalizeSearch({ type: 'searxng', baseUrl: 'http://localhost:8080/', apiKey: 'secret', limit: '50', enabled: true }), {
    type: 'searxng', baseUrl: 'http://localhost:8080', apiKey: '', limit: 10, enabled: true,
  });
  assert.equal(normalizeSearch({ limit: -1 }).limit, 1);
  assert.equal(normalizeSearch({ enabled: 'false' }).enabled, false);
  assert.throws(() => normalizeSearch({ type: 'fake' }), /不支持/);
  for (const baseUrl of ['file:///tmp', 'bad url', 'https://user:secret@localhost', 'https://example.org/?token=secret', 'http://example.org']) {
    assert.throws(() => normalizeSearch({ type: 'tavily', baseUrl }), /HTTP/);
  }
  assert.throws(() => normalizeSearch({ type: 'brave', apiKey: 'bad\nheader' }), /Key/);
});

test('Wikipedia searches in Chinese, removes markup and links to the article', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({
    query: { search: [{ title: '月球', snippet: '地球的<span class="searchmatch">卫星</span>。' }] },
  }));
  assert.deepEqual(await searchWeb('  请问，地球的\n 天然卫星是什么？  ', { limit: 2 }), [
    { title: '月球', snippet: '地球的卫星。', url: 'https://zh.wikipedia.org/wiki/%E6%9C%88%E7%90%83' },
  ]);
  const [url] = fetch.mock.calls[0].arguments;
  assert.equal(url.pathname, '/w/api.php');
  assert.equal(url.searchParams.get('srsearch'), '地球的 天然卫星');
  assert.equal(url.searchParams.get('srlimit'), '2');
});

test('DuckDuckGo pairs snippets and unwraps result URLs without requesting the destinations', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(`
    <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fa&amp;rut=x">A &amp; B</a>
    <a class="result__url" href="https://example.org/a">example.org</a>
    <a href="https://example.org/a" class="result__snippet"><b>甲</b>&#x4e59;&nbsp;类</a>
    <a href="https://example.org/b" class='result__a'>C</a>
    <a class="result__snippet">内容</a>`));
  assert.deepEqual(await searchWeb('A+B', { type: 'duckduckgo' }), [
    { title: 'A & B', snippet: '甲乙 类', url: 'https://example.org/a' },
    { title: 'C', snippet: '内容', url: 'https://example.org/b' },
  ]);
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(fetch.mock.calls[0].arguments[0].href, 'https://html.duckduckgo.com/html/?q=A%2BB');
});

for (const [type, endpoint, auth, body, json] of [
  ['tavily', 'https://api.tavily.com/search', { Authorization: 'Bearer token' },
    { query: 'abc', search_depth: 'basic', max_results: 1 },
    { results: [{ title: 'A', url: 'https://example.org/', content: 'test' }] }],
  ['brave', 'https://api.search.brave.com/res/v1/web/search', { 'X-Subscription-Token': 'token' },
    { q: 'abc', count: 1 },
    { web: { results: [{ title: 'A', url: 'https://example.org/', description: '<strong>test</strong>' }] } }],
]) {
  test(`${type} sends credentials only in headers`, async t => {
    const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(json));
    await assert.rejects(searchWeb('abc', { type }), /Key/);
    assert.deepEqual(await searchWeb('abc', { type, apiKey: 'token', limit: 1 }), [
      { title: 'A', url: 'https://example.org/', snippet: 'test' },
    ]);
    assert.equal(fetch.mock.callCount(), 1);
    const [url, options] = fetch.mock.calls[0].arguments;
    assert.equal(url.href, endpoint);
    assert.equal(options.redirect, 'manual');
    assert.equal(options.method, 'POST');
    assert.deepEqual(JSON.parse(options.body), body);
    for (const [key, value] of Object.entries(auth)) assert.equal(options.headers[key], value);
  });
}

test('SearXNG supports a local subpath, ignores unsafe and duplicate links, and bounds output', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ results: [
    { title: 'unsafe', url: 'javascript:alert(1)' },
    { title: 'unsafe', url: 'https://name:secret@example.org/' },
    { title: 'A', url: 'https://example.org', content: 'A' },
    { title: 'duplicate', url: 'https://example.org/' },
    { title: 'B', url: 'https://example.org/b', content: 'B'.repeat(700) },
    { title: 'C', url: 'https://example.org/c' },
  ] }));
  const rows = await searchWeb('字'.repeat(1000), { type: 'searxng', baseUrl: 'http://[::1]:8080/app/search', limit: 2 });
  assert.deepEqual(rows.map(row => row.title), ['A', 'B']);
  assert.equal(rows[1].snippet.length, 600);
  const [url] = fetch.mock.calls[0].arguments;
  assert.equal(url.pathname, '/app/search');
  assert.equal(url.searchParams.get('format'), 'json');
  assert.equal(url.searchParams.get('q').length, 300);
});

test('upstream errors are actionable without reflecting a secret or falling back to another provider', async t => {
  const cases = [
    ['duckduckgo', new Response('challenge', { status: 202 }), /验证/],
    ['duckduckgo', new Response('<form id="challenge-form">'), /验证/],
    ['searxng', new Response('private', { status: 403 }), /search.formats/],
    ['brave', Response.redirect('https://other.example/private'), /重定向/],
    ['brave', new Response('private', { status: 401 }), /授权/],
    ['brave', new Response('private'), /JSON/],
    ['brave', new Response('x'.repeat(1024 * 1024 + 1)), /1 MiB/],
    ['tavily', new Error('private'), /网络/],
  ];
  const responses = cases.map(([, item]) => item);
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    const result = responses.shift();
    if (result instanceof Error) throw result;
    return result;
  });
  for (const [type, , expected] of cases) {
    await assert.rejects(searchWeb('private', { type, apiKey: 'private' }), error => {
      assert.match(error.message, expected);
      assert.doesNotMatch(error.message, /private/);
      return true;
    });
  }
  assert.equal(fetch.mock.callCount(), cases.length);
});

test('empty searches, cancellation and timeouts are handled without making an extra request', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected request'); });
  await assert.rejects(searchWeb('  '), /搜索内容/);
  await assert.rejects(searchWeb('x', {}, { signal: AbortSignal.abort() }), { name: 'AbortError' });
  t.mock.method(AbortSignal, 'timeout', () => AbortSignal.abort());
  await assert.rejects(searchWeb('x'), /超时/);
  assert.equal(fetch.mock.callCount(), 0);
});
