import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { extractFile, rowsToMarkdown, looksBinary } from '../lib/files.js';

const require = createRequire(import.meta.url);
// The browser bundles are what index.html loads from the CDN, so test those.
const XLSX = require('xlsx/dist/xlsx.full.min.js'), JSZip = require('jszip/dist/jszip.min.js'), mammoth = require('mammoth/mammoth.browser.min.js');
const getLib = async (n) => ({ xlsx: XLSX, mammoth, jszip: JSZip })[n];
const F = (data, name, type = '') => new File([data], name, { type });

test('plain text, csv, html and binary detection', async () => {
  assert.deepEqual(await extractFile(F('hello', 'a.txt', 'text/plain'), {}), { text: 'hello', kind: 'text' });
  assert.equal((await extractFile(F('a,b\n1,2', 'a.csv', 'text/csv'), {})).text, 'a,b\n1,2');
  const html = await extractFile(F('<html><script>x()</script><body><p>Hi there</p></body></html>', 'a.html', 'text/html'), {});
  assert.ok(['html', 'text'].includes(html.kind) && html.text.includes('Hi there'));
  const bin = await extractFile(F(new Uint8Array([0, 1, 2, 0, 255, 0]), 'x.dat'), {});
  assert.equal(bin.kind, 'binary'); assert.ok(looksBinary('\u0000abc'));
  assert.equal((await extractFile(F('x', 'a.zip'), {})).kind, 'binary');
  assert.equal((await extractFile(F('x', 'a.mp4', 'video/mp4'), {})).kind, 'video');
  assert.equal((await extractFile(F('x', 'a.png', 'image/png'), {})).kind, 'image');
});

test('xlsx -> markdown tables per sheet', async () => {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Name', 'Qty'], ['Apple', 3], ['Pear | green', 5]]), 'Fruit');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['x']]), 'Second');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  const r = await extractFile(F(buf, 'f.xlsx'), { getLib });
  assert.equal(r.kind, 'spreadsheet'); assert.match(r.text, /### Sheet: Fruit\n\| Name \| Qty \|\n\| --- \| --- \|\n\| Apple \| 3 \|/); assert.match(r.text, /Pear \\\| green/); assert.match(r.text, /### Sheet: Second/);
});

test('docx text via mammoth, pptx slides + notes via JSZip', async () => {
  const docx = new JSZip();
  docx.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  docx.file('_rels/.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  docx.file('word/document.xml', '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Quarterly report</w:t></w:r></w:p><w:p><w:r><w:t>Revenue grew.</w:t></w:r></w:p></w:body></w:document>');
  const d = await extractFile(F(await docx.generateAsync({ type: 'nodebuffer' }), 'r.docx'), { getLib });
  assert.equal(d.kind, 'docx'); assert.match(d.text, /Quarterly report\n+Revenue grew\./);

  const pptx = new JSZip();
  const slide = (t) => `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="p"><p:txBody><a:p><a:r><a:t>${t}</a:t></a:r></a:p></p:txBody></p:sld>`;
  pptx.file('ppt/slides/slide2.xml', slide('Second &amp; last')); pptx.file('ppt/slides/slide1.xml', slide('Title slide')); pptx.file('ppt/notesSlides/notesSlide1.xml', slide('say hello'));
  const p = await extractFile(F(await pptx.generateAsync({ type: 'nodebuffer' }), 's.pptx'), { getLib });
  assert.equal(p.kind, 'presentation'); assert.match(p.text, /### Slide 1\nTitle slide\n\(Speaker notes: say hello\)\n\n### Slide 2\nSecond & last/);
});

test('pdf: text layer extracted; scanned PDFs are flagged; audio goes through transcription', async () => {
  const mk = (pages) => ({ getDocument: () => ({ promise: Promise.resolve({ numPages: pages.length, getPage: async (i) => ({ getTextContent: async () => ({ items: pages[i - 1].map((str) => ({ str })) }) }) }) }) });
  const good = await extractFile(F('%PDF', 'a.pdf', 'application/pdf'), { pdfjs: mk([['Hello', 'world, this is a long enough page of text to count as text'], ['Page two has plenty of words too, certainly more than forty characters.']]) });
  assert.match(good.text, /\[page 1\]\nHello world/); assert.ok(!good.scanned);
  const scanned = await extractFile(F('%PDF', 'a.pdf', 'application/pdf'), { pdfjs: mk([[''], ['']]) });
  assert.equal(scanned.scanned, true);
  const a = await extractFile(F('x', 'v.m4a', 'audio/mp4'), { transcribe: async () => 'spoken words' });
  assert.equal(a.text, '[AUDIO_TRANSCRIPT]\nspoken words');
  assert.match((await extractFile(F('x', 'v.mp3', 'audio/mpeg'), {})).text, /TRANSCRIPTION_UNAVAILABLE/);
});

test('rowsToMarkdown caps rows and escapes cells', () => {
  const rows = [['h1', 'h2'], ...Array.from({ length: 250 }, (_, i) => [i, 'a\nb'])];
  const md = rowsToMarkdown(rows);
  assert.match(md, /50 more rows not shown/); assert.ok(!md.includes('a\nb'));
  assert.equal(rowsToMarkdown([[], ['', '']]), '(empty sheet)');
});
