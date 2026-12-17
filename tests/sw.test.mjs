import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import vm from 'node:vm';

function makeWorker({ network }) {
  const store = new Map();
  const cache = {
    put: async (k, v) => { store.set(typeof k === 'string' ? new URL(k, 'https://app.example/').href : k.url, v); },
    match: async (k) => store.get(typeof k === 'string' ? new URL(k, 'https://app.example/').href : k.url) || null
  };
  const listeners = {};
  const self = { location: { origin: 'https://app.example' }, addEventListener: (t, f) => { listeners[t] = f; }, skipWaiting: async () => {}, clients: { claim: async () => {} } };
  const fetchImpl = async (req) => network(typeof req === 'string' ? new URL(req, 'https://app.example/').href : req.url, req);
  const caches = { open: async () => cache, keys: async () => ['rawcore-v0.0.1', 'rawcore-v2.0.0', 'other'], delete: async (n) => { caches.deleted.push(n); return true; }, deleted: [] };
  vm.runInNewContext(fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8'), { self, caches, fetch: fetchImpl, URL, Promise, console });
  const dispatch = async (url, { method = 'GET', mode = 'cors' } = {}) => {
    let responded = null;
    listeners.fetch({ request: { url, method, mode }, respondWith: (p) => { responded = p; } });
    return responded ? await responded : undefined;
  };
  return { listeners, dispatch, store, caches };
}
const ok = (body) => ({ ok: true, type: 'basic', body, clone() { return this; } });

test('install tolerates a failing asset and still caches the rest', async () => {
  const w = makeWorker({ network: async (u) => { if (u.includes('knowledge_numerology')) throw new Error('offline'); return ok(u); } });
  let waited; await w.listeners.install({ waitUntil: (p) => { waited = p; } }); await waited;
  assert.ok(w.store.has('https://app.example/index.html')); assert.ok(w.store.has('https://app.example/lib/search.js')); assert.ok(!w.store.has('https://app.example/knowledge_numerology.txt'));
});

test('activate removes only old rawcore caches', async () => {
  const w = makeWorker({ network: async () => ok('x') });
  let waited; w.listeners.activate({ waitUntil: (p) => { waited = p; } }); await waited;
  assert.deepEqual(w.caches.deleted, ['rawcore-v0.0.1']);
});

test('APIs, POSTs and the search function bypass the worker', async () => {
  const w = makeWorker({ network: async () => ok('x') });
  assert.equal(await w.dispatch('https://generativelanguage.googleapis.com/v1beta/models/m:generateContent'), undefined);
  assert.equal(await w.dispatch('https://api.groq.com/openai/v1/chat/completions'), undefined);
  assert.equal(await w.dispatch('https://firestore.googleapis.com/x'), undefined);
  assert.equal(await w.dispatch('https://app.example/.netlify/functions/search'), undefined);
  assert.equal(await w.dispatch('https://app.example/index.html', { method: 'POST' }), undefined);
});

test('the app shell is network-first: a new deploy shows up immediately', async () => {
  let version = 1;
  const w = makeWorker({ network: async (u) => ok(`${u}#v${version}`) });
  assert.equal((await w.dispatch('https://app.example/index.html', { mode: 'navigate' })).body, 'https://app.example/index.html#v1');
  version = 2;
  assert.equal((await w.dispatch('https://app.example/index.html', { mode: 'navigate' })).body, 'https://app.example/index.html#v2');
});

test('shell fallback when offline and CDN assets are cache-first', async () => {
  let online = true;
  const w = makeWorker({ network: async (u) => { if (!online) throw new Error('offline'); return ok(u); } });
  await w.dispatch('https://app.example/index.html', { mode: 'navigate' });
  await w.dispatch('https://cdn.jsdelivr.net/npm/marked@15.0.12/marked.min.js');
  online = false;
  assert.equal((await w.dispatch('https://app.example/some/deep/link', { mode: 'navigate' })).body, 'https://app.example/index.html');
  assert.equal((await w.dispatch('https://cdn.jsdelivr.net/npm/marked@15.0.12/marked.min.js')).body, 'https://cdn.jsdelivr.net/npm/marked@15.0.12/marked.min.js');
});
