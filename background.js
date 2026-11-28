/**
 * background.js
 * MV3 Service Worker coordinating policy fetching (including SPA/JS-rendered fallback),
 * Gemini/local analysis, session-scoped caching across tabs via chrome.storage.session,
 * and tab-isolated permission event tracking.
 */

import { analyzePolicy } from './terms-analyzer/termsAnalyzer.js';
import { filterRelevantClauses } from './terms-analyzer/clauseFilter.js';
import { extractTextFromHtml } from './terms-analyzer/policyExtractor.js';
import { createSessionPolicyCache, getNormalizedOrigin } from './terms-analyzer/sessionCache.js';

const STORAGE_KEY_API = 'scopeguard_gemini_api_key';
const STORAGE_KEY_AUTO_PROMPT = 'scopeguard_auto_prompt';
const BOT_GATE_REGEX = /\b(verify you are human|just a moment|enable javascript and cookies|checking your browser|attention required|access denied|cf-challenge|recaptcha|hcaptcha)\b/i;

const sessionStorageArea = chrome.storage?.session || createMemoryStorageFallback();
const sessionCache = createSessionPolicyCache(sessionStorageArea);

// Tab-scoped permission event store: never shared across tabs or stored in origin policy cache.
const tabPermissionEvents = new Map();

function createMemoryStorageFallback() {
  const store = new Map();
  return {
    async get(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      const out = {};
      for (const k of list) {
        if (store.has(k)) out[k] = store.get(k);
      }
      return out;
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) {
        store.set(k, v);
      }
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) store.delete(k);
    },
    async clear() {
      store.clear();
    }
  };
}

chrome.tabs?.onRemoved?.addListener((tabId) => {
  tabPermissionEvents.delete(tabId);
});

chrome.tabs?.onUpdated?.addListener((tabId, changeInfo) => {
  if (changeInfo.url) {
    tabPermissionEvents.delete(tabId);
  }
});

async function getSettings() {
  const result = await chrome.storage.local.get([STORAGE_KEY_API, STORAGE_KEY_AUTO_PROMPT]);
  return {
    apiKey: (result[STORAGE_KEY_API] || '').trim(),
    autoPrompt: Boolean(result[STORAGE_KEY_AUTO_PROMPT])
  };
}

function hasUsableClauses(text) {
  if (!text) return false;
  return filterRelevantClauses(text).clauses.length >= 1;
}

async function fetchPolicyViaWorker(url) {
  const response = await fetch(url, {
    method: 'GET',
    credentials: 'include',
    redirect: 'follow'
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  const html = await response.text();
  return extractTextFromHtml(html);
}

function fetchPolicyViaContentScript(tabId, url) {
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(tabId, { type: 'FETCH_SAME_ORIGIN_HTML', url }, (resp) => {
      if (chrome.runtime.lastError || !resp?.ok) {
        reject(new Error(chrome.runtime.lastError?.message || resp?.error || 'Same-origin fetch failed'));
        return;
      }
      resolve(extractTextFromHtml(resp.html || ''));
    });
  });
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Loads a JS-rendered policy page in a quiet background tab when static fetch returns
 * no usable legal text, then closes the temporary tab immediately.
 * Never bypasses CAPTCHAs or bot challenges.
 */
async function fetchRenderedPolicyInBackgroundTab(url) {
  let tempTab = null;
  try {
    tempTab = await chrome.tabs.create({ url, active: false });
    const tabId = tempTab.id;

    await new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        chrome.tabs.onUpdated.removeListener(onUpdated);
        resolve();
      };
      const onUpdated = (updatedId, info) => {
        if (updatedId === tabId && info.status === 'complete') {
          done();
        }
      };
      chrome.tabs.onUpdated.addListener(onUpdated);
      setTimeout(done, 5500);
    });

    await delay(900);

    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => (document.body ? document.body.innerText : '')
    });

    const text = (results?.[0]?.result || '').trim();
    if (BOT_GATE_REGEX.test(text) && !hasUsableClauses(text)) {
      return { text: '', blockedByBotGate: true };
    }
    return { text, blockedByBotGate: false };
  } finally {
    if (tempTab?.id) {
      try {
        await chrome.tabs.remove(tempTab.id);
      } catch {
        // Tab already closed
      }
    }
  }
}

function buildFallbackCandidates(siteContext, policyLinks) {
  if (Array.isArray(policyLinks) && policyLinks.length > 0) {
    return policyLinks;
  }
  const origin = getNormalizedOrigin(siteContext);
  if (!origin) {
    return [];
  }
  return [
    { url: `${origin}/privacy`, label: 'Privacy Policy', type: 'privacy' },
    { url: `${origin}/privacy-policy`, label: 'Privacy Policy', type: 'privacy' },
    { url: `${origin}/policies/privacy-policy`, label: 'Privacy Policy', type: 'privacy' },
    { url: `${origin}/terms`, label: 'Terms of Service', type: 'terms' }
  ];
}

async function resolvePolicyText(scanPayload, candidates) {
  const { siteContext = {}, inlineText = '', tabId = null } = scanPayload || {};
  let resolvedPolicyUrl = candidates[0]?.url || siteContext.url || '';

  if (inlineText && hasUsableClauses(inlineText)) {
    return {
      policyText: inlineText,
      resolvedPolicyUrl: siteContext.url || resolvedPolicyUrl,
      blockedByBotGate: false
    };
  }

  let blockedByBotGate = false;
  const origin = getNormalizedOrigin(siteContext);

  for (const link of candidates.slice(0, 3)) {
    try {
      const workerText = await fetchPolicyViaWorker(link.url);
      if (hasUsableClauses(workerText)) {
        return { policyText: workerText, resolvedPolicyUrl: link.url, blockedByBotGate: false };
      }
    } catch {
      // Continue to same-origin or rendered tab fallback
    }

    if (tabId && origin && link.url.toLowerCase().startsWith(origin)) {
      try {
        const sameOriginText = await fetchPolicyViaContentScript(tabId, link.url);
        if (hasUsableClauses(sameOriginText)) {
          return { policyText: sameOriginText, resolvedPolicyUrl: link.url, blockedByBotGate: false };
        }
      } catch {
        // Continue to rendered tab fallback
      }
    }

    try {
      const rendered = await fetchRenderedPolicyInBackgroundTab(link.url);
      if (rendered.blockedByBotGate) {
        blockedByBotGate = true;
        resolvedPolicyUrl = link.url;
        continue;
      }
      if (hasUsableClauses(rendered.text)) {
        return { policyText: rendered.text, resolvedPolicyUrl: link.url, blockedByBotGate: false };
      }
    } catch {
      // Try next candidate
    }
  }

  return {
    policyText: '',
    resolvedPolicyUrl,
    blockedByBotGate
  };
}

async function runAnalysisFromScan(scanPayload) {
  const { siteContext = {}, policyLinks = [], inlineText = '', forceRefresh = false } = scanPayload || {};
  const origin = getNormalizedOrigin(siteContext);
  const candidates = buildFallbackCandidates(siteContext, policyLinks);
  const candidateUrls = [
    ...candidates.map((c) => c.url),
    ...(inlineText && siteContext.url ? [siteContext.url] : [])
  ].filter(Boolean);

  return sessionCache.getOrRun({
    origin,
    candidatePolicyUrls: candidateUrls,
    forceRefresh: Boolean(forceRefresh),
    runFn: async () => {
      const { policyText, resolvedPolicyUrl, blockedByBotGate } = await resolvePolicyText(scanPayload, candidates);
      const { apiKey } = await getSettings();

      const analysis = await analyzePolicy({
        text: policyText,
        siteContext,
        apiConfig: apiKey ? { apiKey } : {}
      });

      if (analysis.status === 'unavailable' && blockedByBotGate) {
        analysis.missing_or_unclear = [
          'This site uses anti-bot protection on its policy page. Click "View full policy" below to open it directly, then open ScopeGuard on that tab.'
        ];
      } else if (analysis.status === 'unavailable' && candidates.length > 0 && !policyText) {
        analysis.missing_or_unclear = [
          'ScopeGuard found a policy link but could not read its text automatically. Click "View full policy" below or paste the policy text.'
        ];
      }

      return {
        analysis,
        policyUrl: resolvedPolicyUrl,
        siteContext: {
          ...siteContext,
          origin
        },
        discoveredLinks: candidates
      };
    }
  });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.type) return false;

  if (message.type === 'ANALYZE_SCAN_PAYLOAD') {
    runAnalysisFromScan(message.payload)
      .then((result) => sendResponse({ ok: true, data: result }))
      .catch((error) => sendResponse({ ok: false, error: error?.message || 'Analysis failed' }));
    return true;
  }

  if (message.type === 'ANALYZE_RAW_TEXT') {
    getSettings()
      .then(({ apiKey }) =>
        analyzePolicy({
          text: message.payload?.text || '',
          siteContext: message.payload?.siteContext || {},
          apiConfig: apiKey ? { apiKey } : {}
        })
      )
      .then((analysis) => sendResponse({ ok: true, data: { analysis, fromCache: false } }))
      .catch((error) => sendResponse({ ok: false, error: error?.message || 'Analysis failed' }));
    return true;
  }

  if (message.type === 'RECORD_TAB_PERMISSION_EVENT') {
    const tabId = sender?.tab?.id ?? message.payload?.tabId;
    if (typeof tabId === 'number') {
      const existing = tabPermissionEvents.get(tabId) || [];
      existing.push({
        permission: message.payload?.permission || 'unknown',
        timestamp: Date.now(),
        url: sender?.tab?.url || message.payload?.url || ''
      });
      tabPermissionEvents.set(tabId, existing.slice(-25));
    }
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'GET_TAB_PERMISSION_EVENTS') {
    const tabId = message.payload?.tabId;
    sendResponse({
      ok: true,
      events: typeof tabId === 'number' ? (tabPermissionEvents.get(tabId) || []) : []
    });
    return false;
  }

  if (message.type === 'CLEAR_CACHE') {
    Promise.resolve(sessionStorageArea.clear?.())
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  return false;
});
