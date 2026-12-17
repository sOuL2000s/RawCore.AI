// Attachment readers: turns uploaded files into text the model can use.
// Heavy parsers (SheetJS, mammoth, JSZip) are loaded lazily through deps.getLib(name).

export const LIB_URLS = {
  xlsx: 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js',
  mammoth: 'https://cdn.jsdelivr.net/npm/mammoth@1.13.1/mammoth.browser.min.js',
  jszip: 'https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js'
};
export const LIB_GLOBALS = { xlsx: 'XLSX', mammoth: 'mammoth', jszip: 'JSZip' };

const loading = new Map();
export function loadScriptOnce(name, doc = document, win = window) {
  const g = LIB_GLOBALS[name];
  if (win[g]) return Promise.resolve(win[g]);
  if (loading.has(name)) return loading.get(name);
  const p = new Promise((resolve, reject) => {
    const s = doc.createElement('script');
    s.src = LIB_URLS[name];
    s.async = true;
    s.onload = () => (win[g] ? resolve(win[g]) : reject(new Error(`${name}_LOADED_BUT_GLOBAL_MISSING`)));
    s.onerror = () => { loading.delete(name); reject(new Error(`FAILED_TO_LOAD_${name.toUpperCase()}`)); };
    doc.head.appendChild(s);
  });
  loading.set(name, p);
  return p;
}

const EXT = (name) => (String(name).toLowerCase().match(/\.([a-z0-9]+)$/) || [])[1] || '';

export function looksBinary(s) {
  if (!s) return false;
  const sample = s.slice(0, 4000);
  if (sample.includes('\u0000')) return true;
  const bad = (sample.match(/\uFFFD/g) || []).length;
  return bad / sample.length > 0.05;
}

export function rowsToMarkdown(rows, { maxRows = 200, maxCols = 30 } = {}) {
  const clean = rows.filter((r) => r && r.some((c) => String(c ?? '').trim() !== ''));
  if (!clean.length) return '(empty sheet)';
  const width = Math.min(maxCols, Math.max(...clean.map((r) => r.length)));
  const cell = (v) => String(v ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
  const norm = (r) => Array.from({ length: width }, (_, i) => cell(r[i]));
  const head = norm(clean[0]);
  const body = clean.slice(1, 1 + maxRows).map(norm);
  let md = `| ${head.join(' | ')} |\n| ${head.map(() => '---').join(' | ')} |\n` + body.map((r) => `| ${r.join(' | ')} |`).join('\n');
  if (clean.length - 1 > maxRows) md += `\n… (${clean.length - 1 - maxRows} more rows not shown)`;
  return md;
}

export function pptxSlideText(xml) {
  const out = [];
  const re = /<a:p\b[\s\S]*?<\/a:p>/g;
  let m;
  while ((m = re.exec(xml))) {
    const line = [...m[0].matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/g)].map((x) => x[1]).join('');
    if (line.trim()) out.push(line.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'"));
  }
  return out.join('\n');
}

async function readText(file) {
  if (typeof file.text === 'function') return file.text();
  return new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = reject; r.readAsText(file); });
}
async function readBuffer(file) {
  if (typeof file.arrayBuffer === 'function') return file.arrayBuffer();
  return new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = reject; r.readAsArrayBuffer(file); });
}

/**
 * @returns {Promise<{text: string|null, kind: string, scanned?: boolean, note?: string}>}
 * deps: { getLib(name), pdfjs, transcribe(file) }
 */
export async function extractFile(file, deps = {}) {
  const name = file.name || 'file';
  const ext = EXT(name);
  const type = (file.type || '').toLowerCase();
  try {
    if (type.startsWith('image/')) return { text: null, kind: 'image' };

    if (type === 'application/pdf' || ext === 'pdf') {
      if (!deps.pdfjs) return { text: '[PDF_PARSER_UNAVAILABLE]', kind: 'pdf' };
      const pdf = await deps.pdfjs.getDocument({ data: await readBuffer(file) }).promise;
      let full = '';
      for (let i = 1; i <= pdf.numPages; i++) {
        const page = await pdf.getPage(i);
        const tc = await page.getTextContent();
        full += `\n[page ${i}]\n` + tc.items.map((it) => it.str).join(' ');
      }
      const avg = full.replace(/\[page \d+\]/g, '').trim().length / Math.max(1, pdf.numPages);
      if (avg < 40) return { text: '', kind: 'pdf', scanned: true, note: 'SCANNED_PDF_NO_TEXT_LAYER' };
      return { text: full.trim(), kind: 'pdf' };
    }

    if (ext === 'docx' || type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
      const mammoth = await deps.getLib('mammoth');
      const r = await mammoth.extractRawText({ arrayBuffer: await readBuffer(file) });
      return { text: r.value.trim(), kind: 'docx' };
    }

    if (['xlsx', 'xlsm', 'xls', 'ods'].includes(ext) || /spreadsheet|ms-excel/.test(type)) {
      const XLSX = await deps.getLib('xlsx');
      const wb = XLSX.read(await readBuffer(file), { type: 'array' });
      const parts = wb.SheetNames.slice(0, 12).map((sn) => {
        const rows = XLSX.utils.sheet_to_json(wb.Sheets[sn], { header: 1, raw: false, defval: '' });
        return `### Sheet: ${sn}\n${rowsToMarkdown(rows)}`;
      });
      return { text: parts.join('\n\n'), kind: 'spreadsheet' };
    }

    if (ext === 'pptx' || type === 'application/vnd.openxmlformats-officedocument.presentationml.presentation') {
      const JSZip = await deps.getLib('jszip');
      const zip = await JSZip.loadAsync(await readBuffer(file));
      const num = (p) => +(p.match(/(\d+)\.xml$/) || [])[1] || 0;
      const slides = Object.keys(zip.files).filter((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p)).sort((a, b) => num(a) - num(b));
      const out = [];
      for (const p of slides) {
        const t = pptxSlideText(await zip.files[p].async('string'));
        const notesPath = `ppt/notesSlides/notesSlide${num(p)}.xml`;
        const notes = zip.files[notesPath] ? pptxSlideText(await zip.files[notesPath].async('string')) : '';
        out.push(`### Slide ${num(p)}\n${t}${notes ? `\n(Speaker notes: ${notes})` : ''}`);
      }
      return { text: out.join('\n\n') || '(no text found on slides)', kind: 'presentation' };
    }

    if (type.startsWith('audio/') || ['mp3', 'wav', 'm4a', 'ogg', 'oga', 'flac', 'webm', 'aac'].includes(ext) && !type.startsWith('video/')) {
      if (!deps.transcribe) return { text: '[AUDIO_ATTACHED_BUT_TRANSCRIPTION_UNAVAILABLE]', kind: 'audio' };
      const t = await deps.transcribe(file);
      return { text: `[AUDIO_TRANSCRIPT]\n${t}`, kind: 'audio' };
    }

    if (type.startsWith('video/') || ['mp4', 'mov', 'mkv', 'avi'].includes(ext)) {
      return { text: `[VIDEO_FILE ${name}: video content cannot be read here; attach its audio track or a transcript instead]`, kind: 'video' };
    }

    if (['zip', 'rar', '7z', 'gz', 'tar', 'exe', 'dll', 'bin', 'iso', 'apk'].includes(ext)) {
      return { text: `[BINARY_ARCHIVE ${name}: not readable]`, kind: 'binary' };
    }

    const raw = await readText(file);
    if (looksBinary(raw)) return { text: `[BINARY_FILE ${name}: not readable as text]`, kind: 'binary' };
    if (ext === 'html' || ext === 'htm' || type === 'text/html') {
      if (typeof DOMParser !== 'undefined') {
        const d = new DOMParser().parseFromString(raw, 'text/html');
        d.querySelectorAll('script,style,noscript').forEach((n) => n.remove());
        return { text: (d.body ? d.body.textContent : raw).replace(/\n\s*\n\s*\n+/g, '\n\n').trim(), kind: 'html' };
      }
    }
    return { text: raw, kind: 'text' };
  } catch (e) {
    return { text: `[ERROR_READING_${name}: ${String(e.message || e).slice(0, 120)}]`, kind: 'error' };
  }
}
