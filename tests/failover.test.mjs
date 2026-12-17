import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseModel, classifyError, worthTryingNextKey, worthRetrySameKey, supportsVision, supportsNativeSearch, buildModelChain, startKeyIndex } from '../lib/failover.js';
import { redactPayload } from '../lib/payload.js';

test('model strings', () => {
  assert.deepEqual(parseModel('groq:llama-3.3-70b-versatile'), { provider: 'groq', name: 'llama-3.3-70b-versatile' });
  assert.deepEqual(parseModel('groq:groq/compound'), { provider: 'groq', name: 'groq/compound' });
  assert.deepEqual(parseModel('gemini-2.5-flash'), { provider: 'gemini', name: 'gemini-2.5-flash' });
});
test('error classification', () => {
  const k = (m) => classifyError(new Error(m)).kind;
  assert.equal(k('HTTP_429: quota'), 'rate_limit'); assert.equal(k('HTTP_401: x'), 'auth');
  assert.equal(k('HTTP_400: API key not valid. Please pass a valid API key.'), 'auth');
  assert.equal(k('HTTP_404: model not found'), 'model_unavailable'); assert.equal(k('HTTP_413: x'), 'too_large');
  assert.equal(k('HTTP_503: overloaded'), 'server'); assert.equal(k('HTTP_400: bad tools'), 'bad_request');
  assert.equal(k('Failed to fetch'), 'network'); assert.equal(classifyError({ name: 'AbortError' }).kind, 'abort');
  assert.ok(worthRetrySameKey('server') && !worthRetrySameKey('rate_limit'));
  assert.ok(worthTryingNextKey('rate_limit') && !worthTryingNextKey('bad_request') && !worthTryingNextKey('model_unavailable'));
});
test('capabilities', () => {
  assert.ok(supportsVision('gemini:gemini-2.5-flash') && supportsVision('groq:meta-llama/llama-4-scout-17b-16e-instruct') && !supportsVision('groq:llama-3.3-70b-versatile'));
  assert.ok(supportsNativeSearch('gemini:gemini-2.5-flash') && supportsNativeSearch('groq:groq/compound-mini') && !supportsNativeSearch('groq:llama-3.3-70b-versatile') && !supportsNativeSearch('gemini:gemini-embedding-001'));
});
test('model chain: selected first, then list order, capped, vision-aware, honours keys and the off switch', () => {
  const all = ['gemini:a', 'groq:b', 'groq:c', 'gemini:d', 'gemini:e'];
  assert.deepEqual(buildModelChain('groq:c', all, { max: 3 }), ['groq:c', 'gemini:a', 'groq:b']);
  assert.deepEqual(buildModelChain('groq:c', all, { enabled: false }), ['groq:c']);
  assert.deepEqual(buildModelChain('gemini:a', all, { hasKeys: (p) => p === 'gemini' }), ['gemini:a', 'gemini:d', 'gemini:e']);
  assert.equal(buildModelChain('groq:b', all, { needsVision: true })[0], 'gemini:a');
});
test('key start index', () => {
  assert.equal(startKeyIndex('priority', 3, 5), 0); assert.equal(startKeyIndex('round-robin', 3, 5), 3); assert.equal(startKeyIndex('round-robin', 7, 5), 2); assert.equal(startKeyIndex('x', 0, 0), 0);
});
test('redactPayload keeps stored payloads small and drops base64', () => {
  const body = { contents: [{ parts: [{ text: 'x'.repeat(400000) }, { inline_data: { mime_type: 'image/png', data: 'A'.repeat(900000) } }] }] };
  const s = redactPayload(body);
  assert.ok(s.length < 130000); assert.ok(!s.includes('AAAAAAAAAA')); assert.match(s, /omitted/);
});
