// Error classification and model-chain building for key rotation + model fallback.

export function parseModel(modelValue) {
  const s = String(modelValue || '');
  const i = s.indexOf(':');
  if (i === -1) return { provider: 'gemini', name: s };
  return { provider: s.slice(0, i).toLowerCase(), name: s.slice(i + 1) };
}

export function classifyError(err) {
  const msg = String((err && err.message) || err || '');
  if (err && (err.name === 'AbortError')) return { kind: 'abort', status: 0 };
  const m = msg.match(/HTTP_(\d{3})/);
  const status = m ? +m[1] : 0;
  if (status === 429 || /RESOURCE_EXHAUSTED|rate.?limit|quota/i.test(msg)) return { kind: 'rate_limit', status: status || 429 };
  if (status === 401 || status === 403 || /API key not valid|API_KEY_INVALID|invalid api key|permission denied/i.test(msg)) return { kind: 'auth', status: status || 401 };
  if (status === 404 || /model.*(not found|decommissioned|does not exist)|not supported for generateContent/i.test(msg)) return { kind: 'model_unavailable', status: status || 404 };
  if (status === 413 || /too large|request entity|context length|maximum context|tokens per minute/i.test(msg)) return { kind: 'too_large', status: status || 413 };
  if (status === 400) return { kind: 'bad_request', status };
  if (status >= 500) return { kind: 'server', status };
  if (/Failed to fetch|NetworkError|network|ECONN|timeout/i.test(msg)) return { kind: 'network', status: 0 };
  return { kind: 'other', status };
}

// Another key might fix it?
export function worthTryingNextKey(kind) {
  return !['bad_request', 'model_unavailable', 'too_large', 'abort'].includes(kind);
}

// Retrying the same key after a short pause might fix it?
export function worthRetrySameKey(kind) {
  return kind === 'server' || kind === 'network';
}

const VISION_GROQ = /llama-4|vision|scout|maverick/i;
export function supportsVision(modelValue) {
  const { provider, name } = parseModel(modelValue);
  if (provider === 'gemini') return true;
  if (provider === 'groq') return VISION_GROQ.test(name);
  return false;
}

export function supportsNativeSearch(modelValue) {
  const { provider, name } = parseModel(modelValue);
  if (provider === 'gemini') return /gemini/i.test(name) && !/embedding|imagen|veo|tts|live|gemma|robotics/i.test(name);
  if (provider === 'groq') return /compound/i.test(name);
  return false;
}

/**
 * Order in which models are tried: the selected one first, then the rest in the admin's order.
 * Models whose provider has no keys are skipped; if images are attached, non-vision models go last.
 */
export function buildModelChain(selected, allModels, { enabled = true, hasKeys = () => true, needsVision = false, max = 4 } = {}) {
  const list = [];
  const push = (m) => { if (m && !list.includes(m) && hasKeys(parseModel(m).provider)) list.push(m); };
  if (needsVision && !supportsVision(selected)) {
    const v = (allModels || []).find((m) => supportsVision(m) && hasKeys(parseModel(m).provider));
    if (v) push(v);
  }
  push(selected);
  if (enabled) for (const m of allModels || []) push(m);
  if (needsVision) list.sort((a, b) => Number(supportsVision(b)) - Number(supportsVision(a)));
  return list.slice(0, Math.max(1, max));
}

/** Gemini/Groq share a keyed-provider concept; this picks the key start index for a request. */
export function startKeyIndex(policy, lastGoodIndex, count) {
  if (!count) return 0;
  if (policy === 'priority') return 0;
  return ((lastGoodIndex || 0) % count + count) % count;
}
