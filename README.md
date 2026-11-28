# ScopeGuard — Terms & Conditions Analyzer

A modular, user-friendly **Terms & Conditions & Privacy Policy Analyzer** built for the **ScopeGuard** cybersecurity Chrome extension (Manifest V3).

Instead of summarizing 20 pages of legal jargon, ScopeGuard tells users in **10–20 seconds** what access or data a website is asking for, what it will do with it, and anything noteworthy before they agree.

---

## Core Design

### 3-Section Minimal Interface
1. **What you're agreeing to** — 3–6 bullets, each 5–15 words in plain everyday English (e.g., `Location: Your precise location may be shared with advertisers.`).
2. **What should you know?** — Only highlights points that genuinely deserve attention (e.g., purpose mismatches or unclear retention), without repeating bullets above.
3. **Your choice** — **Continue** or **Go back** so the user stays in control.

### Hybrid Analysis Architecture
- **Clause Filter (`terms-analyzer/clauseFilter.js`)** — Strips boilerplate and isolates high-signal clauses (location, third-party sharing, tracking, retention, permissions, personal info).
- **Local Analyzer (`terms-analyzer/localAnalyzer.js`)** — Works 100% offline with zero API keys by analyzing actual clause text and site purpose context.
- **Optional Gemini AI Analyzer (`terms-analyzer/termsAnalyzer.js` + `promptSchema.js`)** — When a user provides a Gemini API key in Settings, uses structured JSON output with strict **grounding verification**, **anti-fluff filtering**, **5–15 word enforcement**, and **non-repetition deduplication**. Automatically falls back to the local analyzer if offline or on API errors.

---

## Project Structure

```text
hackathon_terms-conditions/
├── terms-analyzer/            # Independent, portable module (drop-in for existing ScopeGuard)
│   ├── clauseFilter.js        # Legal clause extraction & completeness checks
│   ├── policyExtractor.js     # DOM policy link discovery & safe HTML-to-text cleanup
│   ├── localAnalyzer.js       # Offline deterministic clause meaning analyzer
│   ├── promptSchema.js        # LLM prompt, word-limit, grounding & deduplication rules
│   ├── termsAnalyzer.js       # Hybrid AI + local orchestrator
│   ├── termsCard.js           # Minimal 3-section UI renderer
│   ├── termsCard.css          # Scoped card styling
│   └── integration.js         # Clean adapter facade for ScopeGuard integration
├── manifest.json              # Chrome Extension Manifest V3 wrapper
├── background.js              # Service worker (policy fetch, caching, Gemini/local analysis)
├── content.js                 # Page policy scanner + optional Shadow DOM modal
├── popup/                     # Minimal extension popup + settings
├── demo/                      # Local multi-scenario hackathon demo page
└── tests/                     # Node.js automated test suite
```

---

## Integrating Into an Existing ScopeGuard Extension

The `terms-analyzer/` folder has zero external dependencies and does not require modifying existing extension files:

```js
import { createTermsAnalyzerModule } from './terms-analyzer/integration.js';

const termsModule = createTermsAnalyzerModule({
  getApiKey: async () => savedGeminiKey,
  fetchUrlText: async (url) => (await fetch(url)).text()
});

const { analysis, policyUrl } = await termsModule.analyzeDocument(document, location.href);
termsModule.renderCard(containerElement, analysis, {
  policyUrl,
  onContinue: () => { /* proceed */ },
  onGoBack: () => { /* cancel */ }
});
```

---

## Load in Chrome & Run Tests

### Run Automated Tests (Node 20+)
```bash
node --test tests/terms-analyzer.test.mjs
```

### Load Extension in Chrome
1. Open `chrome://extensions` in Chrome.
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select this repository folder.
4. Open `demo/index.html` (via a local static server, e.g., `npx serve .`) or visit any website and click the **ScopeGuard** extension icon.
