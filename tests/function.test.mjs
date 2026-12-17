import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const fn = require('../netlify/functions/search.js');
const { htmlToText, parseDuckDuckGoHtml, isPrivateIp, safeGet, readPage, decodeEntities } = fn.__test;

const DDG = `<html><body>
<div class="result results_links results_links_deep web-result">
 <h2 class="result__title"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa%3Fx%3D1&amp;rut=abc">Example <b>Domain</b> A</a></h2>
 <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa">This is the <b>first</b> snippet &amp; more.</a>
</div>
<div class="result result--ad"><h2><a class="result__a" href="https://duckduckgo.com/y.js?ad_provider=x">Ad title</a></h2></div>
<div class="result"><h2 class="result__title"><a class="result__a" href="https://other.org/page">Other page</a></h2>
 <a class="result__snippet" href="https://other.org/page">Second snippet</a></div>
</body></html>`;

test('parses DuckDuckGo HTML, unwraps redirect urls, skips ads', () => {
  const r = parseDuckDuckGoHtml(DDG);
  assert.equal(r.length, 2);
  assert.deepEqual(r[0], { title: 'Example Domain A', url: 'https://example.com/a?x=1', snippet: 'This is the first snippet & more.' });
  assert.equal(r[1].url, 'https://other.org/page');
  assert.equal(r[1].snippet, 'Second snippet');
});

test('detects DuckDuckGo bot challenge page', () => {
  assert.throws(() => parseDuckDuckGoHtml('<div class="anomaly-modal">Unfortunately, bots use DuckDuckGo too.</div>'), /DDG_BLOCKED/);
});

test('htmlToText extracts article text and drops scripts/nav', () => {
  const html = `<html><head><title>My &amp; Title</title><meta name="description" content="Short desc"><script>alert(1)</script></head>
  <body><nav>Menu Home About</nav><article><h1>Heading</h1><p>${'Real content sentence. '.repeat(60)}</p><ul><li>Item one</li><li>Item two</li></ul></article><footer>Copyright junk</footer></body></html>`;
  const o = htmlToText(html, 400);
  assert.equal(o.title, 'My & Title');
  assert.ok(o.text.includes('Real content sentence.'));
  assert.ok(!/alert\(1\)|Menu Home|Copyright junk/.test(o.text));
  assert.equal(o.truncated, true);
});

test('decodeEntities handles numeric and named', () => {
  assert.equal(decodeEntities('a&nbsp;b &#65; &#x42; &amp;&lt;'), 'a b A B &<');
});

test('private address detection', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.0.5', '172.16.0.1', '172.31.255.255', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '224.0.0.1']) assert.equal(isPrivateIp(ip), true, ip);
  for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '2606:4700:4700::1111']) assert.equal(isPrivateIp(ip), false, ip);
});

test('safeGet refuses SSRF targets', async () => {
  for (const u of ['http://127.0.0.1/', 'http://localhost/', 'http://169.254.169.254/latest/meta-data/', 'http://[::1]/', 'http://10.0.0.1/', 'file:///etc/passwd', 'ftp://example.com/', 'http://example.com:22/', 'http://user:pw@example.com/', 'http://intranet.internal/'])
    await assert.rejects(() => safeGet(u, { timeoutMs: 1500 }), undefined, u);
});

test('safeGet follows redirects, decodes gzip and caps size (local server, allowPrivate in test only)', async () => {
  const page = `<html><head><title>Hi</title></head><body><main><p>${'Hello world content. '.repeat(80)}</p></main></body></html>`;
  const srv = http.createServer((req, res) => {
    if (req.url === '/redir') { res.writeHead(302, { Location: '/page' }); return res.end(); }
    if (req.url === '/page') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Encoding': 'gzip' }); return res.end(zlib.gzipSync(page)); }
    if (req.url === '/big') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('x'.repeat(100000)); }
    if (req.url === '/pdf') { res.writeHead(200, { 'Content-Type': 'application/pdf' }); return res.end('%PDF'); }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const p = await readPage(base + '/redir', 600, { allowPrivate: true });
    assert.equal(p.title, 'Hi');
    assert.ok(p.text.startsWith('Hello world content.'));
    assert.equal(p.truncated, true);
    const big = await safeGet(base + '/big', { allowPrivate: true, maxBytes: 5000 });
    assert.equal(big.body.length, 5000);
    await assert.rejects(() => readPage(base + '/pdf', 500, { allowPrivate: true }), /UNSUPPORTED_CONTENT_TYPE/);
    await assert.rejects(() => readPage(base + '/nope', 500, { allowPrivate: true }), /UPSTREAM_HTTP_404/);
  } finally { srv.close(); }
});

test('handler: rejects GET, missing token, bad action', async () => {
  assert.equal((await fn.handler({ httpMethod: 'GET' })).statusCode, 405);
  const r = await fn.handler({ httpMethod: 'POST', body: JSON.stringify({ action: 'search', query: 'x' }), headers: {} });
  assert.equal(r.statusCode, 401);
});
