// Markdown -> sanitized HTML. All model output, user text and fetched web content goes through renderMarkdown().
// Buttons inside code blocks use data-rc-* attributes (handled by one delegated click listener) instead of inline
// onclick handlers, so DOMPurify can safely strip every inline event handler.

export function escapeHtml(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export function createMarkdown({ marked, DOMPurify, hljs, katex }) {
  const renderer = new marked.Renderer();

  // Raw HTML in markdown is shown as text, never parsed.
  renderer.html = (token) => escapeHtml(typeof token === 'string' ? token : (token.text || token.raw || ''));

  renderer.heading = function (token) {
    const depth = typeof token === 'object' ? token.depth : 1;
    const inner = typeof token === 'object' && token.tokens && this.parser ? this.parser.parseInline(token.tokens) : escapeHtml(typeof token === 'object' ? token.text : token);
    const id = 'heading-' + Math.random().toString(36).slice(2, 7);
    return `<h${depth} id="${id}" class="font-bold my-2 text-blue-400/90">${inner}</h${depth}>`;
  };

  renderer.codespan = (token) => `<code class="bg-gray-800 px-1 rounded break-all whitespace-pre-wrap">${escapeHtml(typeof token === 'string' ? token : token.text)}</code>`;

  renderer.code = (token, lang) => {
    const code = typeof token === 'object' ? (token.text || '') : String(token || '');
    const language = String((typeof token === 'object' ? token.lang : lang) || 'plaintext').split(/\s+/)[0].replace(/[^\w+#.-]/g, '') || 'plaintext';

    if (language === 'mermaid') {
      return `<div class="mermaid flex justify-center bg-gray-900/30 p-4 rounded-lg my-4 overflow-x-auto border border-gray-800 shadow-inner">${escapeHtml(code)}</div>`;
    }

    let highlighted;
    try {
      highlighted = hljs && hljs.getLanguage(language) ? hljs.highlight(code, { language }).value : (hljs ? hljs.highlightAuto(code).value : escapeHtml(code));
    } catch (_) { highlighted = escapeHtml(code); }

    const id = 'code-' + Math.random().toString(36).slice(2, 11);
    const lineCount = code.split('\n').length;
    const isLong = lineCount > 15 || code.length > 800;
    const containerId = 'container-' + id;
    return `<div id="${containerId}" class="code-block-container flex flex-col max-w-full overflow-hidden my-4 border border-gray-800 rounded-lg group ${isLong ? 'collapsed' : ''}">
<div class="flex items-center justify-between px-3 py-1.5 bg-gray-800/50 border-b border-gray-800"><span class="text-[9px] font-bold text-gray-500 uppercase tracking-widest">${escapeHtml(language)}</span>
<div class="flex gap-2"><button type="button" data-rc-action="download-code" data-rc-id="${id}" data-rc-lang="${escapeHtml(language)}" class="text-[9px] font-bold text-gray-500 hover:text-blue-400 transition-colors uppercase" title="DOWNLOAD_FILE">DL</button>
<button type="button" data-rc-action="copy-code" data-rc-id="${id}" class="text-[9px] font-bold text-gray-500 hover:text-blue-400 transition-colors uppercase" title="COPY_TO_CLIPBOARD">COPY</button></div></div>
<div class="relative flex-1"><pre class="max-w-full overflow-x-auto hljs !bg-transparent !m-0 !rounded-none"><code class="language-${escapeHtml(language)}" id="${id}">${highlighted}</code></pre>${isLong ? `
<div class="code-expand-btn !bg-gradient-to-t !from-gray-900 !to-transparent" data-rc-action="toggle-code" data-rc-id="${containerId}">SHOW_MORE (${lineCount}_LINES)</div>
<button type="button" class="code-collapse-btn !bg-gray-800/80" data-rc-action="toggle-code" data-rc-id="${containerId}">COLLAPSE</button>` : ''}</div></div>`;
  };

  const extensions = [
    {
      name: 'blockMath', level: 'block',
      start(src) { return src.indexOf('$$'); },
      tokenizer(src) { const m = src.match(/^\$\$([\s\S]+?)\$\$/); if (m) return { type: 'blockMath', raw: m[0], text: m[1].trim() }; },
      renderer(t) {
        try { return `<div class="katex-block my-4 overflow-x-auto w-full text-center">${katex.renderToString(t.text, { displayMode: true, throwOnError: false })}</div>`; }
        catch (_) { return `<p>${escapeHtml(t.raw)}</p>`; }
      }
    },
    {
      name: 'inlineMath', level: 'inline',
      start(src) { return src.indexOf('$'); },
      // "$5 and $10" is not maths: the opening $ must not be followed by a space, the closing one not preceded by a space or followed by a digit.
      tokenizer(src) { const m = src.match(/^\$(?!\s)((?:[^$\n\\]|\\.)*?[^\s\\$])\$(?!\d)/); if (m) return { type: 'inlineMath', raw: m[0], text: m[1].trim() }; },
      renderer(t) { try { return katex.renderToString(t.text, { displayMode: false, throwOnError: false }); } catch (_) { return escapeHtml(t.raw); } }
    }
  ];

  const md = new marked.Marked({ renderer, breaks: true, gfm: true, extensions });

  if (DOMPurify && DOMPurify.addHook) {
    DOMPurify.addHook('afterSanitizeAttributes', (node) => {
      // KaTeX positions glyphs with inline styles; keep those, drop style everywhere else.
      if (node.hasAttribute && node.hasAttribute('style') && !(node.closest && node.closest('.katex'))) node.removeAttribute('style');
      if (node.tagName === 'A' && node.hasAttribute('href')) {
        node.setAttribute('target', '_blank');
        node.setAttribute('rel', 'noopener noreferrer nofollow');
      }
    });
  }

  const SANITIZE = {
    USE_PROFILES: { html: true, svg: true, svgFilters: false, mathMl: true },
    FORBID_TAGS: ['style', 'form', 'input', 'textarea', 'select', 'iframe', 'object', 'embed', 'meta', 'link', 'base'],
    FORBID_ATTR: ['srcset', 'formaction'],
    ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|tel:|#|data:image\/(?:png|jpe?g|gif|webp);base64,)/i
  };

  function sanitize(html) {
    return DOMPurify ? DOMPurify.sanitize(html, SANITIZE) : escapeHtml(html);
  }

  function renderMarkdown(text) {
    let html;
    try { html = md.parse(String(text ?? '')); } catch (_) { html = `<pre>${escapeHtml(text)}</pre>`; }
    return sanitize(html);
  }

  return { renderMarkdown, escapeHtml, sanitize };
}
