import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import { buildIndex, search, chunkGita, chunkBook, sectionChunks, expandGitaQuery, formatGitaPassage, packPassages, tokenize } from '../lib/retrieval.js';

const read = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const verses = chunkGita(read('bhagawad_geeta_knowledge.txt'));
const gita = buildIndex(verses);

test('parses all 701 verses of the Gita file', () => {
  assert.equal(verses.length, 701);
  assert.ok(verses.every((v) => v.id && v.chapter && v.translation !== undefined));
  assert.ok(verses.find((v) => v.id === '2.47').translation.toLowerCase().includes('action'));
});

test('life-situation queries retrieve fitting verses', () => {
  const ids = (q) => search(gita, expandGitaQuery(q), 8).map((h) => h.chunk.id);
  assert.ok(ids('how do I control my anger').some((i) => ['2.62', '2.63', '16.21', '3.37', '3.36'].includes(i)));
  assert.ok(ids('fear of death').some((i) => i.startsWith('2.')));
  assert.ok(ids('doing my duty without attachment to results').includes('2.47'));
  assert.equal(search(gita, '', 5).length, 0);
});

test('packPassages respects the character budget', () => {
  const hits = search(gita, 'mind control', 20).map((h) => h.chunk);
  assert.ok(packPassages(hits, formatGitaPassage, 3000).length < 3600);
});

test('numerology book is chunked by section and planet sections are addressable', () => {
  const chunks = chunkBook(read('knowledge_numerology.txt'));
  assert.ok(chunks.length > 100);
  assert.ok(sectionChunks(chunks, 1, 2).length > 0 && sectionChunks(chunks, 9, 2).length > 0);
  const idx = buildIndex(chunks);
  assert.ok(search(idx, 'Saturn discipline karma', 3).length > 0);
});

test('tokenizer folds diacritics and drops stop words', () => {
  assert.deepEqual(tokenize('The Kṛṣṇa and Arjuna'), tokenize('krsna arjuna'));
});
