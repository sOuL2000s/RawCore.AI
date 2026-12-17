// RawCore retrieval: tiny dependency-free BM25 index + chunkers for the Gita and numerology books.
// Used so the two "knowledge" modes send only the few relevant passages instead of ~400 KB of text.

const STOPWORDS = new Set(('a an and are as at be but by for from has have he her him his how i if in into is it its me my no not of on or our she so ' +
  'than that the their them then there these they this to up us was we were what when where which who why will with would you your can could should do does did ' +
  'about tell please explain say said give me').split(/\s+/));

// Life-themes -> vocabulary that actually appears in the Gita translations.
const GITA_THESAURUS = {
  stress: 'restless mind equanimity peace', anxiety: 'restless mind fear peace equanimity', anxious: 'restless mind fear peace',
  worry: 'restless mind fear peace', fear: 'fear fearless courage', afraid: 'fear fearless', angry: 'anger wrath desire', anger: 'anger wrath desire passion',
  work: 'action duty karma', job: 'action duty karma work', career: 'action duty karma work', duty: 'duty action dharma', failure: 'fruits action success failure equal',
  fail: 'fruits action success failure equal', result: 'fruits action attachment', results: 'fruits action attachment', success: 'fruits action success failure equal',
  sad: 'sorrow grief', sadness: 'sorrow grief', depressed: 'sorrow grief dejection', depression: 'sorrow grief dejection', grief: 'sorrow grief lament',
  love: 'devotion love beloved', devotion: 'devotion bhakti love', god: 'supreme lord devotion', focus: 'meditation mind steady concentration', concentrate: 'meditation mind steady concentration',
  mind: 'mind controlled restless steady', meditate: 'meditation yoga seat mind', meditation: 'meditation yoga seat mind', death: 'soul immortal death birth body', die: 'soul immortal death birth',
  soul: 'soul self immortal', money: 'wealth greed desire', wealth: 'wealth greed desire', greed: 'greed desire hell', lust: 'desire lust anger', desire: 'desire lust anger',
  confusion: 'delusion doubt confusion', confused: 'delusion doubt confusion', doubt: 'doubt delusion knowledge', decision: 'doubt delusion duty action', lazy: 'action inaction sloth',
  procrastination: 'action inaction sloth', ego: 'ego pride egoism', pride: 'ego pride arrogance', friend: 'friend equal enemy', enemy: 'friend enemy equal',
  happiness: 'happiness joy peace sattvic', happy: 'happiness joy peace', peace: 'peace tranquility equanimity', anything: '', life: 'life purpose self',
  purpose: 'purpose duty self dharma', discipline: 'discipline yoga self control', habit: 'self control discipline senses', senses: 'senses control withdraw',
  food: 'food sattvic nature', sleep: 'sleep moderation yoga', relationship: 'attachment love friend', family: 'family attachment duty kinsmen', war: 'battle duty fight', fight: 'battle duty fight'
};

export function stripDiacritics(s) {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function stem(w) {
  if (w.length > 5 && w.endsWith('ing')) return w.slice(0, -3);
  if (w.length > 4 && w.endsWith('ed')) return w.slice(0, -2);
  if (w.length > 4 && w.endsWith('es')) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

export function tokenize(text) {
  const t = stripDiacritics(String(text || '').toLowerCase());
  const out = [];
  const re = /[\p{L}\p{M}\p{N}]+/gu;
  let m;
  while ((m = re.exec(t))) {
    const w = m[0];
    if (w.length < 2 && !/\d/.test(w)) continue;
    if (STOPWORDS.has(w)) continue;
    out.push(stem(w));
  }
  return out;
}

export function buildIndex(chunks) {
  const docs = [];
  const df = new Map();
  let total = 0;
  for (const c of chunks) {
    const toks = tokenize((c.title ? c.title + ' ' : '') + c.searchText);
    const tf = new Map();
    for (const t of toks) tf.set(t, (tf.get(t) || 0) + 1);
    for (const t of tf.keys()) df.set(t, (df.get(t) || 0) + 1);
    total += toks.length;
    docs.push({ chunk: c, tf, len: toks.length });
  }
  return { docs, df, avgLen: docs.length ? total / docs.length : 0, N: docs.length };
}

export function search(index, query, k = 6, { k1 = 1.4, b = 0.75 } = {}) {
  if (!index || !index.N) return [];
  const qTokens = tokenize(query);
  if (!qTokens.length) return [];
  const qtf = new Map();
  for (const t of qTokens) qtf.set(t, (qtf.get(t) || 0) + 1);
  const scored = [];
  for (const d of index.docs) {
    let score = 0;
    for (const [t, qn] of qtf) {
      const f = d.tf.get(t);
      if (!f) continue;
      const n = index.df.get(t) || 0;
      const idf = Math.log(1 + (index.N - n + 0.5) / (n + 0.5));
      score += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + b * (d.len / (index.avgLen || 1))))) * (1 + Math.log(qn));
    }
    if (score > 0) scored.push({ chunk: d.chunk, score });
  }
  scored.sort((a, b2) => b2.score - a.score);
  return scored.slice(0, k);
}

export function expandGitaQuery(q) {
  const extra = [];
  for (const w of tokenize(q)) if (GITA_THESAURUS[w]) extra.push(GITA_THESAURUS[w]);
  return extra.length ? `${q} ${extra.join(' ')}` : q;
}

// ---------- Gita ----------
// File layout: "Chapter N: Name" headings, then per verse "N . M", sanskrit, transliteration, "N.M. <translation>".
export function chunkGita(text) {
  const lines = String(text || '').split(/\r?\n/);
  const chapters = {};
  const verses = [];
  let chapter = 0, cur = null;
  const flush = () => {
    if (!cur) return;
    let translation = cur.trans.join(' ').replace(/\s+/g, ' ').trim();
    if (!translation && cur.sa.length) translation = '(No English translation is given for this verse in the source text.)';
    if (translation) {
      verses.push({
        id: `${cur.ch}.${cur.v}`, chapter: cur.ch, verse: cur.v, chapterName: chapters[cur.ch] || '',
        sanskrit: cur.sa.join(' / '), translit: cur.tr.join(' / '), translation,
        searchText: translation + ' ' + cur.tr.join(' ') + ' ' + (chapters[cur.ch] || ''),
        title: ''
      });
    }
    cur = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    let m;
    if ((m = line.match(/^Chapter (\d+): (.+)$/))) { flush(); chapter = +m[1]; chapters[chapter] = m[2].trim(); continue; }
    if ((m = line.match(/^(\d+) \. (\d+)(?:\s*-\s*\d+)?$/))) { flush(); cur = { ch: +m[1], v: +m[2], sa: [], tr: [], trans: [], inTrans: false }; continue; }
    if (!cur || !line) continue;
    if (/[\u0900-\u097F]/.test(line)) { cur.sa.push(line); continue; }
    if (!cur.inTrans && /^Swami .* did not comment/i.test(line)) continue;
    if (/^\d+\.\d+(?:-\d+)?\.?\s/.test(line)) { cur.inTrans = true; cur.trans.push(line.replace(/^\d+\.\d+(?:-\d+)?\.?\s*/, '')); continue; }
    if (cur.inTrans) cur.trans.push(line); else cur.tr.push(line);
  }
  flush();
  return verses;
}

export function formatGitaPassage(v) {
  return `[Bhagavad Gita ${v.id}] (Chapter ${v.chapter}: ${v.chapterName})\n${v.translation}` + (v.translit ? `\nSanskrit (transliterated): ${v.translit}` : '');
}

// ---------- Numerology book ----------
const NUM_SECTIONS = ['Introduction', 'The Vedic Square', 'The Sun and Number 1', 'The Moon and Number 2', 'Jupiter and Number 3', 'Rahu and Number 4',
  'Mercury and Number 5', 'Venus and Number 6', 'Ketu and Number 7', 'Saturn and Number 8', 'Mars and Number 9', 'Summary of Interaction Between Numbers',
  'The Compound Numbers', 'Projecting Into the Future', 'Relationships and Characteristics of Numbers Table', 'Footnotes'];

export function chunkBook(rawText, { size = 1300, overlapSentences = 1 } = {}) {
  const lines = String(rawText || '').replace(/\t/g, ' ').split(/\r?\n/);
  const norm = (s) => s.replace(/\s+/g, ' ').trim();
  // Skip the table of contents (first occurrence of every section name) by only recognising a heading
  // once we have passed the line "Introduction" for the second time.
  const sectionSet = new Map(NUM_SECTIONS.map((s) => [s.toLowerCase(), s]));
  let seenIntro = 0;
  let section = 'Front matter';
  const paras = []; // {section, text}
  let buf = [];
  const flushBuf = () => { if (buf.length) { paras.push({ section, text: buf.join(' ') }); buf = []; } };
  for (const l of lines) {
    const n = norm(l);
    if (!n) { flushBuf(); continue; }
    const hit = sectionSet.get(n.toLowerCase());
    if (hit) {
      if (hit === 'Introduction') seenIntro++;
      if (seenIntro >= 2 || (hit !== 'Introduction' && seenIntro >= 1 && paras.length > 5)) { flushBuf(); section = hit; continue; }
      continue; // table-of-contents entry
    }
    buf.push(n);
  }
  flushBuf();
  const chunks = [];
  let id = 0;
  for (const p of paras) {
    const sentences = p.text.split(/(?<=[.!?])\s+/);
    let cur = [];
    let len = 0;
    for (let i = 0; i < sentences.length; i++) {
      cur.push(sentences[i]); len += sentences[i].length + 1;
      if (len >= size) {
        chunks.push({ id: `n${id++}`, section: p.section, text: cur.join(' '), searchText: cur.join(' '), title: p.section });
        cur = overlapSentences ? cur.slice(-overlapSentences) : [];
        len = cur.reduce((a, s) => a + s.length + 1, 0);
      }
    }
    if (cur.length && (cur.length > overlapSentences || !chunks.length || chunks[chunks.length - 1].section !== p.section)) {
      chunks.push({ id: `n${id++}`, section: p.section, text: cur.join(' '), searchText: cur.join(' '), title: p.section });
    }
  }
  return chunks;
}

export function sectionChunks(chunks, n, limit = 3) {
  const re = new RegExp(`and Number ${n}$`, 'i');
  return chunks.filter((c) => re.test(c.section)).slice(0, limit);
}

export function formatBookPassage(c) {
  return `[Numerology book — ${c.section}]\n${c.text}`;
}

// Merge ranked results so the final context respects a character budget.
export function packPassages(passages, formatter, maxChars = 14000) {
  const out = [];
  let used = 0;
  for (const p of passages) {
    const s = formatter(p);
    if (used + s.length > maxChars && out.length) break;
    out.push(s); used += s.length;
  }
  return out.join('\n\n');
}
