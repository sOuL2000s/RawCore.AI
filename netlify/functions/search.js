/**
 * RawCore.AI web-search proxy (Netlify Function) — no API key required.
 *
 *   POST /.netlify/functions/search
 *     { "action": "search", "query": "...", "max": 6 }  ->  { provider, results: [{title,url,snippet,published?}] }
 *     { "action": "read",   "url": "https://...", "maxChars": 4000 } -> { url, title, text, truncated }
 *
 * Providers (tried in order until one returns results):
 *   1. SearXNG   - set SEARXNG_URL (comma-separated list allowed). Free + self-hostable. Needs `json` enabled in its settings.
 *   2. Keyed     - only used if you set TAVILY_API_KEY / BRAVE_API_KEY / SERPER_API_KEY (optional).
 *   3. DuckDuckGo HTML endpoint (keyless; datacenter IPs are sometimes rate-limited by DDG).
 *   4. Wikipedia (keyless, always available, encyclopedic queries only).
 *
 * Callers must send the signed-in user's Firebase ID token (Authorization: Bearer ...). Verified with Google's
 * identitytoolkit lookup, so no service account is needed. Set SEARCH_REQUIRE_AUTH=false to disable (not recommended).
 *
 * The "read" action fetches a public web page with SSRF protection (no private/loopback/metadata addresses,
 * validated at connect time, ports 80/443 only, redirect re-checks, size and time limits) and returns clean text.
 */
const http = require('http');
const https = require('https');
const dns = require('dns');
const net = require('net');
const zlib = require('zlib');

const FIREBASE_API_KEY = process.env.FIREBASE_API_KEY || 'AIzaSyB_2SivXvzam33aOyAxAD1S259mYKbS0zs'; // public web key from index.html
const REQUIRE_AUTH = String(process.env.SEARCH_REQUIRE_AUTH || 'true').toLowerCase() !== 'false';
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36 RawCoreAI/1.0';

// ------------------------------------------------------------------ helpers
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', copy: '©', middot: '·', bull: '•', laquo: '«', raquo: '»' };
function decodeEntities(s) {
  return String(s || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch (_) { return ''; } })
    .replace(/&#(\d+);/g, (_, d) => { try { return String.fromCodePoint(+d); } catch (_) { return ''; } })
    .replace(/&([a-z]+);/gi, (m, n) => (ENT[n.toLowerCase()] !== undefined ? ENT[n.toLowerCase()] : m));
}
function stripTags(s) { return decodeEntities(String(s || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim(); }

function parseAttrs(tag) {
  const attrs = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
  let m;
  while ((m = re.exec(tag))) attrs[m[1].toLowerCase()] = decodeEntities(m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4]);
  return attrs;
}

function htmlToText(html, maxChars = 6000) {
  let h = String(html || '');
  const titleM = h.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleM ? stripTags(titleM[1]) : '';
  const descM = h.match(/<meta[^>]+name=["']description["'][^>]*>/i);
  const description = descM ? (parseAttrs(descM[0]).content || '') : '';
  h = h.replace(/<!--[\s\S]*?-->/g, ' ');
  h = h.replace(/<(script|style|noscript|svg|template|iframe|canvas|form|select|button|head)\b[\s\S]*?<\/\1>/gi, ' ');
  const pick = (tag) => { const m = h.match(new RegExp(`<${tag}\\b[\\s\\S]*?<\\/${tag}>`, 'i')); return m ? m[0] : ''; };
  const textLen = (x) => stripTags(x).length;
  let body = pick('article');
  if (textLen(body) < 800) body = pick('main');
  if (textLen(body) < 800) body = h;
  body = body.replace(/<(nav|footer|header|aside)\b[\s\S]*?<\/\1>/gi, ' ');
  body = body
    .replace(/<h([1-3])[^>]*>/gi, '\n\n## ')
    .replace(/<\/(p|div|section|tr|h[1-6]|ul|ol|table|blockquote|pre)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<[^>]+>/g, ' ');
  body = decodeEntities(body);
  const seen = new Set();
  const lines = body.split('\n').map((l) => l.replace(/[ \t\u00a0]+/g, ' ').trim()).filter((l) => {
    if (l.length < 3) return false;
    if (seen.has(l) && l.length < 200) return false;
    seen.add(l);
    return true;
  });
  let text = lines.join('\n').replace(/\n{3,}/g, '\n\n');
  if (description && !text.startsWith(description.slice(0, 40))) text = description + '\n\n' + text;
  const truncated = text.length > maxChars;
  return { title, text: truncated ? text.slice(0, maxChars) + '…' : text, truncated };
}

// ------------------------------------------------------------------ SSRF-safe fetch
function isPrivateIp(ip) {
  if (!ip) return true;
  if (ip.includes(':')) {
    const l = ip.toLowerCase();
    if (l === '::' || l === '::1') return true;
    const mapped = l.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateIp(mapped[1]);
    if (/^f[cd][0-9a-f]{2}:/.test(l) || /^fe[89ab][0-9a-f]:/.test(l) || /^ff[0-9a-f]{2}:/.test(l) || l.startsWith('64:ff9b:') || l.startsWith('2001:db8')) return true;
    return false;
  }
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => Number.isNaN(n))) return true;
  const [a, b] = p;
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
}

function guardedLookup(allowPrivate) {
  return (hostname, options, cb) => {
    if (typeof options === 'function') { cb = options; options = {}; }
    dns.lookup(hostname, { all: true, family: (options && options.family) || 0 }, (err, addrs) => {
      if (err) return cb(err);
      if (!allowPrivate && addrs.some((a) => isPrivateIp(a.address))) return cb(new Error('BLOCKED_PRIVATE_ADDRESS'));
      if (options && options.all) return cb(null, addrs);
      return cb(null, addrs[0].address, addrs[0].family);
    });
  };
}

function safeGet(urlStr, { timeoutMs = 7000, maxBytes = 2 * 1024 * 1024, maxRedirects = 4, headers = {}, allowPrivate = false } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(urlStr); } catch (_) { return reject(new Error('INVALID_URL')); }
    if (!/^https?:$/.test(u.protocol)) return reject(new Error('ONLY_HTTP_HTTPS_ALLOWED'));
    if (u.username || u.password) return reject(new Error('CREDENTIALS_IN_URL_NOT_ALLOWED'));
    const port = u.port ? +u.port : (u.protocol === 'https:' ? 443 : 80);
    if (!allowPrivate && ![80, 443].includes(port)) return reject(new Error('PORT_NOT_ALLOWED'));
    const host = u.hostname.replace(/^\[|\]$/g, '');
    if (!allowPrivate && (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local'))) return reject(new Error('BLOCKED_HOST'));
    if (net.isIP(host) && !allowPrivate && isPrivateIp(host)) return reject(new Error('BLOCKED_PRIVATE_ADDRESS'));

    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(u, {
      method: 'GET',
      headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5', 'Accept-Language': 'en-US,en;q=0.8', 'Accept-Encoding': 'gzip, deflate, br', ...headers },
      lookup: guardedLookup(allowPrivate),
      timeout: timeoutMs
    }, (res) => {
      const status = res.statusCode || 0;
      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
        res.resume();
        if (maxRedirects <= 0) return reject(new Error('TOO_MANY_REDIRECTS'));
        let next;
        try { next = new URL(res.headers.location, u).toString(); } catch (_) { return reject(new Error('BAD_REDIRECT')); }
        return safeGet(next, { timeoutMs, maxBytes, maxRedirects: maxRedirects - 1, headers, allowPrivate }).then(resolve, reject);
      }
      let stream = res;
      const enc = String(res.headers['content-encoding'] || '').toLowerCase();
      if (enc === 'gzip') stream = res.pipe(zlib.createGunzip());
      else if (enc === 'deflate') stream = res.pipe(zlib.createInflate());
      else if (enc === 'br') stream = res.pipe(zlib.createBrotliDecompress());
      const chunks = [];
      let total = 0, done = false;
      const finish = (err) => {
        if (done) return; done = true;
        if (err) return reject(err);
        resolve({ status, headers: res.headers, body: Buffer.concat(chunks), finalUrl: u.toString() });
      };
      stream.on('data', (c) => {
        total += c.length;
        if (total > maxBytes) { chunks.push(c.slice(0, c.length - (total - maxBytes))); req.destroy(); finish(); return; }
        chunks.push(c);
      });
      stream.on('end', () => finish());
      stream.on('error', (e) => finish(e));
      res.on('error', (e) => finish(e));
    });
    req.on('timeout', () => { req.destroy(new Error('TIMEOUT')); });
    req.on('error', (e) => reject(e));
    req.end();
  });
}

async function readPage(url, maxChars, opts = {}) {
  const r = await safeGet(url, opts);
  if (r.status >= 400) throw new Error(`UPSTREAM_HTTP_${r.status}`);
  const ct = String(r.headers['content-type'] || '').toLowerCase();
  if (!/text\/|application\/(xhtml|json|xml)|^$/.test(ct)) throw new Error(`UNSUPPORTED_CONTENT_TYPE: ${ct.split(';')[0] || 'unknown'}`);
  let charset = (ct.match(/charset=([\w-]+)/) || [])[1];
  if (!charset) { const head = r.body.slice(0, 2048).toString('latin1'); charset = (head.match(/<meta[^>]+charset=["']?([\w-]+)/i) || [])[1]; }
  let html;
  try { html = new TextDecoder(charset || 'utf-8').decode(r.body); } catch (_) { html = r.body.toString('utf8'); }
  if (/text\/plain|json|xml/.test(ct) && !/html/.test(ct)) {
    const t = html.trim();
    return { url: r.finalUrl, title: '', text: t.length > maxChars ? t.slice(0, maxChars) + '…' : t, truncated: t.length > maxChars };
  }
  const out = htmlToText(html, maxChars);
  return { url: r.finalUrl, ...out };
}

// ------------------------------------------------------------------ search providers
function unwrapDdg(href) {
  let h = decodeEntities(href || '');
  if (h.startsWith('//')) h = 'https:' + h;
  try {
    const u = new URL(h, 'https://duckduckgo.com');
    if (u.hostname.endsWith('duckduckgo.com')) {
      const real = u.searchParams.get('uddg');
      if (real) return real;
      return '';
    }
    return u.toString();
  } catch (_) { return ''; }
}

function parseDuckDuckGoHtml(html) {
  if (/anomaly-modal|anomaly\.js|Unfortunately, bots use DuckDuckGo too/i.test(html) && !/result__a/.test(html)) throw new Error('DDG_BLOCKED');
  const anchors = [];
  const re = /<a\b[^>]*>/gi;
  let m;
  while ((m = re.exec(html))) {
    const attrs = parseAttrs(m[0]);
    const cls = attrs.class || '';
    if (/\bresult__a\b/.test(cls)) anchors.push({ kind: 'title', pos: m.index, end: re.lastIndex, attrs });
    else if (/\bresult__snippet\b/.test(cls)) anchors.push({ kind: 'snippet', pos: m.index, end: re.lastIndex, attrs });
  }
  const results = [];
  for (let i = 0; i < anchors.length; i++) {
    const a = anchors[i];
    if (a.kind !== 'title') continue;
    const closeIdx = html.indexOf('</a>', a.end);
    const title = stripTags(html.slice(a.end, closeIdx === -1 ? a.end : closeIdx));
    const url = unwrapDdg(a.attrs.href);
    if (!url || !title) continue;
    let snippet = '';
    for (let j = i + 1; j < anchors.length && anchors[j].kind !== 'title'; j++) {
      if (anchors[j].kind === 'snippet') {
        const c2 = html.indexOf('</a>', anchors[j].end);
        snippet = stripTags(html.slice(anchors[j].end, c2 === -1 ? anchors[j].end : c2));
        break;
      }
    }
    results.push({ title, url, snippet });
  }
  return results;
}

async function fetchJson(url, init = {}, timeoutMs = 5000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: ac.signal, headers: { 'User-Agent': UA, Accept: 'application/json', ...(init.headers || {}) } });
    if (!res.ok) throw new Error(`HTTP_${res.status}`);
    return await res.json();
  } finally { clearTimeout(t); }
}

const PROVIDERS = {
  async searxng(q, max) {
    const bases = String(process.env.SEARXNG_URL || '').split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean);
    if (!bases.length) throw new Error('SEARXNG_URL_NOT_SET');
    let lastErr;
    for (const base of bases) {
      try {
        const data = await fetchJson(`${base}/search?q=${encodeURIComponent(q)}&format=json&safesearch=0&language=auto`, {}, 5000);
        const rs = (data.results || []).slice(0, max).map((r) => ({ title: stripTags(r.title), url: r.url, snippet: stripTags(r.content || ''), published: r.publishedDate || undefined }));
        if (rs.length) return rs;
      } catch (e) { lastErr = e; }
    }
    throw lastErr || new Error('SEARXNG_NO_RESULTS');
  },
  async tavily(q, max) {
    if (!process.env.TAVILY_API_KEY) throw new Error('NO_KEY');
    const d = await fetchJson('https://api.tavily.com/search', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.TAVILY_API_KEY}` }, body: JSON.stringify({ query: q, max_results: max, search_depth: 'basic' }) });
    return (d.results || []).map((r) => ({ title: r.title, url: r.url, snippet: r.content || '', published: r.published_date }));
  },
  async brave(q, max) {
    if (!process.env.BRAVE_API_KEY) throw new Error('NO_KEY');
    const d = await fetchJson(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(q)}&count=${max}`, { headers: { 'X-Subscription-Token': process.env.BRAVE_API_KEY } });
    return ((d.web && d.web.results) || []).map((r) => ({ title: stripTags(r.title), url: r.url, snippet: stripTags(r.description || ''), published: r.age }));
  },
  async serper(q, max) {
    if (!process.env.SERPER_API_KEY) throw new Error('NO_KEY');
    const d = await fetchJson('https://google.serper.dev/search', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-API-KEY': process.env.SERPER_API_KEY }, body: JSON.stringify({ q, num: max }) });
    return (d.organic || []).map((r) => ({ title: r.title, url: r.link, snippet: r.snippet || '', published: r.date }));
  },
  async ddg(q, max) {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 6000);
    try {
      const res = await fetch('https://html.duckduckgo.com/html/', {
        method: 'POST', signal: ac.signal,
        headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'text/html', 'Accept-Language': 'en-US,en;q=0.8', Referer: 'https://html.duckduckgo.com/' },
        body: `q=${encodeURIComponent(q)}&b=&kl=wt-wt`
      });
      if (!res.ok && res.status !== 202) throw new Error(`HTTP_${res.status}`);
      const html = await res.text();
      const rs = parseDuckDuckGoHtml(html).slice(0, max);
      if (!rs.length) throw new Error('DDG_NO_RESULTS_OR_BLOCKED');
      return rs;
    } finally { clearTimeout(t); }
  },
  async wikipedia(q, max) {
    const lang = /[^\u0000-\u024f]/.test(q) ? 'en' : 'en';
    const d = await fetchJson(`https://${lang}.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(q)}&gsrlimit=${Math.min(max, 6)}&prop=extracts|info&exintro=1&explaintext=1&exchars=700&inprop=url&format=json&origin=*`, {}, 5000);
    const pages = Object.values((d.query && d.query.pages) || {}).sort((a, b) => (a.index || 0) - (b.index || 0));
    return pages.map((p) => ({ title: p.title + ' — Wikipedia', url: p.fullurl, snippet: (p.extract || '').trim() }));
  }
};

function providerOrder() {
  const explicit = String(process.env.SEARCH_PROVIDERS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (explicit.length) return explicit.filter((p) => PROVIDERS[p]);
  const order = [];
  if (process.env.SEARXNG_URL) order.push('searxng');
  if (process.env.TAVILY_API_KEY) order.push('tavily');
  if (process.env.BRAVE_API_KEY) order.push('brave');
  if (process.env.SERPER_API_KEY) order.push('serper');
  order.push('ddg', 'wikipedia');
  return order;
}

async function runSearch(query, max) {
  const errors = [];
  const started = Date.now();
  for (const name of providerOrder()) {
    if (Date.now() - started > 8500) break;
    try {
      const results = (await PROVIDERS[name](query, max)).filter((r) => r && r.url && /^https?:/i.test(r.url));
      if (results.length) return { provider: name, results: results.slice(0, max), errors };
      errors.push(`${name}: no results`);
    } catch (e) { errors.push(`${name}: ${e.message}`); }
  }
  return { provider: null, results: [], errors };
}

// ------------------------------------------------------------------ auth + rate limit
const tokenCache = new Map();
async function verifyIdToken(idToken) {
  const hit = tokenCache.get(idToken);
  if (hit && hit.exp > Date.now()) return hit.uid;
  const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${FIREBASE_API_KEY}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken })
  });
  if (!res.ok) return null;
  const d = await res.json();
  const uid = d.users && d.users[0] && d.users[0].localId;
  if (uid) {
    if (tokenCache.size > 500) tokenCache.clear();
    tokenCache.set(idToken, { uid, exp: Date.now() + 5 * 60 * 1000 });
  }
  return uid || null;
}

const buckets = new Map();
function rateLimited(key, limit = 45, windowMs = 60000) {
  const now = Date.now();
  const b = (buckets.get(key) || []).filter((t) => now - t < windowMs);
  if (b.length >= limit) { buckets.set(key, b); return true; }
  b.push(now); buckets.set(key, b);
  if (buckets.size > 2000) buckets.clear();
  return false;
}

// ------------------------------------------------------------------ handler
const json = (statusCode, body) => ({ statusCode, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, body: JSON.stringify(body) });

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'POST_ONLY' });
  let body;
  try { body = JSON.parse(event.body || '{}'); } catch (_) { return json(400, { error: 'INVALID_JSON' }); }

  let uid = 'anonymous';
  if (REQUIRE_AUTH) {
    const h = (event.headers && (event.headers.authorization || event.headers.Authorization)) || '';
    const token = h.replace(/^Bearer\s+/i, '').trim();
    if (!token) return json(401, { error: 'SIGN_IN_REQUIRED' });
    try { uid = await verifyIdToken(token); } catch (_) { return json(502, { error: 'AUTH_CHECK_FAILED' }); }
    if (!uid) return json(401, { error: 'INVALID_TOKEN' });
  }
  if (rateLimited(uid)) return json(429, { error: 'RATE_LIMITED_TRY_AGAIN_SOON' });

  try {
    if (body.action === 'search') {
      const query = String(body.query || '').trim().slice(0, 300);
      if (!query) return json(400, { error: 'EMPTY_QUERY' });
      const max = Math.max(1, Math.min(10, parseInt(body.max, 10) || 6));
      const out = await runSearch(query, max);
      if (!out.results.length) return json(502, { error: 'NO_SEARCH_PROVIDER_RETURNED_RESULTS', details: out.errors });
      return json(200, { provider: out.provider, results: out.results });
    }
    if (body.action === 'read') {
      const maxChars = Math.max(500, Math.min(12000, parseInt(body.maxChars, 10) || 4000));
      const page = await readPage(String(body.url || ''), maxChars);
      return json(200, page);
    }
    return json(400, { error: 'UNKNOWN_ACTION' });
  } catch (e) {
    return json(502, { error: String(e.message || e).slice(0, 200) });
  }
};

exports.__test = { htmlToText, parseDuckDuckGoHtml, isPrivateIp, safeGet, readPage, decodeEntities, parseAttrs, providerOrder };
