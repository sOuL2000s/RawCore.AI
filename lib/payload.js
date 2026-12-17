// Redacts a request body before it is stored with a message (Firestore docs are capped at 1 MiB).
export function redactPayload(body, { maxString = 3000, maxTotal = 120000 } = {}) {
  const seen = new WeakSet();
  const walk = (v, key) => {
    if (typeof v === 'string') {
      if (v.length > maxString) return `${v.slice(0, 400)}… [${v.length - 400} more characters omitted]`;
      return v;
    }
    if (Array.isArray(v)) return v.map((x) => walk(x, key));
    if (v && typeof v === 'object') {
      if (seen.has(v)) return '[circular]';
      seen.add(v);
      const o = {};
      for (const [k, x] of Object.entries(v)) {
        if ((k === 'data' || k === 'url') && typeof x === 'string' && x.length > 200) o[k] = `[${x.length} chars omitted]`;
        else o[k] = walk(x, k);
      }
      return o;
    }
    return v;
  };
  let s = JSON.stringify(walk(body), null, 2);
  if (s.length > maxTotal) s = s.slice(0, maxTotal) + `\n… [payload truncated: ${s.length - maxTotal} more characters]`;
  return s;
}
