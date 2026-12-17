import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { createMarkdown } from '../lib/markdown.js';

const require = createRequire(import.meta.url);
const window = new JSDOM('<!doctype html><body></body>').window;
const DOMPurify = require('dompurify')(window);
const { renderMarkdown } = createMarkdown({ marked: require('marked'), DOMPurify, hljs: require('highlight.js'), katex: require('katex') });
const dom = (html) => new JSDOM(html).window.document;

const PAYLOADS = [
  '# <img src=x onerror=alert(1)> title', '`<img src=x onerror=alert(1)>`', '<script>alert(1)</script>', '[x](javascript:alert(1))',
  '![a](x" onerror="alert(1))', '<img src=x onerror=alert(1)>', '```mermaid\ngraph TD; A-->B[<img src=x onerror=alert(1)>]\n```',
  '<svg onload=alert(1)>', '<a href="javascript:alert(1)">x</a>', '$$<img src=x onerror=alert(1)>$$', '<iframe src="javascript:alert(1)"></iframe>',
  '<form action="https://evil.example"><input name=p></form>', '<a href="data:text/html;base64,PHNjcmlwdD4=">x</a>'
];

test('hostile markdown never yields live handlers, scripts, js: URLs, forms or iframes', () => {
  for (const p of PAYLOADS) {
    const d = dom(renderMarkdown(p));
    const bad = [...d.querySelectorAll('*')].some((e) => [...e.attributes].some((a) => /^on/i.test(a.name) || /^\s*(javascript|data):/i.test(a.value)));
    assert.ok(!bad && !d.querySelector('script,iframe,form,object,embed'), `unsafe output for ${JSON.stringify(p)}`);
  }
});

test('links open safely; styles are stripped except inside KaTeX', () => {
  const d = dom(renderMarkdown('[ok](https://example.com) <b style="position:fixed">x</b> $x^2$'));
  const a = d.querySelector('a[href="https://example.com"]');
  assert.equal(a.getAttribute('target'), '_blank'); assert.match(a.getAttribute('rel'), /noopener/);
  assert.equal([...d.querySelectorAll('[style]')].filter((e) => !e.closest('.katex')).length, 0);
});

test('normal markdown still renders: emphasis, code blocks with action buttons, math, tables', () => {
  const html = renderMarkdown('**b** `c`\n\n```js\nconsole.log(1)\n```\n\n$E=mc^2$ and costs $5 and $10\n\n| a | b |\n|---|---|\n| 1 | 2 |');
  const d = dom(html);
  assert.ok(d.querySelector('strong')); assert.ok(d.querySelector('table')); assert.ok(d.querySelector('.katex'));
  const btns = [...d.querySelectorAll('[data-rc-action]')].map((b) => b.dataset.rcAction);
  assert.ok(btns.includes('copy-code') && btns.includes('download-code'));
  assert.ok(d.body.textContent.includes('$5 and $10'), 'prices are not treated as math');
  assert.equal(d.querySelectorAll('[onclick]').length, 0);
});
