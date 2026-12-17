// Deterministic numerology maths (so the model never has to add digits itself).
// Follows Harish Johari's book: psychic number = day of birth, destiny number = day+month+year digits,
// name number = letters in the "Unit System" (Pythagorean: A=1 ... I=9, J=1 ... R=9, S=1 ... Z=8).

const MONTHS = { jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8,
  sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12 };

export function digitSum(n) {
  return String(Math.abs(n)).split('').reduce((a, d) => a + (+d || 0), 0);
}

export function reduce(n) {
  let x = Math.abs(Math.trunc(n));
  while (x > 9) x = digitSum(x);
  return x;
}

export function letterValue(ch) {
  const c = ch.toUpperCase().charCodeAt(0) - 64;
  if (c < 1 || c > 26) return 0;
  return ((c - 1) % 9) + 1;
}

export function nameTotal(name) {
  return String(name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').split('').reduce((a, ch) => a + letterValue(ch), 0);
}

function validDate(d, m, y) {
  if (!(y >= 1000 && y <= 2999 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function parseDOB(text) {
  const t = String(text || '');
  let m;
  // DD/MM/YYYY, DD-MM-YYYY, DD.MM.YYYY  (Indian/UK order, as the app asks for)
  const re1 = /\b(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})\b/g;
  while ((m = re1.exec(t))) { const d = +m[1], mo = +m[2], y = +m[3]; if (validDate(d, mo, y)) return { day: d, month: mo, year: y }; }
  // YYYY-MM-DD
  const re2 = /\b(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})\b/g;
  while ((m = re2.exec(t))) { const y = +m[1], mo = +m[2], d = +m[3]; if (validDate(d, mo, y)) return { day: d, month: mo, year: y }; }
  // 12 May 1934 / 12th May, 1934
  const re3 = /\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([A-Za-z]{3,9})\.?,?\s+(\d{4})\b/g;
  while ((m = re3.exec(t))) { const mo = MONTHS[m[2].toLowerCase()]; if (mo && validDate(+m[1], mo, +m[3])) return { day: +m[1], month: mo, year: +m[3] }; }
  // May 12, 1934
  const re4 = /\b([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/g;
  while ((m = re4.exec(t))) { const mo = MONTHS[m[1].toLowerCase()]; if (mo && validDate(+m[2], mo, +m[3])) return { day: +m[2], month: mo, year: +m[3] }; }
  return null;
}

export function parseName(text) {
  const t = String(text || '');
  const re = /(?:my\s+(?:full\s+|popular\s+)?name\s+is|(?:full\s+|popular\s+)?name\s*(?:is|:|-|=)|i\s+am\s+called|i\s+am|this\s+is|for\s+the\s+name|name\s+of\s+the\s+person\s+is)\s+["“']?([A-Za-z][A-Za-z.'’\-]*(?:\s+[A-Za-z][A-Za-z.'’\-]*){0,4})/i;
  const m = t.match(re);
  if (!m) return null;
  const stop = new Set(['born', 'and', 'dob', 'date', 'on', 'from', 'in', 'a', 'an', 'the', 'my', 'was', 'who', 'male', 'female', 'years', 'year', 'please', 'tell', 'can', 'want', 'wanting', 'looking']);
  const words = [];
  for (const w of m[1].trim().split(/\s+/)) {
    if (stop.has(w.toLowerCase())) break;
    words.push(w.replace(/[.'’\-]+$/, ''));
  }
  const name = words.join(' ').trim();
  return name.length >= 2 ? name : null;
}

export function analyze(text) {
  const out = {};
  const dob = parseDOB(text);
  if (dob) {
    out.dob = dob;
    out.psychic = { compound: dob.day, single: reduce(dob.day) };
    const total = digitSum(dob.day) + digitSum(dob.month) + digitSum(dob.year);
    out.destiny = { compound: total, single: reduce(total), expression: `${[...String(dob.day), ...String(dob.month), ...String(dob.year)].join(' + ')} = ${total}` };
  }
  const name = parseName(text);
  if (name) {
    const parts = name.split(/\s+/);
    const full = nameTotal(name);
    out.name = { text: name, compound: full, single: reduce(full) };
    if (parts.length > 1) {
      const f = nameTotal(parts[0]);
      const l = nameTotal(parts[parts.length - 1]);
      out.firstName = { text: parts[0], compound: f, single: reduce(f) };
      out.familyName = { text: parts[parts.length - 1], compound: l, single: reduce(l) };
    }
  }
  return out;
}

export function numbersToQueryWords(a) {
  const w = [];
  for (const k of ['psychic', 'destiny', 'name']) if (a[k]) w.push(`number ${a[k].single}`, String(a[k].compound));
  return w.join(' ');
}

export function formatAnalysis(a) {
  if (!a || (!a.dob && !a.name)) return '';
  const L = ['COMPUTED_BY_CODE (exact arithmetic — do not recompute, use these values as given):'];
  const fmt = (c, s) => (c === s ? `${s}` : `${s} (compound ${c})`);
  if (a.dob) {
    L.push(`- Date of birth: ${String(a.dob.day).padStart(2, '0')}/${String(a.dob.month).padStart(2, '0')}/${a.dob.year}`);
    L.push(`- Psychic number (day of birth ${a.dob.day}): ${fmt(a.psychic.compound, a.psychic.single)}`);
    L.push(`- Destiny number (${a.destiny.expression}): ${fmt(a.destiny.compound, a.destiny.single)}`);
  }
  if (a.name) {
    L.push(`- Name number for "${a.name.text}" (Unit System letter values): ${fmt(a.name.compound, a.name.single)}`);
    if (a.firstName) L.push(`- First name "${a.firstName.text}": ${fmt(a.firstName.compound, a.firstName.single)}; family name "${a.familyName.text}": ${fmt(a.familyName.compound, a.familyName.single)}`);
  }
  return L.join('\n');
}
