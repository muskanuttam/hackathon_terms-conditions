import { renderTermsCard } from '../terms-analyzer/termsCard.js';

const STORAGE_KEY_API = 'scopeguard_gemini_api_key';
const STORAGE_KEY_AUTO_PROMPT = 'scopeguard_auto_prompt';

const cardRoot = document.getElementById('card-root');
const settingsPanel = document.getElementById('settings-panel');
const pastePanel = document.getElementById('paste-panel');
const apiKeyInput = document.getElementById('gemini-api-key');
const autoPromptToggle = document.getElementById('auto-prompt-toggle');
const settingsStatus = document.getElementById('settings-status');

function sendMessageAsync(message) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(message, (response) => {
      resolve(response || { ok: false, error: chrome.runtime.lastError?.message || 'No response' });
    });
  });
}

function sendTabMessageAsync(tabId, message) {
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, message, (response) => {
      resolve(response || { ok: false, error: chrome.runtime.lastError?.message || 'Unable to inspect this tab' });
    });
  });
}

async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs[0] || null;
}

function renderAnalysisResult(result, tabId) {
  renderTermsCard(cardRoot, result.analysis, {
    siteLabel: result.siteContext?.hostname || result.siteContext?.title || 'Current website',
    policyUrl: result.policyUrl,
    fromCache: Boolean(result.fromCache),
    onContinue: () => window.close(),
    onGoBack: async () => {
      if (tabId) {
        await sendTabMessageAsync(tabId, { type: 'GO_BACK_TAB' });
      }
      window.close();
    },
    onRefresh: () => analyzeActiveTab({ forceRefresh: true })
  });
}

async function analyzeActiveTab({ forceRefresh = false } = {}) {
  if (forceRefresh) {
    cardRoot.innerHTML = '<div class="sg-loading">Refreshing policy analysis…</div>';
  }

  const tab = await getActiveTab();
  if (!tab?.id) {
    renderTermsCard(cardRoot, {
      status: 'unavailable',
      conditions: [],
      what_should_you_know: [],
      missing_or_unclear: ['No active browser tab was detected.']
    });
    return;
  }

  let scanResponse = await sendTabMessageAsync(tab.id, { type: 'SCAN_PAGE_POLICY' });

  // Inject content.js dynamically if the tab was open before extension install
  if (!scanResponse.ok) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ['content.js']
      });
      scanResponse = await sendTabMessageAsync(tab.id, { type: 'SCAN_PAGE_POLICY' });
    } catch {
      // Restricted pages (chrome://, Chrome Web Store) cannot be scripted
    }
  }

  if (!scanResponse.ok) {
    renderTermsCard(cardRoot, {
      status: 'unavailable',
      site_purpose: tab.title || 'Current page',
      conditions: [],
      what_should_you_know: [],
      missing_or_unclear: ['This page blocks extension access. Paste policy text below to analyze it.']
    }, {
      onContinue: () => window.close(),
      onGoBack: () => window.close(),
      onRefresh: () => analyzeActiveTab({ forceRefresh: true })
    });
    return;
  }

  const bgResponse = await sendMessageAsync({
    type: 'ANALYZE_SCAN_PAYLOAD',
    payload: {
      ...scanResponse.data,
      tabId: tab.id,
      forceRefresh
    }
  });

  if (bgResponse.ok && bgResponse.data) {
    renderAnalysisResult(bgResponse.data, tab.id);
  } else {
    renderTermsCard(cardRoot, {
      status: 'unavailable',
      conditions: [],
      what_should_you_know: [],
      missing_or_unclear: [bgResponse.error || 'Could not analyze the page policy.']
    }, {
      onContinue: () => window.close(),
      onGoBack: () => window.close(),
      onRefresh: () => analyzeActiveTab({ forceRefresh: true })
    });
  }
}

async function loadSettings() {
  const stored = await chrome.storage.local.get([STORAGE_KEY_API, STORAGE_KEY_AUTO_PROMPT]);
  apiKeyInput.value = stored[STORAGE_KEY_API] || '';
  autoPromptToggle.checked = Boolean(stored[STORAGE_KEY_AUTO_PROMPT]);
}

document.getElementById('toggle-settings-btn').addEventListener('click', () => {
  settingsPanel.classList.toggle('hidden');
  pastePanel.classList.add('hidden');
});

document.getElementById('paste-toggle-btn').addEventListener('click', () => {
  pastePanel.classList.toggle('hidden');
  settingsPanel.classList.add('hidden');
});

document.getElementById('save-settings-btn').addEventListener('click', async () => {
  await chrome.storage.local.set({
    [STORAGE_KEY_API]: apiKeyInput.value.trim(),
    [STORAGE_KEY_AUTO_PROMPT]: autoPromptToggle.checked
  });
  await sendMessageAsync({ type: 'CLEAR_CACHE' });
  settingsStatus.textContent = 'Saved';
  setTimeout(() => {
    settingsStatus.textContent = '';
  }, 1800);
  await analyzeActiveTab();
});

document.getElementById('analyze-manual-btn').addEventListener('click', async () => {
  const text = document.getElementById('manual-policy-text').value.trim();
  const tab = await getActiveTab();
  const response = await sendMessageAsync({
    type: 'ANALYZE_RAW_TEXT',
    payload: {
      text,
      siteContext: { title: tab?.title || 'Pasted policy', url: tab?.url || '' }
    }
  });
  if (response.ok && response.data) {
    renderTermsCard(cardRoot, response.data.analysis, {
      siteLabel: tab?.title || 'Pasted policy',
      onContinue: () => window.close(),
      onGoBack: () => window.close()
    });
  }
});

loadSettings();
analyzeActiveTab();
