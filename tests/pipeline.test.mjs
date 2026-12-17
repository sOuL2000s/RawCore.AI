import assert from 'node:assert/strict';
import { test } from 'node:test';
await import('./helpers/make-harness.mjs');
const P = await import('./.generated/pipeline.mjs');
const { S, setters } = P;
const enc = new TextEncoder();
const sse = (objs) => new Response(new ReadableStream({ start(c) { for (const o of objs) c.enqueue(enc.encode('data: ' + JSON.stringify(o) + '\n\n')); c.close(); } }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
const gem = (t, extra = {}) => ({ candidates: [{ content: { parts: [{ text: t }] }, ...extra }] });
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
let calls = [];
const route = (fn) => { calls = []; globalThis.fetch = async (url, init) => { const body = init && init.body && typeof init.body === 'string' ? JSON.parse(init.body) : null; calls.push({ url: String(url), body, init }); return fn(String(url), body, init); }; };
const reset = () => { S.status.length = 0; S.toasts.length = 0; S.config.geminiKeys = ['g1', 'g2']; S.config.groqKeys = ['q1']; S.config.modelFallback = true; setters.json(false); setters.ws(false, false, 'auto'); S.sys = ''; };
const U = (c, extra = {}) => ({ role: 'user', content: c, images: [], files: [], ...extra });

test('streams from Gemini and records payload + finish reason', async () => {
  reset();
  route(() => sse([gem('Hel'), gem('lo', { finishReason: 'STOP' })]));
  const ctx = {}; const seen = [];
  const out = await P.callAIWithFailover('hi', [], 'gemini:gemini-2.5-flash', null, [U('hi')], (t) => seen.push(t), { ctx, system: 'SYS' });
  assert.equal(out, 'Hello'); assert.deepEqual(seen, ['Hel', 'Hello']);
  assert.equal(ctx.finishReason, 'STOP'); assert.equal(ctx.modelUsed, 'gemini:gemini-2.5-flash');
  assert.ok(JSON.parse(ctx.payload).system_instruction.parts[0].text === 'SYS');
  assert.ok(calls[0].url.includes('streamGenerateContent'));
});

test('non-streaming path really uses generateContent', async () => {
  reset();
  route(() => json(gem('whole', { finishReason: 'STOP' })));
  const out = await P.callAIWithFailover('hi', [], 'gemini:m', null, [U('hi')], null, {});
  assert.equal(out, 'whole'); assert.ok(calls[0].url.includes(':generateContent?'));
});

test('rate-limited key rotates to the next key', async () => {
  reset();
  route((url) => url.includes('key=g1') ? json({ error: { message: 'quota' } }, 429) : json(gem('ok', { finishReason: 'STOP' })));
  const out = await P.callAIWithFailover('hi', [], 'gemini:m', null, [U('hi')], null, {});
  assert.equal(out, 'ok'); assert.ok(S.status.includes('gemini/g1/RATE_LIMIT')); assert.ok(S.status.includes('gemini/g2/ACTIVE'));
});

test('unknown model skips remaining keys and falls back to the next model', async () => {
  reset();
  route((url) => url.includes('googleapis') ? json({ error: { message: 'models/x is not found' } }, 404)
    : json({ choices: [{ message: { content: 'from groq' }, finish_reason: 'stop' }] }));
  const ctx = {};
  const out = await P.callAIWithFailover('hi', [], 'gemini:x', null, [U('hi')], null, { ctx });
  assert.equal(out, 'from groq'); assert.equal(ctx.modelUsed, 'groq:llama-3.3-70b-versatile');
  const gUrls = calls.filter((c) => c.url.includes('googleapis')).map((c) => c.url.match(/models\/([^:]+):/)[1]);
  assert.deepEqual(gUrls, ['x', 'gemini-2.5-flash'], 'one attempt per model, no key spam');
  assert.ok(S.toasts.some((t) => t.startsWith('MODEL_FALLBACK')));
});

test('noFallback keeps the chosen model and surfaces the error', async () => {
  reset();
  route(() => json({ error: { message: 'bad' } }, 404));
  await assert.rejects(P.callAIWithFailover('hi', [], 'gemini:x', null, [U('hi')], null, { noFallback: true }), /HTTP_404/);
});

test('everything failing throws a readable error (never a fake answer)', async () => {
  reset();
  route(() => json({ error: { message: 'boom' } }, 500));
  await assert.rejects(P.callAIWithFailover('hi', [], 'gemini:m', null, [U('hi')], null, {}), (e) => /ALL_MODELS_FAILED/.test(e.message) && !/AIza|key=g/.test(e.message));
});

test('empty response is treated as a failure and the next model is tried', async () => {
  reset();
  route((url) => url.includes('googleapis') ? json({ candidates: [{ finishReason: 'SAFETY' }] }) : json({ choices: [{ message: { content: 'answer' }, finish_reason: 'stop' }] }));
  assert.equal(await P.callAIWithFailover('hi', [], 'gemini:m', null, [U('hi')], null, {}), 'answer');
});

test('abort is not retried', async () => {
  reset();
  const ac = new AbortController();
  route(async () => { ac.abort(); throw new DOMException('Aborted', 'AbortError'); });
  await assert.rejects(P.callAIWithFailover('hi', [], 'gemini:m', ac.signal, [U('hi')], null, {}), (e) => e.name === 'AbortError');
  assert.equal(calls.length, 1);
});

test('native Gemini search: tool is sent, grounding becomes [n] citations and sources', async () => {
  reset(); setters.ws(true, false, 'auto');
  const text = 'Paris is the capital. It is large.';
  const end = new TextEncoder().encode('Paris is the capital.').length;
  route(() => sse([gem(text, { finishReason: 'STOP', groundingMetadata: { webSearchQueries: ['capital of france'], groundingChunks: [{ web: { uri: 'https://a.example/x', title: 'a.example' } }, { web: { uri: 'https://b.example/y', title: 'b.example' } }], groundingSupports: [{ segment: { endIndex: end }, groundingChunkIndices: [0, 1] }] } })]));
  const ctx = { search: P.makeSearchState({ text: 'capital?', history: [U('capital?')], modelValue: 'gemini:gemini-2.5-flash' }) };
  const out = await P.callAIWithFailover('capital?', [], 'gemini:gemini-2.5-flash', null, [U('capital?')], (t) => t, { ctx });
  assert.deepEqual(calls[0].body.tools, [{ google_search: {} }]);
  assert.equal(out, 'Paris is the capital.[1][2] It is large.');
  assert.equal(ctx.sources.length, 2); assert.equal(ctx.searchMode, 'native'); assert.deepEqual(ctx.queries, ['capital of france']);
});

test('native search rejected with 400 falls back to the proxy for the same model', async () => {
  reset(); setters.ws(true, false, 'auto');
  route((url, body) => {
    if (url.includes('netlify')) return body.action === 'search' ? json({ results: [{ title: 'T', url: 'https://w.example/p', snippet: 's' }] }) : json({ title: 'T', text: 'page text here' });
    if (body && body.tools) return json({ error: { message: 'Search as tool is not supported' } }, 400);
    if (body && JSON.stringify(body.contents).includes('search planner')) return json(gem('{"search":true,"queries":["q1"]}'));
    return json(gem('final answer [1]', { finishReason: 'STOP' }));
  });
  const ctx = { search: P.makeSearchState({ text: 'news?', history: [U('news?')], modelValue: 'gemini:gemini-2.5-flash' }) };
  const out = await P.callAIWithFailover('news?', [], 'gemini:gemini-2.5-flash', null, [U('news?')], null, { ctx });
  assert.equal(out, 'final answer [1]'); assert.equal(ctx.searchMode, 'proxy'); assert.equal(ctx.sources[0].url, 'https://w.example/p');
  const last = calls[calls.length - 1].body.contents.at(-1).parts[0].text;
  assert.match(last, /WEB_SEARCH_RESULTS/); assert.match(last, /page text here/); assert.match(last, /USER_MESSAGE:\nnews\?/);
});

test('Groq (no native search) uses the proxy and puts web context only in the last user turn', async () => {
  reset(); setters.ws(true, false, 'auto');
  route((url, body) => {
    if (url.includes('netlify')) return body.action === 'search' ? json({ results: [{ title: 'T', url: 'https://w.example/p', snippet: 's' }] }) : json({ title: 'T', text: 'body' });
    if (url.includes('googleapis')) return json(gem('{"search":true,"queries":["latest x"]}'));
    return json({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] });
  });
  const hist = [U('earlier q'), { role: 'assistant', content: 'earlier a', images: [], files: [] }, U('what is new?')];
  const ctx = { search: P.makeSearchState({ text: 'what is new?', history: hist, modelValue: 'groq:llama-3.3-70b-versatile' }) };
  await P.callAIWithFailover('what is new?', [], 'groq:llama-3.3-70b-versatile', null, hist, null, { ctx });
  const g = calls.find((c) => c.url.includes('groq.com')).body.messages;
  assert.equal(g.filter((m) => /WEB_SEARCH_RESULTS/.test(m.content)).length, 1);
  assert.match(g.at(-1).content, /WEB_SEARCH_RESULTS/); assert.equal(g[0].content, 'earlier q');
});

test('search proxy not deployed: answer still comes, with a warning, and the model is told', async () => {
  reset(); setters.ws(true, false, 'proxy');
  route((url, body) => url.includes('netlify') ? new Response('Not found', { status: 404 }) :
    url.includes('googleapis') ? json(gem('answer')) : json({ choices: [{ message: { content: 'x' } }] }));
  const ctx = { search: P.makeSearchState({ text: 'q', history: [U('q')], modelValue: 'gemini:m' }) };
  const out = await P.callAIWithFailover('q', [], 'gemini:m', null, [U('q')], null, { ctx });
  assert.equal(out, 'answer'); assert.ok(S.toasts.some((t) => /SEARCH_PROXY_NOT_AVAILABLE/.test(t)));
  assert.match(calls.at(-1).body.contents.at(-1).parts[0].text, /WEB_SEARCH_WAS_REQUESTED_BUT_FAILED/);
});

test('deep research: plan, search, read, reflect, then a dossier prompt with numbered sources', async () => {
  reset(); setters.ws(false, true, 'auto');
  let planned = 0;
  route((url, body) => {
    if (url.includes('netlify')) return body.action === 'search'
      ? json({ results: [1, 2, 3].map((i) => ({ title: 'T' + body.query + i, url: `https://s${i}.example/${encodeURIComponent(body.query)}`, snippet: 'sn' })) })
      : json({ title: 'Page', text: 'content of ' + body.url });
    const p = JSON.stringify(body.contents);
    if (/research planner/.test(p)) { planned++; return json(gem('{"subquestions":["a"],"queries":["alpha","beta"]}')); }
    if (/reviewing research notes/.test(p)) return json(gem('{"enough":true,"gaps":[],"followup_queries":[]}'));
    return json(gem('REPORT [1]', { finishReason: 'STOP' }));
  });
  const prog = [];
  const S0 = P.makeSearchState({ text: 'compare x and y', history: [U('compare x and y')], modelValue: 'gemini:gemini-2.5-flash' }); S0.onStatus = (m) => prog.push(m);
  const ctx = { search: S0 };
  const out = await P.callAIWithFailover('compare x and y', [], 'gemini:gemini-2.5-flash', null, [U('compare x and y')], null, { ctx });
  assert.equal(out, 'REPORT [1]'); assert.equal(ctx.searchMode, 'research'); assert.ok(ctx.sources.length >= 3);
  assert.match(calls.at(-1).body.contents.at(-1).parts[0].text, /DEEP_RESEARCH_DOSSIER/);
  assert.ok(prog.some((m) => /PLANNING_RESEARCH/.test(m)));
});

test('history: merges same-role turns, drops leading assistant, adds continue nudge', () => {
  const t = P.normalizeTurns([{ role: 'assistant', content: 'x' }, U('a'), U('b'), { role: 'assistant', content: 'c' }], '');
  assert.deepEqual(t.map((x) => x.role), ['user', 'assistant', 'user']);
  assert.equal(t[0].content, 'a\n\nb'); assert.match(t[2].content, /Continue exactly/);
  assert.equal(P.normalizeTurns([], 'p')[0].content, 'p');
});

test('fitTurns drops the oldest turns, keeps the latest, trims a single oversized turn, limits image turns', () => {
  const big = 'x'.repeat(1000);
  const turns = [U(big), { role: 'assistant', content: big, images: [], files: [] }, U(big), { role: 'assistant', content: big, images: [], files: [] }, U('last')];
  const f = P.fitTurns(turns, 2500);
  assert.equal(f.at(-1).content, 'last'); assert.equal(f[0].role, 'user'); assert.ok(f.length < turns.length);
  const one = P.fitTurns([U('q', { files: [{ name: 'a.txt', text: 'y'.repeat(5000) }] })], 1000);
  assert.ok(one[0].files[0].text.length < 1100);
  const im = { mime: 'image/jpeg', data: 'AAA' };
  const withImgs = P.fitTurns([U('1', { images: [im] }), { role: 'assistant', content: 'a', images: [], files: [] }, U('2', { images: [im] }), { role: 'assistant', content: 'a', images: [], files: [] }, U('3', { images: [im] })], 1e6);
  assert.deepEqual(withImgs.map((t) => t.images.length), [0, 0, 1, 0, 1]);
});

test('Groq without vision gets a note instead of images; vision models get image_url parts', async () => {
  reset();
  route(() => json({ choices: [{ message: { content: 'ok' } }] }));
  const im = { mime: 'image/jpeg', data: 'QUJD' };
  await P.callAIWithFailover('x', [], 'groq:llama-3.3-70b-versatile', null, [U('look', { images: [im] })], null, { noFallback: true });
  assert.match(calls.at(-1).body.messages.at(-1).content, /cannot view images/);
  await P.callAIWithFailover('x', [], 'groq:meta-llama/llama-4-scout-17b-16e-instruct', null, [U('look', { images: [im] })], null, { noFallback: true });
  const c = calls.at(-1).body.messages.at(-1).content; assert.equal(c[1].type, 'image_url'); assert.match(c[1].image_url.url, /^data:image\/jpeg;base64,QUJD/);
});

test('images force a vision-capable model first', async () => {
  reset(); S.config.textModels = ['groq:llama-3.3-70b-versatile', 'gemini:gemini-2.5-flash'];
  route((url) => url.includes('googleapis') ? json(gem('seen')) : json({ choices: [{ message: { content: 'blind' } }] }));
  const out = await P.callAIWithFailover('x', [], 'groq:llama-3.3-70b-versatile', null, [U('look', { images: [{ mime: 'image/jpeg', data: 'QQ' }] })], null, {});
  assert.equal(out, 'seen');
  S.config.textModels = ['gemini:gemini-2.5-flash', 'groq:llama-3.3-70b-versatile'];
});

test('<think> blocks are hidden while streaming and in the result', async () => {
  reset();
  route(() => sse([{ choices: [{ delta: { content: '<think>secret rea' } }] }, { choices: [{ delta: { content: 'soning</think>The answer' } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }]));
  const seen = [];
  const out = await P.callAIWithFailover('x', [], 'groq:llama-3.3-70b-versatile', null, [U('x')], (t) => seen.push(t), { noFallback: true });
  assert.equal(out, 'The answer'); assert.ok(seen.every((s) => !s.includes('secret')));
});

test('JSON mode: Gemini gets response_mime_type, utility calls do not', async () => {
  reset(); setters.json(true);
  route(() => json(gem('{}')));
  await P.callAIWithFailover('x', [], 'gemini:m', null, [U('x')], null, {});
  assert.equal(calls.at(-1).body.generationConfig.response_mime_type, 'application/json');
  await P.callAIWithFailover('x', [], 'gemini:m', null, [], null, { utility: true });
  assert.equal(calls.at(-1).body.generationConfig.response_mime_type, undefined);
  assert.equal(calls.at(-1).body.system_instruction, undefined);
});

test('friendlyError unwraps JSON and never leaks keys', () => {
  const e = P.friendlyError(new Error('HTTP_400: {"error":{"message":"API key not valid. key=AIzaSyABCDEFGHIJKLMNOP"}}'));
  assert.match(e, /^HTTP_400: API key not valid/); assert.ok(!e.includes('AIzaSyABCDEFGH'));
});

test('STT: Groq fails on first model, Gemini transcribes with a proper prompt and mime', async () => {
  reset(); S.config.sttModels = ['groq:whisper-large-v3-turbo', 'gemini:gemini-2.5-flash'];
  globalThis.FormData = globalThis.FormData || class {};
  globalThis.fileToBase64 = async () => 'QQ==';
  route((url) => url.includes('groq.com') ? json({ error: { message: 'x' } }, 500) : json(gem(' hello world ')));
  const file = new File([new Uint8Array([1, 2, 3])], 'rec.mp4', { type: 'audio/mp4;codecs=mp4a' });
  const t = await P.processSTT(file);
  assert.equal(t, 'hello world');
  const body = calls.at(-1).body; assert.equal(body.contents[0].parts[1].inline_data.mime_type, 'audio/mp4'); assert.match(body.contents[0].parts[0].text, /verbatim/);
});

import fs from 'node:fs';
import { buildIndex, chunkGita, chunkBook } from '../lib/retrieval.js';
test('Geeta mode: system prompt carries ~8 retrieved verses, not the whole book', async () => {
  reset();
  const idx = buildIndex(chunkGita(fs.readFileSync(new URL('../bhagawad_geeta_knowledge.txt', import.meta.url), 'utf8')));
  setters.gita(true, idx);
  const sys = await P.buildSystemPrompt('I feel anxious about my exam results', [U('I feel anxious about my exam results')], {});
  setters.gita(false, null);
  assert.match(sys, /Retrieved Bhagavad Gita verses/); assert.ok((sys.match(/\[Bhagavad Gita \d+\.\d+\]/g) || []).length >= 4);
  assert.ok(sys.length < 20000, 'prompt is ' + sys.length);
});

test('Numerology mode: numbers computed by code + matching book sections', async () => {
  reset();
  const chunks = chunkBook(fs.readFileSync(new URL('../knowledge_numerology.txt', import.meta.url), 'utf8'));
  setters.num(true, buildIndex(chunks), chunks);
  const sys = await P.buildSystemPrompt('My name is Harish Johari and I was born 12/03/1934. What is my destiny?', [U('My name is Harish Johari and I was born 12/03/1934. What is my destiny?')], {});
  setters.num(false, null, []);
  assert.match(sys, /COMPUTED_BY_CODE/); assert.match(sys, /Psychic number[^\n]*3/); assert.match(sys, /Name number[^\n]*7 \(compound 70\)/);
  assert.match(sys, /and Number 3|and Number 7/); assert.ok(sys.length < 25000, 'prompt is ' + sys.length);
});

test('summarization: folds old turns once, then reuses the cached summary', async () => {
  reset(); setters.sum(true);
  let n = 0;
  route(() => { n++; return json(gem('SUMMARY TEXT')); });
  const hist = Array.from({ length: 12 }, (_, i) => ({ id: 'm' + i, role: i % 2 ? 'assistant' : 'user', content: 'msg ' + i, images: [], files: [] }));
  const a = await P.applySummarization(hist, 'gemini:m', null);
  assert.match(a[0].content, /SUMMARY TEXT/); assert.equal(a.length, 1 + 4); assert.equal(n, 1);
  const b = await P.applySummarization([...hist, { id: 'm12', role: 'user', content: 'new', images: [], files: [] }], 'gemini:m', null);
  assert.equal(n, 1, 'cache reused'); assert.equal(b.at(-1).content, 'new');
  setters.sum(false);
});
