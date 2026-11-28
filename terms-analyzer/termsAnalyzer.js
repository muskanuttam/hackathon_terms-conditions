/**
 * termsAnalyzer.js
 * Orchestrates clause filtering, optional Gemini LLM analysis, deterministic local fallback,
 * and strict validation so every result is concise, accurate, and grounded in actual policy text.
 */

import { filterRelevantClauses } from './clauseFilter.js';
import { buildAnalysisPrompt, normalizeAnalysisResult } from './promptSchema.js';
import { analyzeClausesLocally } from './localAnalyzer.js';

const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';

/**
 * Calls the Gemini API with structured JSON output enabled.
 * @param {string} condensedText
 * @param {object} siteContext
 * @param {{ apiKey: string, model?: string, endpoint?: string }} apiConfig
 * @param {typeof fetch} fetchImpl
 */
async function callGeminiAnalyzer(condensedText, siteContext, apiConfig, fetchImpl) {
  const model = apiConfig.model || DEFAULT_GEMINI_MODEL;
  const endpoint =
    apiConfig.endpoint ||
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiConfig.apiKey)}`;

  const { systemInstruction, userPrompt } = buildAnalysisPrompt(condensedText, siteContext);

  const response = await fetchImpl(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemInstruction }] },
      contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
      generationConfig: {
        temperature: 0.1,
        responseMimeType: 'application/json'
      }
    })
  });

  if (!response.ok) {
    throw new Error(`Gemini API returned HTTP ${response.status}`);
  }

  const payload = await response.json();
  const rawText = payload?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  if (!rawText) {
    throw new Error('Empty response from Gemini API');
  }

  const cleanedJson = rawText
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();

  return JSON.parse(cleanedJson);
}

/**
 * Main entry point to analyze Terms & Conditions or Privacy Policy text.
 *
 * @param {{
 *   text: string,
 *   siteContext?: { url?: string, hostname?: string, title?: string, description?: string, heading?: string },
 *   apiConfig?: { apiKey?: string, model?: string, endpoint?: string },
 *   fetchImpl?: typeof fetch
 * }} params
 * @returns {Promise<{
 *   status: 'ok' | 'partial' | 'unavailable',
 *   mode: 'ai' | 'local' | 'unavailable',
 *   site_purpose: string,
 *   conditions: Array<object>,
 *   what_should_you_know: string[],
 *   missing_or_unclear: string[],
 *   meta: { totalWordCount: number, analyzedClauses: number, fallbackReason?: string }
 * }>}
 */
export async function analyzePolicy({
  text,
  siteContext = {},
  apiConfig = {},
  fetchImpl = globalThis.fetch
}) {
  const { completeness, clauses, condensedText } = filterRelevantClauses(text);

  if (completeness.status === 'unavailable' || clauses.length === 0) {
    const emptyResult = analyzeClausesLocally([], siteContext, completeness);
    return {
      ...emptyResult,
      mode: 'unavailable',
      meta: {
        totalWordCount: completeness.wordCount,
        analyzedClauses: 0
      }
    };
  }

  let rawResult = null;
  let mode = 'local';
  let fallbackReason = '';

  if (apiConfig?.apiKey && typeof fetchImpl === 'function') {
    try {
      rawResult = await callGeminiAnalyzer(condensedText, siteContext, apiConfig, fetchImpl);
      mode = 'ai';
    } catch (err) {
      fallbackReason = err?.message || 'AI analysis failed; used local analyzer.';
      rawResult = analyzeClausesLocally(clauses, siteContext, completeness);
      mode = 'local';
    }
  } else {
    rawResult = analyzeClausesLocally(clauses, siteContext, completeness);
    mode = 'local';
  }

  const normalized = normalizeAnalysisResult(rawResult, condensedText, completeness);

  // If AI output was filtered down to nothing because of grounding/fluff rules, fall back safely
  if (mode === 'ai' && normalized.conditions.length === 0) {
    const localRaw = analyzeClausesLocally(clauses, siteContext, completeness);
    const localNormalized = normalizeAnalysisResult(localRaw, condensedText, completeness);
    return {
      ...localNormalized,
      mode: 'local',
      meta: {
        totalWordCount: completeness.wordCount,
        analyzedClauses: clauses.length,
        fallbackReason: 'AI output lacked grounded clauses; used local analyzer.'
      }
    };
  }

  return {
    ...normalized,
    mode,
    meta: {
      totalWordCount: completeness.wordCount,
      analyzedClauses: clauses.length,
      ...(fallbackReason ? { fallbackReason } : {})
    }
  };
}
