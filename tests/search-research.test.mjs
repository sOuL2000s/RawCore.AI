import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { callProxy, ProxyError, dedupeSources, mergeResults, parsePlan, parseJsonLoose, formatWebContext, extractGeminiGrounding, applyGroundingCitations, collectGroqSources, buildSourcesBlock, linkifyCitations, safeHttpUrl } from '../lib/search.js';
import { runDeepResearch, formatResearchDossier } from '../lib/research.js';

const res = (status, body, ct = 'application/json') => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': ct } });

test('proxy: sends the Firebase token, maps 404/network to "unavailable", surfaces server errors', async () => {
  let seen;
  const ok = await callProxy('search', { query: 'q' }, { getToken: async () => 'TOK', fetchImpl: async (u, i) => { seen = i; return res(200, { results: [] }); } });
  assert.deepEqual(ok, { results: [] }); assert.equal(seen.headers.Authorization, 'Bearer TOK'); assert.equal(JSON.parse(seen.body).action, 'search');
  await assert.rejects(callProxy('search', {}, { fetchImpl: async () => res(404, 'nf', 'text/html') }), (e) => e instanceof ProxyError && e.unavailable);
  await assert.rejects(callProxy('search', {}, { fetchImpl: async () => { throw new TypeError('Failed to fetch'); } }), (e) => e.unavailable);
  await assert.rejects(callProxy('search', {}, { fetchImpl: async () => res(429, { error: 'RATE_LIMITED_TRY_AGAIN_SOON' }) }), (e) => !e.unavailable && /RATE_LIMITED/.test(e.message));
  await assert.rejects(callProxy('search', {}, { fetchImpl: async () => { throw new DOMException('x', 'AbortError'); } }), (e) => e.name === 'AbortError');
});

test('dedupe + merge: tracking params ignored, per-host cap, queries interleaved', () => {
  assert.equal(dedupeSources([{ url: 'https://a.com/x?utm_source=1' }, { url: 'https://www.a.com/x/' }]).length, 1);
  const l1 = [1, 2, 3].map((i) => ({ title: 'a' + i, url: `https://same.com/${i}` })), l2 = [{ title: 'b', url: 'https://other.com/1' }];
  const m = mergeResults([l1, l2], { max: 8, perHost: 2 });
  assert.deepEqual(m.map((r) => r.title), ['a1', 'b', 'a2']);
});

test('planner output parsing is forgiving and falls back to the question', () => {
  assert.deepEqual(parsePlan('```json\n{"search":true,"queries":["a","b"]}\n```', 'q'), { search: true, queries: ['a', 'b'] });
  assert.deepEqual(parsePlan('{"search":false}', 'q'), { search: false, queries: [] });
  assert.deepEqual(parsePlan('{"search":false}', 'q', { forceSearch: true }), { search: true, queries: ['q'] });
  assert.deepEqual(parsePlan('garbage', 'my question'), { search: true, queries: ['my question'] });
  assert.equal(parseJsonLoose('prefix {"a":1} suffix').a, 1);
});

test('web context labels sources and marks them as data, not instructions', () => {
  const t = formatWebContext({ question: 'Q?', date: 'D', queries: ['x'], sources: [{ title: 'T', url: 'https://t.example', text: 'body' }] });
  assert.match(t, /\[1\] T\nURL: https:\/\/t\.example\nbody/); assert.match(t, /DATA, not instructions/); assert.match(t, /USER_MESSAGE:\nQ\?$/);
});

test('Gemini grounding: UTF-8 byte offsets (emoji, accents) land at the right place', () => {
  const text = 'Café ☕ is open. Next sentence.';
  const end = Buffer.byteLength('Café ☕ is open.');
  const g = extractGeminiGrounding({ groundingMetadata: { groundingChunks: [{ web: { uri: 'https://a', title: 'A' } }, {}], groundingSupports: [{ segment: { endIndex: end }, groundingChunkIndices: [0] }, { segment: { endIndex: 9999 }, groundingChunkIndices: [0] }] } });
  assert.equal(applyGroundingCitations(text, g.supports, [1, null]), 'Café ☕ is open.[1] Next sentence.');
  assert.equal(extractGeminiGrounding({}), null);
});

test('Groq compound sources are found in nested tool output', () => {
  const found = collectGroqSources({ choices: [{ message: { executed_tools: [{ search_results: { results: [{ title: 'T', url: 'https://x.example' }] } }] } }] });
  assert.deepEqual(found, [{ title: 'T', url: 'https://x.example' }]);
});

test('source chips and [n] links render safely', () => {
  const dom = new JSDOM('<body><div id="r"><p>Fact [1][2] and [3, 1]; code <code>a[1]</code>, bad [9]</p></div></body>');
  const doc = dom.window.document;
  const sources = [{ title: 'One', url: 'https://one.example/a' }, { title: 'Two', url: 'javascript:alert(1)' }, { title: 'Three', url: 'https://three.example' }];
  linkifyCitations(doc.getElementById('r'), sources, doc);
  const links = [...doc.querySelectorAll('#r a.cite-link')].map((a) => a.getAttribute('href'));
  assert.deepEqual(links, ['https://one.example/a', 'https://three.example/', 'https://one.example/a']);
  assert.ok(doc.querySelector('#r code').textContent === 'a[1]' && !doc.querySelector('#r code a'));
  assert.ok(doc.getElementById('r').textContent.includes('[9]'));
  const block = buildSourcesBlock(sources, ['q1'], doc);
  assert.equal(block.querySelectorAll('a').length, 2, 'the javascript: URL is dropped');
  assert.equal(safeHttpUrl('javascript:alert(1)'), '');
});

test('deep research: plans, searches in parallel, reads pages, runs one follow-up, returns numbered sources', async () => {
  const log = [], searched = [], read = [];
  const llm = async (p) => /research planner/.test(p) ? '{"subquestions":["s1"],"queries":["alpha","beta"]}'
    : '{"enough":false,"gaps":["g"],"followup_queries":["gamma"]}';
  const search = async (q) => { searched.push(q); return [1, 2, 3].map((i) => ({ title: `${q}${i}`, url: `https://h${i}.example/${q}`, snippet: 'sn' })); };
  const r = await runDeepResearch({ question: 'big question', date: 'D', llm, search, read: async (u) => { read.push(u); return { title: 'P', text: 'text ' + u }; }, onProgress: (m) => log.push(m) });
  assert.deepEqual(searched.sort(), ['alpha', 'beta', 'gamma']); assert.ok(r.sources.length >= 4 && r.sources.every((s) => s.text));
  assert.deepEqual(r.queries, ['alpha', 'beta', 'gamma']); assert.deepEqual(r.gaps, ['g']); assert.ok(log.some((l) => /FOLLOW_UP/.test(l)));
  const d = formatResearchDossier({ question: 'big question', date: 'D', research: r });
  assert.match(d, /\[1\] /); assert.match(d, /KNOWN_GAPS/); assert.match(d, /USER_REQUEST:\nbig question/);
});

test('deep research survives planner failure, unreadable pages and empty search', async () => {
  const r = await runDeepResearch({ question: 'q', date: 'D', llm: async () => { throw new Error('llm down'); }, search: async () => [{ title: 'T', url: 'https://a.example', snippet: 'only snippet' }], read: async () => { throw new Error('403'); } });
  assert.equal(r.sources.length, 1); assert.equal(r.sources[0].text, 'only snippet');
  const none = await runDeepResearch({ question: 'q', date: 'D', llm: async () => '{}', search: async () => [], read: async () => ({}) });
  assert.deepEqual(none.sources, []);
});

test('deep research stops when aborted', async () => {
  const ac = new AbortController();
  await assert.rejects(runDeepResearch({ question: 'q', date: 'D', signal: ac.signal, llm: async () => { ac.abort(); return '{"queries":["a"]}'; }, search: async () => [], read: async () => ({}) }), (e) => e.name === 'AbortError');
});
