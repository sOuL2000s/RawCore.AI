# RawCore.AI [BETA]
**Live Demo:** [https://rawcoreai.netlify.app](https://rawcoreai.netlify.app)

RawCore.AI is a "raw" AI chat app for Gemini and Groq: no hidden system prompt, multi-key / multi-model failover, web search with citations, a deep-research mode, vision and document understanding, and an admin panel. It is a static site (`index.html` + ES modules in `lib/`) plus one optional Netlify Function for search.

## Features

- **Unfiltered interaction**: no default system prompt.
- **Failover**: keys rotate on rate limits and server errors, and, if enabled in the admin panel (`MODEL_FALLBACK`), the app also moves to the next configured model when a model is overloaded, retired or empty-handed. Errors are shown in the chat but never saved into history.
- **Web search** (toggle in the tools menu), with `[1]` style citations and a source list:
  - *Native*: Gemini Google-Search grounding and Groq `compound` models search by themselves.
  - *Proxy*: a Netlify Function (`/.netlify/functions/search`) searches and reads pages for any model. Free by default (see below).
  - *Auto* (default): native when the selected model supports it, otherwise the proxy. A native-search failure retries through the proxy.
- **Deep research**: plans sub-questions, runs parallel searches, reads the best pages, does one follow-up round for gaps, and writes a cited report.
- **Vision**: images go to Gemini and to Groq vision models (Llama 4 family). A non-vision model is swapped for a vision one automatically.
- **File parsing (in the browser)**: PDF (text layer), DOCX, XLSX/CSV, PPTX (slides + notes), HTML, text and code. Audio files are transcribed. Scanned PDFs are detected and you are told to attach them as images.
- **Retrieval for the knowledge modes**: Bhagavad Gita and Numerology modes now retrieve only the relevant verses/passages (BM25) instead of pasting ~100k tokens into every request. Numerology numbers (psychic, destiny, name number, ...) are computed in code, not guessed by the model.
- **Safer rendering**: markdown is sanitized with DOMPurify, user/data strings are escaped everywhere, Mermaid runs in strict mode.
- **Persistence**: image and file attachments, sources and partial (aborted) replies are saved with the chat; deleting a chat also deletes its messages.
- **Admin panel**: keys, models, rotation policy, model fallback, users, donated keys, broadcast.

## Setup

### 1. Firebase
1. Create a project in the [Firebase Console](https://console.firebase.google.com/).
2. Enable **Email/Password** (and Google, if you want it) authentication.
3. Create a **Cloud Firestore** database.
4. Put your web config into the `firebaseConfig` object in `index.html`.

### 2. Firestore rules
Publish the contents of **`firestore.rules`** (Firebase Console → Firestore → Rules). The important fixes over the old rules:

- A new account can only create its profile with `isAdmin == false`. Previously anyone could sign up and write `isAdmin: true` to their own profile and become admin.
- Users can still never change their own `isAdmin` flag.
- Chats and messages are owner-only; settings are writable by admins only.

> If this Firebase project is shared with another app, merge these `match` blocks into your existing rules instead of replacing them.

**Known trade-off (unchanged by design):** API keys live in Firestore `settings/main` and the browser calls Gemini/Groq directly, so **every signed-in user can read those keys** (and anyone can sign up). Treat the keys as shared and low-limit/rotatable. Moving the calls behind a server proxy would fix this, if you ever want it.

### 3. First admin
Sign up in the app, open your user document in the Firestore console (`users/<your uid>`) and set `isAdmin: true` (boolean). Reload; the ADMIN button appears.

### 4. Models and keys (Admin panel)
Comma-separated `provider:model` lists. Current examples:

- **Text models**: `gemini:gemini-2.5-flash, gemini:gemini-2.5-pro, groq:llama-3.3-70b-versatile, groq:meta-llama/llama-4-scout-17b-16e-instruct, groq:groq/compound-mini`
- **STT models**: `groq:whisper-large-v3-turbo, gemini:gemini-2.5-flash`

Model names change often; check the providers' model lists if one starts returning 404.

### 5. Deploy (GitHub → Netlify)
Push to GitHub with Netlify auto-deploy. `netlify.toml` already points Netlify at `netlify/functions`, so the search function deploys with the site. Nothing else is required: search works with no API key.

### 6. Search function configuration (optional, Netlify → Site settings → Environment variables)

| Variable | Purpose |
|---|---|
| `SEARXNG_URL` | Base URL(s) of a SearXNG instance with JSON output enabled (comma-separated). Best free option; tried first. |
| `TAVILY_API_KEY`, `BRAVE_API_KEY`, `SERPER_API_KEY` | Optional keyed providers, tried after SearXNG. |
| `SEARCH_PROVIDERS` | Force the order, e.g. `searxng,duckduckgo,wikipedia`. |
| `SEARCH_REQUIRE_AUTH` | `true` (default): callers must send a valid Firebase ID token. |
| `FIREBASE_API_KEY` | Web API key used to verify tokens (defaults to the one in `index.html`). |

Provider order with nothing configured: DuckDuckGo HTML → Wikipedia. **Caveat:** DuckDuckGo may block requests coming from cloud (AWS/Netlify) IP addresses. If proxy search returns nothing, self-host SearXNG and set `SEARXNG_URL`, or rely on native Gemini search (which needs no function at all). The function refuses to fetch private/internal addresses (SSRF guard).

## Running locally
The app uses ES modules, so open it over HTTP (`npx serve .` or `python3 -m http.server`), not `file://`. To test the function too, use `netlify dev`.

## Tests
```
npm install
npm test
```
Node 20+. The suite (69 tests) covers the chat pipeline with mocked providers (streaming, key rotation, model fallback, grounding, vision, STT), the search function, retrieval, numerology, markdown sanitizing (XSS payloads), deep research, file parsing and the service worker. It does **not** call Firebase or real search/AI providers.

## Files
- `index.html`: the app.
- `lib/`: ES modules (markdown, retrieval, numerology, failover, search, research, files, payload redaction).
- `netlify/functions/search.js`: search/read proxy.
- `firestore.rules`, `netlify.toml`, `sw.js` (network-first app shell, bump `VERSION` per release).
- `bhagawad_geeta_knowledge.txt`, `knowledge_numerology.txt`: knowledge bases.
- `tests/`: automated tests. `The Plan.md`: original design notes. `combined_project_files.txt`: stale generated dump, safe to delete.

## License
MIT
