// Slices the chat pipeline out of index.html (between two marker comments) and wraps it with stubs so it can be
// unit-tested in Node with a mocked fetch. Run automatically by tests/pipeline.test.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const a = html.indexOf('        // ====================================================================\n        //  CHAT PIPELINE');
const b = html.indexOf('        // ---------- send ----------');
if (a < 0 || b < 0 || b < a) throw new Error('pipeline markers not found in index.html');
const block = html.slice(a, b);

const lib = (f) => path.join(root, 'lib', f).replace(/\\/g, '/');
const header = `
import { buildIndex, search as bm25Search, chunkGita, chunkBook, sectionChunks, expandGitaQuery, formatGitaPassage, formatBookPassage, packPassages } from "${lib('retrieval.js')}";
import { analyze as analyzeNumerology, formatAnalysis as formatNumerology, numbersToQueryWords } from "${lib('numerology.js')}";
import { classifyError, worthTryingNextKey, worthRetrySameKey, supportsVision, supportsNativeSearch, buildModelChain, startKeyIndex, parseModel } from "${lib('failover.js')}";
import { redactPayload } from "${lib('payload.js')}";
import { callProxy, ProxyError, hostOf, dedupeSources, mergeResults, buildPlannerPrompt, parsePlan, formatWebContext, searchSystemNote, extractGeminiGrounding, applyGroundingCitations, collectGroqSources, buildSourcesBlock, linkifyCitations } from "${lib('search.js')}";
import { runDeepResearch, formatResearchDossier } from "${lib('research.js')}";
globalThis.window = globalThis.window || globalThis;
export const S = { config: { geminiKeys: ['g1','g2'], groqKeys: ['q1'], textModels: ['gemini:gemini-2.5-flash','groq:llama-3.3-70b-versatile'], rotationPolicy: 'round-robin' }, status: [], toasts: [], sys: '', model: '', stt: '' };
const config = new Proxy({}, { get: (_, k) => S.config[k], set: (_, k, v) => { S.config[k] = v; return true; } });
let currentGroqKeyIndex = 0, currentGeminiKeyIndex = 0;
const MAX_RETRIES = 1, BASE_DELAY = 1, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const updateKeyStatus = (...a) => S.status.push(a.slice(0, 3).join('/'));
let isJsonMode = false, isSummarizationEnabled = false, isBhagawanUvaachMode = false, isNumerologistMode = false, isRawMode = false, isGenerating = false;
const modelParams = {}; const clipboardHistory = []; let currentChatId = 'c1';
let gitaIndex = null, bookIndex = null, bookChunks = [];
const auth = { currentUser: null };
const db = null, getDocs = null, query = null, collection = null, orderBy = null;
const document = { getElementById: (id) => id === 'active-system-prompt' ? { value: S.sys } : id === 'stt-model-select' ? { value: S.stt || 'groq:whisper-large-v3-turbo' } : id === 'text-model-select' ? { value: S.model || 'gemini:gemini-2.5-flash' } : null };
window.showToast = (m) => S.toasts.push(m); window.showLoading = () => {};
export const setters = {
  json: (v) => { isJsonMode = v; }, sum: (v) => { isSummarizationEnabled = v; },
  gita: (v, idx) => { isBhagawanUvaachMode = v; gitaIndex = idx; },
  num: (v, i, c) => { isNumerologistMode = v; bookIndex = i; bookChunks = c; },
  ws: (w, d, b) => { webSearchEnabled = w; deepResearchEnabled = d; searchBackend = b; }
};
`;
const footer = `
export { callAIWithFailover, normalizeTurns, fitTurns, buildSystemPrompt, makeSearchState, applySummarization, friendlyError, stripThink, processSTT, loadMessageHistory };
`;
const outDir = path.join(root, 'tests', '.generated');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'pipeline.mjs'), header + block + footer);
