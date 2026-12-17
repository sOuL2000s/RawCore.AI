/**
 * RawCore.AI service worker.
 *
 * Strategy
 *  - App shell (index.html, lib/*.js, manifest): NETWORK-FIRST, cache as the offline fallback.
 *    (The old cache-first shell meant users kept seeing a stale index.html after every deploy.)
 *  - Pinned CDN libraries, fonts and the knowledge files: cache-first with background refresh.
 *  - API calls (Gemini, Groq, Firebase) and the search function: never touched by the cache.
 *
 * Bump VERSION on every release (the app reloads itself once the new worker is active, but never mid-answer):
 *   sed -i "s/const VERSION = '.*'/const VERSION = '$(date +%Y%m%d%H%M%S)'/" sw.js
 */
const VERSION = '2.0.0';
const CACHE_NAME = `rawcore-v${VERSION}`;

const SHELL = [
  './',
  './index.html',
  './manifest.json',
  './logo.svg',
  './lib/markdown.js',
  './lib/retrieval.js',
  './lib/numerology.js',
  './lib/failover.js',
  './lib/payload.js',
  './lib/search.js',
  './lib/research.js',
  './lib/files.js',
  './bhagawad_geeta_knowledge.txt',
  './knowledge_numerology.txt'
];

// Keep in step with the <script>/<link> tags in index.html.
const CDN = [
  'https://cdn.tailwindcss.com',
  'https://cdn.jsdelivr.net/npm/marked@15.0.12/marked.min.js',
  'https://cdn.jsdelivr.net/npm/dompurify@3.5.1/dist/purify.min.js',
  'https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/katex.min.css',
  'https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/katex.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.9.0/styles/github-dark.min.css',
  'https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.9.0/highlight.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/html2pdf.js/0.10.1/html2pdf.bundle.min.js',
  'https://unpkg.com/lucide@1.94.0/dist/umd/lucide.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js',
  'https://cdn.jsdelivr.net/npm/mermaid@10.9.8/dist/mermaid.min.js',
  'https://cdn.jsdelivr.net/npm/chart.js@4.6.3/dist/chart.umd.min.js'
];

// One bad URL must not abort the whole install (cache.addAll is all-or-nothing).
async function precache(cache, urls) {
  await Promise.all(urls.map(async (u) => {
    try {
      const res = await fetch(u, { cache: 'reload' });
      if (res && (res.ok || res.type === 'opaque')) await cache.put(u, res);
    } catch (e) { /* offline or blocked: skip */ }
  }));
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      await precache(cache, SHELL);
      await precache(cache, CDN);
    }).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(names.filter((n) => n.startsWith('rawcore-') && n !== CACHE_NAME).map((n) => caches.delete(n))))
      .then(() => self.clients.claim())
  );
});

// Live APIs only. The Firebase SDK modules (www.gstatic.com) and the fonts stay cacheable for offline start-up.
const isLiveApi = (host) =>
  (host.endsWith('googleapis.com') && host !== 'fonts.googleapis.com') ||
  host.endsWith('firebaseio.com') || host.endsWith('firebaseapp.com') || host.endsWith('groq.com');

function isShellRequest(req, url) {
  if (url.origin !== self.location.origin) return false;
  return req.mode === 'navigate' || url.pathname.endsWith('/') || /\.(html|js|json|svg|webmanifest)$/.test(url.pathname);
}

async function networkFirst(req) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const res = await fetch(req);
    if (res && res.ok) cache.put(req, res.clone());
    return res;
  } catch (e) {
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    if (req.mode === 'navigate') {
      const shell = await cache.match('./index.html');
      if (shell) return shell;
    }
    throw e;
  }
}

async function cacheFirst(req) {
  const cache = await caches.open(CACHE_NAME);
  const hit = await cache.match(req);
  const refresh = fetch(req).then((res) => { if (res && (res.ok || res.type === 'opaque')) cache.put(req, res.clone()); return res; });
  if (hit) { refresh.catch(() => {}); return hit; }
  return refresh;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;                        // POSTs (AI APIs, search function) go straight to the network
  const url = new URL(req.url);
  if (url.pathname.startsWith('/.netlify/')) return;
  if (isLiveApi(url.host)) return;
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  event.respondWith(isShellRequest(req, url) ? networkFirst(req) : cacheFirst(req));
});
