import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { normalizeCountryName } from '../src/shared/countryUtils.ts';
import {
  CANONICAL_RESEARCH_CATEGORIES,
  formatCategoriesString,
  parseCategories,
} from '../src/shared/researchCategories.ts';
import {
  extractRootDomain,
  rankAndFilterEmails,
} from '../src/shared/urlUtils.ts';
import {
  applyStage1Or2AcceptanceSafeguard,
  classifyEmailReplyDeterministically as classifyEmailReplyFallback,
  detectUncertainOrQuestionReply,
  evaluateCounterofferForAutoAccept,
  type NegotiationReplyDecision,
} from '../src/shared/replyClassifier.ts';
import {
  formatThreadReplySubject,
  resolveWebsiteGreetingName,
} from '../src/shared/negotiationUtils.ts';

import type {
  FitScore,
  GeminiModelId,
} from '../src/shared/types.ts';

export const SUPPORTED_GEMINI_MODELS = [
  'gemini-4-hydrogen',
  'gemini-3.1-flash-lite',
] as const satisfies readonly GeminiModelId[];

export const DEFAULT_GEMINI_MODEL: GeminiModelId = 'gemini-4-hydrogen';

export function normalizeGeminiModel(model?: unknown): GeminiModelId {
  if (model === 'gemini-3.1-flash-lite') return 'gemini-3.1-flash-lite';
  return 'gemini-4-hydrogen';
}

export class GeminiRateLimitError extends Error {
  status = 429;
  code: string;
  constructor(message: string, code: string = 'RESOURCE_EXHAUSTED') {
    super(message);
    this.name = 'GeminiRateLimitError';
    this.code = code;
  }
}

export class GeminiServiceBusyError extends Error {
  status = 503;
  code = 'UNAVAILABLE';
  constructor(message: string) {
    super(message);
    this.name = 'GeminiServiceBusyError';
  }
}

export class GeminiApiKeyError extends Error {
  status: number;
  code: string;
  constructor(message: string, status: number = 400, code: string = 'API_KEY_INVALID') {
    super(message);
    this.name = 'GeminiApiKeyError';
    this.status = status;
    this.code = code;
  }
}

export class GeminiModelNotFoundError extends Error {
  status = 404;
  code = 'NOT_FOUND';
  constructor(message: string) {
    super(message);
    this.name = 'GeminiModelNotFoundError';
  }
}

const attemptQuotaCooldownUntil = new Map<string, number>();

export function getConfiguredGeminiApiKey(): string | null {
  const raw = process.env.GEMINI_API_KEY;
  if (!raw) return null;
  const cleaned = raw.trim().replace(/^['"]+|['"]+$/g, '').trim();
  if (!cleaned || cleaned === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return cleaned;
}

function isPermissionDeniedError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  const lower = msg.toLowerCase();
  const status = (err as { status?: number; code?: number })?.status ??
    (err as { status?: number; code?: number })?.code;
  return (
    status === 403 ||
    lower.includes('permission_denied') ||
    lower.includes('permission denied') ||
    lower.includes('caller does not have permission')
  );
}

function isInvalidApiKeyError(err: unknown): boolean {
  if (isPermissionDeniedError(err)) return true;
  const msg = err instanceof Error ? err.message : String(err ?? '');
  const lower = msg.toLowerCase();
  return (
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('api key expired') ||
    lower.includes('unauthenticated') ||
    lower.includes('invalid api key')
  );
}

function isModelNotFoundError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  const lower = msg.toLowerCase();
  const status = (err as { status?: number; code?: number })?.status ??
    (err as { status?: number; code?: number })?.code;
  return (
    status === 404 ||
    lower.includes('not_found') ||
    (lower.includes('model') && lower.includes('not found'))
  );
}

function isQuotaOrRateLimitError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  const lower = msg.toLowerCase();
  const status = (err as { status?: number; code?: number })?.status ??
    (err as { status?: number; code?: number })?.code;
  return (
    status === 429 ||
    lower.includes('429') ||
    lower.includes('resource_exhausted') ||
    lower.includes('exceeded your current quota') ||
    lower.includes('rate limit') ||
    lower.includes('too many requests')
  );
}

function isTransientServerError(err: unknown): boolean {
  if (err instanceof Error && err.name === 'AbortError') {
    return true;
  }
  const msg = err instanceof Error ? err.message : String(err ?? '');
  const lower = msg.toLowerCase();
  const status = (err as { status?: number; code?: number })?.status ??
    (err as { status?: number; code?: number })?.code;
  return (
    status === 503 ||
    status === 502 ||
    status === 500 ||
    lower.includes('503') ||
    lower.includes('unavailable') ||
    lower.includes('high demand') ||
    lower.includes('overloaded') ||
    lower.includes('try again later') ||
    lower.includes('aborted') ||
    lower.includes('timed out') ||
    lower.includes("unexpected token '<'") ||
    lower.includes('<!doctype') ||
    lower.includes('<html')
  );
}

function safeParseGeminiJson<T>(rawText: string, contextLabel: string): T {
  let cleaned = (rawText || '').trim();
  if (!cleaned) {
    throw new Error(`Gemini returned an empty response for ${contextLabel}.`);
  }
  const lower = cleaned.toLowerCase();
  if (lower.startsWith('<!doctype') || lower.startsWith('<html')) {
    throw new GeminiServiceBusyError(
      'Gemini upstream gateway returned an HTML page instead of JSON. Please retry in a few seconds.'
    );
  }
  const fenceMatch = cleaned.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenceMatch?.[1]) {
    cleaned = fenceMatch[1].trim();
  }
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      try {
        return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1)) as T;
      } catch {
        // Fall through to descriptive error
      }
    }
    throw new Error(`Gemini returned invalid JSON for ${contextLabel}. Please retry.`);
  }
}

function extractRetryDelayMs(err: unknown): number | null {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  const match = msg.match(/retry(?:\s+in|\s*Delay["']?\s*:\s*["']?)\s*(\d+(?:\.\d+)?)\s*s/i);
  if (match?.[1]) {
    const sec = Number(match[1]);
    if (Number.isFinite(sec) && sec > 0) {
      return Math.ceil(sec * 1000);
    }
  }
  return null;
}

function formatFriendlyGeminiError(
  err: unknown,
  context?: { fetchError?: string; noFetchedPages?: boolean }
): string {
  if (isPermissionDeniedError(err)) {
    return 'Gemini API permission denied (403). Please verify that GEMINI_API_KEY in Settings > Secrets has Generative Language API access enabled.';
  }
  if (isInvalidApiKeyError(err)) {
    return 'Gemini API key is not valid. Please check or select a valid GEMINI_API_KEY in Settings > Secrets and retry.';
  }
  if (isModelNotFoundError(err)) {
    return 'Selected Gemini model is unavailable or unsupported (404). Switch to gemini-4-hydrogen in Settings and retry.';
  }
  if (isQuotaOrRateLimitError(err)) {
    if (context?.noFetchedPages) {
      return `Website blocked direct inspection (${context.fetchError || 'HTTP blocked'}) and Gemini Search Grounding quota is reached (429). Click Again Research later or check billing in Settings > Secrets.`;
    }
    return 'Gemini API quota or rate limit reached (429). Wait a moment and retry, or check your plan/billing in Settings > Secrets.';
  }
  if (isTransientServerError(err)) {
    return 'Gemini model is temporarily busy due to high demand (503). Please retry in a few seconds.';
  }
  const raw = err instanceof Error ? err.message : String(err ?? 'Gemini request failed');
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: string } };
    if (parsed?.error?.message) {
      return parsed.error.message.trim();
    }
  } catch {
    // Not raw JSON
  }
  return raw;
}

function throwMappedGeminiError(err: unknown): never {
  if (err instanceof GeminiApiKeyError) throw err;
  if (err instanceof GeminiRateLimitError) throw err;
  if (err instanceof GeminiServiceBusyError) throw err;
  if (err instanceof GeminiModelNotFoundError) throw err;
  if (isPermissionDeniedError(err)) {
    throw new GeminiApiKeyError(formatFriendlyGeminiError(err), 403, 'PERMISSION_DENIED');
  }
  if (isInvalidApiKeyError(err)) {
    throw new GeminiApiKeyError(formatFriendlyGeminiError(err), 400, 'API_KEY_INVALID');
  }
  if (isModelNotFoundError(err)) {
    throw new GeminiModelNotFoundError(formatFriendlyGeminiError(err));
  }
  if (isQuotaOrRateLimitError(err)) {
    throw new GeminiRateLimitError(formatFriendlyGeminiError(err));
  }
  if (isTransientServerError(err)) {
    throw new GeminiServiceBusyError(formatFriendlyGeminiError(err));
  }
  throw new Error(formatFriendlyGeminiError(err));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getAiClient(): GoogleGenAI | null {
  const apiKey = getConfiguredGeminiApiKey();
  if (!apiKey) {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export async function testGeminiConnection(modelInput?: unknown): Promise<{
  connected: true;
  model: GeminiModelId;
  message: string;
}> {
  const model = normalizeGeminiModel(modelInput);
  const ai = getAiClient();
  if (!ai) {
    throw new GeminiApiKeyError(
      'GEMINI_API_KEY is not configured on the server. Please set a valid key in Settings > Secrets.',
      400,
      'API_KEY_INVALID'
    );
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await ai.models.generateContent({
      model,
      contents: 'Reply with exactly: OK',
      config: {
        abortSignal: controller.signal,
        ...(model === 'gemini-4-hydrogen'
          ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
          : {}),
      },
    });
    const text = (response.text ?? '').trim();
    if (!text) {
      throw new Error('Gemini API returned an empty verification response.');
    }
    return {
      connected: true,
      model,
      message: `Verified live Gemini connection using ${model}.`,
    };
  } catch (err) {
    throwMappedGeminiError(err);
  } finally {
    clearTimeout(timer);
  }
}

export type CategoryDetectionSource =
  | 'google-ai-overview'
  | 'url-context'
  | 'page-inspection';

export interface SiteResearchInput {
  domainName: string;
  websiteUrl: string;
  htmlLang: string;
  metaDescription?: string;
  metaKeywords?: string;
  navCategories?: string[];
  structuredHints?: string[];
  countrySignals?: string[];
  discoveredEmails?: string[];
  existingCategories?: string[];
  fetchError?: string;
  model?: GeminiModelId;
  fetchedPages: Array<{
    url: string;
    path: string;
    title: string;
    excerpt: string;
  }>;
}

export interface GroundingSourceItem {
  title: string;
  uri: string;
}

export interface SiteResearchResult {
  domainName: string;
  siteName: string;
  country: string;
  category: string;
  categories: string[];
  contactEmail: string;
  secondaryEmails: string[];
  fitScore: FitScore;
  qualityAnalysis: string;
  aiOverview: string;
  categorySource: CategoryDetectionSource;
  searchQueries: string[];
  remarks: string;
  groundingSources: GroundingSourceItem[];
}

function parseGroundedResearchMarkdown(
  rawText: string,
  expectedDomain: string,
  fallbackTitle?: string
): {
  domainName: string;
  siteName: string;
  country: string;
  category: string;
  categories: string[];
  emails: string[];
  fitScore: FitScore;
  qualityAnalysis: string;
  aiOverview: string;
  evidence: string;
} {
  const lines = rawText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  let parsedRow: [string, string, string, string] | null = null;
  for (const line of lines) {
    if (!line.includes('|')) continue;
    const cells = line
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((c) => c.trim());
    if (cells.length < 3) continue;

    const firstCellLower = cells[0].toLowerCase();
    if (
      firstCellLower.includes('domain name') ||
      /^[:\-\s]+$/.test(cells[0]) ||
      /^[:\-\s]+$/.test(cells[1])
    ) {
      continue;
    }

    parsedRow = [cells[0], cells[1], cells[2], cells[3] || ''];
    break;
  }

  let rawDomain = parsedRow?.[0] || '';
  let rawCountry = parsedRow?.[1] || '';
  let rawCategory = parsedRow?.[2] || '';
  let rawEmails = parsedRow?.[3] || '';

  if (!parsedRow) {
    const domainMatch = rawText.match(/Domain Name\s*:\s*([^\n|]+)/i);
    const countryMatch = rawText.match(/Country Name\s*:\s*([^\n|]+)/i);
    const categoryMatch = rawText.match(/(?:Website )?Categor(?:y|ies)\s*:\s*([^\n|]+)/i);
    rawDomain = domainMatch?.[1]?.trim() || '';
    rawCountry = countryMatch?.[1]?.trim() || '';
    rawCategory = categoryMatch?.[1]?.trim() || '';
  }

  if (!rawEmails) {
    const emailMatch = rawText.match(/(?:Contact )?Email(?:s)?\s*:\s*([^\n|]+)/i);
    if (emailMatch?.[1]) {
      rawEmails = emailMatch[1].trim();
    }
  }

  if (!parsedRow && !rawCountry && !rawCategory) {
    throw new Error('Gemini research response did not contain the required research result.');
  }

  // Strip paths, prefixes, and tracking params while never confusing with another domain
  const candidateDomain = extractRootDomain(rawDomain, expectedDomain).toLowerCase();
  const safeExpected = expectedDomain.toLowerCase();
  const domainName =
    candidateDomain === safeExpected ? safeExpected : expectedDomain;

  const country = normalizeCountryName(rawCountry);
  const categories = parseCategories(rawCategory, { canonicalOnly: true });
  const category = formatCategoriesString(categories);

  const emails = rawEmails
    .split(/[,;\s]+/)
    .map((e) => e.trim())
    .filter((e) => e.includes('@'));

  const aiOverviewLine = lines.find((l) => /^ai\s*overview\s*:/i.test(l));
  const aiOverview = aiOverviewLine
    ? aiOverviewLine.replace(/^ai\s*overview\s*:\s*/i, '').trim()
    : '';

  const siteNameLine = lines.find((l) => /^website\s*name\s*:/i.test(l));
  const rawSiteName = siteNameLine
    ? siteNameLine.replace(/^website\s*name\s*:\s*/i, '').trim()
    : '';
  const cleanedTitleBrand = (fallbackTitle || '')
    .split(/\s[|\-—·:]\s/)[0]
    ?.trim()
    .slice(0, 60);
  const candidateSiteName =
    rawSiteName && !/^unknown$/i.test(rawSiteName)
      ? rawSiteName.slice(0, 80)
      : cleanedTitleBrand || '';
  const resolvedBrand = resolveWebsiteGreetingName(candidateSiteName, domainName);
  const siteName = resolvedBrand !== 'there' ? resolvedBrand : '';

  const qualityLine = lines.find((l) => /^relevance\s*(?:&|and)?\s*quality\s*:/i.test(l));
  const rawQuality = qualityLine
    ? qualityLine.replace(/^relevance\s*(?:&|and)?\s*quality\s*:\s*/i, '').trim()
    : '';

  let fitScore: FitScore = 'Unscored';
  if (/high[-\s]?fit/i.test(rawQuality)) fitScore = 'High-Fit';
  else if (/medium[-\s]?fit/i.test(rawQuality)) fitScore = 'Medium-Fit';
  else if (/low[-\s]?fit/i.test(rawQuality)) fitScore = 'Low-Fit';
  else if (categories.length > 0 && country !== 'Unknown') fitScore = 'Medium-Fit';

  const qualityAnalysis = rawQuality
    .replace(/^(?:high|medium|low)[-\s]?fit\s*[—:\-]?\s*/i, '')
    .trim();

  const evidenceLine = lines.find((l) => /^evidence\s*:/i.test(l));
  const evidence = evidenceLine
    ? evidenceLine.replace(/^evidence\s*:\s*/i, '').trim()
    : '';

  return {
    domainName,
    siteName,
    country,
    category,
    categories,
    emails,
    fitScore,
    qualityAnalysis,
    aiOverview,
    evidence,
  };
}

export async function researchSiteWithGeminiGrounding(
  input: SiteResearchInput
): Promise<SiteResearchResult> {
  const ai = getAiClient();
  if (!ai) {
    throw new GeminiApiKeyError(
      'GEMINI_API_KEY is not configured on the server. Please set a valid key in Settings > Secrets.'
    );
  }

  const pagesBlock =
    input.fetchedPages.length > 0
      ? input.fetchedPages
          .slice(0, 4)
          .map(
            (p) =>
              `--- PAGE: ${p.path} (${p.url}) | Title: ${p.title} ---\n${p.excerpt.slice(0, 1200)}`
          )
          .join('\n\n')
      : `Direct HTTP fetch unavailable (${input.fetchError || 'blocked or unreachable'}). Use Google Search Grounding / URL Context to research ${input.domainName} directly.`;

  const structuredBlock =
    input.structuredHints && input.structuredHints.length > 0
      ? input.structuredHints.join(' | ')
      : 'None';

  const countrySignalsBlock =
    input.countrySignals && input.countrySignals.length > 0
      ? input.countrySignals.join(' | ')
      : 'None';

  const navBlock =
    input.navCategories && input.navCategories.length > 0
      ? input.navCategories.join(' | ')
      : 'None';

  const discoveredEmailsBlock =
    input.discoveredEmails && input.discoveredEmails.length > 0
      ? input.discoveredEmails.join(', ')
      : 'None found directly in HTML';

  const existingCategoriesNote =
    input.existingCategories && input.existingCategories.length > 0
      ? `\nPreviously recorded categories for ${input.domainName}: ${input.existingCategories.join(', ')}. Include still-valid ones and add any additional verified categories.`
      : '';

  const allowedCategoriesText = CANONICAL_RESEARCH_CATEGORIES.join(', ');

  const systemInstruction = `You are a precise website research specialist using Google Search Grounding (Google AI Overview synthesis) and website content inspection.
For every website provided, research and extract ONLY these fields plus a concise Google AI Overview synthesis, official Website Name, and Relevance & Quality assessment:

1. Domain Name
- Identify the official website root domain (e.g., example.com).
- Remove unnecessary paths, tracking parameters, www., and URL prefixes.
- Never change or confuse the target website with another domain.

2. Country Name
- Identify the complete standard English country name where the website is primarily based or operates (e.g., Spain, Italy, France, Germany, United Kingdom, United States, Mexico, Argentina, Canada, Australia).
- Investigate the About Us page, Contact page, business address, legal/editorial information, and reliable Google Search results.
- Do NOT determine the country solely from the domain extension (TLD) or language.
- Never return country codes (like ES, IT, US), city names alone, or suffixes like "Spain City".
- If the country cannot be verified with clear evidence, return "Unknown".

3. Categories (Google AI Overview Multi-Niche Detection)
- Query Google Search to synthesize an AI Overview of "${input.domainName}" (its topics, editorial sections, categories, sub-niches, and content focus), and cross-check with the homepage, navigation menu, main categories/subcategories, published articles, and About Us page.
- Detect ALL relevant niches and sub-niches genuinely covered by the website — do NOT limit a multi-topic website to one category.
- List the primary dominant category FIRST, followed by all verified secondary categories, separated by commas (e.g., "Business, Finance, Technology, Marketing & SEO").
- Select categories strictly from this canonical list:
  ${allowedCategoriesText}
- Only assign categories supported by actual website content, sections, navigation, or Google Search Grounding results.
- Do NOT classify a website based only on its domain name, and do NOT add unrelated categories.
- Avoid duplicate category names.
- If no category can be verified, return "Unknown".

4. Contact Email
- Search the inspected Contact/About/Advertise/Editorial/Footer pages and Google Search Grounding results for verified public contact email address(es) belonging to "${input.domainName}" (prioritize advertising, editorial, partnerships, press, guest post, or general contact emails).
- List verified email addresses separated by commas, prioritizing the best outreach contact email first.
- STRICT RULE: ONLY include email addresses explicitly present in the inspected website content, discovered HTML emails, or Google Search results. NEVER guess, assume, or fabricate an email (such as inventing contact@${input.domainName}).
- If no verified email address is found, return "Not Found".

5. Website Name & Relevance & Quality Analysis
- Identify the official Website Name in English (brand or publication name, e.g., "Outreach Desk", "Business Insider", NOT the raw domain like "outreachdesk.com"). If unavailable, return "Unknown".
- Assess editorial relevance & quality for guest-post / link-insertion outreach as "High-Fit", "Medium-Fit", or "Low-Fit" with 1-2 factual English sentences covering editorial depth, topical relevance, and content quality.

STRICT OUTPUT RULES:
- WRITE ALL OUTPUT IN ENGLISH (Country Name, Categories, Website Name, Relevance & Quality, AI Overview, Evidence) even if the website itself is in another language.
- Do NOT extract, include, or invent DA, PA, traffic, or any additional table columns.
- Return ONLY the exact Markdown table below plus the labeled summary lines:

| Domain Name | Country Name | Categories | Contact Email |
|---|---|---|---|
| ${input.domainName} | <Country Name in English or Unknown> | <Primary Category, Secondary Category, ... in English or Unknown> | <Verified Email(s) or Not Found> |
Website Name: <Official Website or Brand Name in English, or Unknown>
Relevance & Quality: <High-Fit | Medium-Fit | Low-Fit> — <1-2 factual English sentences on editorial quality, active content, and outreach suitability>
AI Overview: <1-2 concise factual English sentences synthesizing what the website covers and its main topic categories>
Evidence: <one short factual English sentence citing Google Search / About / Contact / navigation / sections findings>`;

  const prompt = `Research this website using Google Search Grounding (to form a Google AI Overview of the site's niches, country, and contact email) and the inspected page details below.

Target Root Domain: ${input.domainName}
Normalized URL: ${input.websiteUrl}
HTML lang attribute: ${input.htmlLang || 'not specified'}
Meta Description: ${input.metaDescription || 'not specified'}
Meta Keywords: ${input.metaKeywords || 'not specified'}
Navigation Menu Items: ${navBlock}
Structured Metadata / JSON-LD: ${structuredBlock}
Geo / Legal / Phone Signals: ${countrySignalsBlock}
Discovered Contact Emails (from inspected HTML): ${discoveredEmailsBlock}${existingCategoriesNote}

Inspected Website Content:
${pagesBlock}`;

  type ResearchAttempt = {
    model: GeminiModelId;
    mode: CategoryDetectionSource;
    thinkingLevel?: ThinkingLevel;
  };

  const preferredModel = normalizeGeminiModel(input.model);
  const secondaryModel: GeminiModelId =
    preferredModel === 'gemini-4-hydrogen'
      ? 'gemini-3.1-flash-lite'
      : 'gemini-4-hydrogen';

  const attempts: ResearchAttempt[] = [
    {
      model: preferredModel,
      mode: 'google-ai-overview',
      ...(preferredModel === 'gemini-4-hydrogen'
        ? { thinkingLevel: ThinkingLevel.LOW }
        : {}),
    },
    {
      model: secondaryModel,
      mode: 'google-ai-overview',
      ...(secondaryModel === 'gemini-4-hydrogen'
        ? { thinkingLevel: ThinkingLevel.LOW }
        : {}),
    },
    {
      model: preferredModel,
      mode: 'url-context',
      ...(preferredModel === 'gemini-4-hydrogen'
        ? { thinkingLevel: ThinkingLevel.LOW }
        : {}),
    },
  ];
  if (input.fetchedPages.length > 0) {
    attempts.push({
      model: preferredModel,
      mode: 'page-inspection',
      ...(preferredModel === 'gemini-4-hydrogen'
        ? { thinkingLevel: ThinkingLevel.LOW }
        : {}),
    });
    attempts.push({
      model: secondaryModel,
      mode: 'page-inspection',
      ...(secondaryModel === 'gemini-4-hydrogen'
        ? { thinkingLevel: ThinkingLevel.LOW }
        : {}),
    });
  }

  let response: Awaited<ReturnType<GoogleGenAI['models']['generateContent']>> | null = null;
  let usedCategorySource: CategoryDetectionSource = 'google-ai-overview';
  let lastError: unknown = null;
  const nowMs = Date.now();

  const getAttemptKey = (attempt: ResearchAttempt) =>
    `${attempt.model}:${attempt.mode}`;

  const runnableAttempts = attempts.filter((attempt) => {
    return (attemptQuotaCooldownUntil.get(getAttemptKey(attempt)) ?? 0) <= nowMs;
  });
  const candidateAttempts =
    runnableAttempts.length > 0
      ? runnableAttempts
      : [...attempts].sort(
          (a, b) =>
            (attemptQuotaCooldownUntil.get(getAttemptKey(a)) ?? 0) -
            (attemptQuotaCooldownUntil.get(getAttemptKey(b)) ?? 0)
        );

  for (let i = 0; i < candidateAttempts.length; i++) {
    const attempt = candidateAttempts[i];
    const attemptKey = getAttemptKey(attempt);
    const attemptTimeoutMs =
      attempt.mode === 'google-ai-overview'
        ? 18_000
        : attempt.mode === 'url-context'
          ? 16_000
          : 14_000;

    const toolConfig =
      attempt.mode === 'google-ai-overview'
        ? { tools: [{ googleSearch: {} }] }
        : attempt.mode === 'url-context'
          ? { tools: [{ urlContext: {} }] }
          : {};

    for (let retry = 0; retry <= 1; retry++) {
      const attemptController = new AbortController();
      const attemptTimer = setTimeout(() => attemptController.abort(), attemptTimeoutMs);
      try {
        response = await ai.models.generateContent({
          model: attempt.model,
          contents: prompt,
          config: {
            systemInstruction,
            abortSignal: attemptController.signal,
            ...toolConfig,
            ...(attempt.thinkingLevel
              ? { thinkingConfig: { thinkingLevel: attempt.thinkingLevel } }
              : {}),
          },
        });
        usedCategorySource = attempt.mode;
        lastError = null;
        break;
      } catch (err) {
        lastError = err;
        const rateLimited = isQuotaOrRateLimitError(err);
        const transient = isTransientServerError(err);

        if (rateLimited) {
          const suggestedMs = extractRetryDelayMs(err);
          // If server asks for a short wait, retry once; otherwise cool down and switch fallback
          if (retry === 0 && suggestedMs !== null && suggestedMs <= 2500) {
            await sleep(suggestedMs);
            continue;
          }
          const cooldownMs =
            suggestedMs !== null
              ? Math.min(60_000, Math.max(15_000, suggestedMs))
              : attempt.mode === 'google-ai-overview'
                ? 60_000
                : 20_000;
          attemptQuotaCooldownUntil.set(attemptKey, Date.now() + cooldownMs);
          break;
        }

        if (transient && retry === 0) {
          await sleep(1500);
          continue;
        }
        break;
      } finally {
        clearTimeout(attemptTimer);
      }
    }

    if (response) break;

    if (isInvalidApiKeyError(lastError)) {
      break;
    }

    if (!isQuotaOrRateLimitError(lastError) && !isTransientServerError(lastError)) {
      // If urlContext throws an unsupported/400 error for a specific URL, continue to page-inspection
      if (attempt.mode === 'url-context') {
        continue;
      }
      break;
    }
    await sleep(400);
  }

  if (!response) {
    if (isInvalidApiKeyError(lastError)) {
      throw new GeminiApiKeyError(formatFriendlyGeminiError(lastError));
    }
    if (isQuotaOrRateLimitError(lastError)) {
      if (input.fetchedPages.length === 0) {
        throw new GeminiRateLimitError(
          formatFriendlyGeminiError(lastError, {
            fetchError: input.fetchError,
            noFetchedPages: true,
          }),
          'SEARCH_QUOTA_BLOCKED_SITE'
        );
      }
      throw new GeminiRateLimitError(formatFriendlyGeminiError(lastError));
    }
    if (isTransientServerError(lastError)) {
      throw new GeminiServiceBusyError(formatFriendlyGeminiError(lastError));
    }
    throw new Error(formatFriendlyGeminiError(lastError));
  }

  const rawText = (response.text ?? '').trim();
  if (!rawText) {
    throw new Error(`Gemini returned an empty response while researching ${input.domainName}.`);
  }

  const parsed = parseGroundedResearchMarkdown(
    rawText,
    input.domainName,
    input.fetchedPages[0]?.title
  );

  const groundingMetadata = response.candidates?.[0]?.groundingMetadata;
  const chunks = groundingMetadata?.groundingChunks ?? [];
  const sourcesMap = new Map<string, GroundingSourceItem>();
  for (const chunk of chunks) {
    const uri = chunk.web?.uri?.trim();
    const title = chunk.web?.title?.trim() || uri || '';
    if (uri && !sourcesMap.has(uri)) {
      sourcesMap.set(uri, { title, uri });
    }
    if (sourcesMap.size >= 5) break;
  }

  if (sourcesMap.size === 0 && usedCategorySource === 'url-context') {
    const urlMeta = response.candidates?.[0]?.urlContextMetadata?.urlMetadata ?? [];
    for (const item of urlMeta) {
      const uri = item.retrievedUrl?.trim();
      if (uri && !sourcesMap.has(uri)) {
        sourcesMap.set(uri, { title: uri, uri });
      }
      if (sourcesMap.size >= 5) break;
    }
  }

  const groundingSources = Array.from(sourcesMap.values());
  const searchQueries = Array.from(
    new Set(
      (groundingMetadata?.webSearchQueries ?? [])
        .map((q) => q.trim())
        .filter(Boolean)
    )
  ).slice(0, 6);

  const aiOverview =
    parsed.aiOverview ||
    parsed.evidence ||
    (parsed.categories.length > 0
      ? `${parsed.domainName} primarily covers ${parsed.categories.join(', ')}.`
      : '');

  const remarks = parsed.evidence
    ? usedCategorySource === 'page-inspection'
      ? `${parsed.evidence} (Inspected pages directly; Google Search Grounding quota reached.)`
      : usedCategorySource === 'url-context'
        ? `${parsed.evidence} (Analyzed via URL Context; Google Search Grounding quota reached.)`
        : parsed.evidence
    : usedCategorySource === 'google-ai-overview'
      ? groundingSources.length > 0
        ? `Verified via Google AI Overview Search Grounding (${groundingSources.length} source${groundingSources.length > 1 ? 's' : ''}).`
        : 'Researched via Google AI Overview Search Grounding.'
      : usedCategorySource === 'url-context'
        ? 'Researched via Gemini URL Context (Search Grounding quota reached).'
        : `Researched ${input.fetchedPages.length} page(s) via direct inspection (Search Grounding quota reached).`;

  const rankedEmails = rankAndFilterEmails(
    [...(input.discoveredEmails || []), ...parsed.emails],
    parsed.domainName
  );

  return {
    domainName: parsed.domainName,
    siteName: parsed.siteName,
    country: parsed.country,
    category: parsed.category,
    categories: parsed.categories,
    contactEmail: rankedEmails.primaryEmail,
    secondaryEmails: rankedEmails.secondaryEmails,
    fitScore: parsed.fitScore,
    qualityAnalysis: parsed.qualityAnalysis,
    aiOverview,
    categorySource: usedCategorySource,
    searchQueries,
    remarks,
    groundingSources,
  };
}

export interface ReplyClassificationInput {
  domainName: string;
  fromEmail: string;
  subject: string;
  bodyText: string;
  model?: GeminiModelId;
  negotiationContext?: {
    stage: 1 | 2 | 3;
    quotedPrice: string;
    offerSent: string;
  };
}

export type { NegotiationReplyDecision };

export interface ReplyClassificationResult {
  classification:
    | 'Interested'
    | 'Declined'
    | 'Price Quoted'
    | 'Out-of-Office'
    | 'Bounced';
  extractedPrice: string;
  extractedTerms: string;
  negotiationDecision?: NegotiationReplyDecision;
  detectedLanguage?: string;
  translatedSubjectEn?: string;
  translatedBodyEn?: string;
  replyAnalysisSummary?: string;
  counterofferAutoAcceptEligible?: boolean;
  counterofferHoldReason?: string;
  isUncertain?: boolean;
  requiresManualReview?: boolean;
  manualReviewReason?: string;
  hasQuestionsOrUnrelatedInfo?: boolean;
  agreesToTerms?: boolean;
  recommendedNextStage?:
    | 'stage_1'
    | 'stage_2'
    | 'stage_3'
    | 'deal_confirmation'
    | 'reply_rates'
    | 'manual_review'
    | 'none';
}

export async function classifyEmailReplyWithGemini(
  input: ReplyClassificationInput
): Promise<ReplyClassificationResult> {
  const fallback: ReplyClassificationResult = classifyEmailReplyFallback(input);
  const ai = getAiClient();
  if (!ai) {
    throw new GeminiApiKeyError(
      'GEMINI_API_KEY is not configured on the server. Please set a valid key in Settings > Secrets.'
    );
  }

  const selectedModel = normalizeGeminiModel(input.model);

  const negInstructions = input.negotiationContext
    ? input.negotiationContext.stage === 3
      ? `\n4. negotiationDecision (Stage 3: we asked the publisher for their best discounted rate; original quote=${input.negotiationContext.quotedPrice}, previous Stage 2 offer=${input.negotiationContext.offerSent}):
   - "Counteroffer": Publisher states a rate or counteroffer price for publishing the article/guest post (copy it to extractedPrice).
   - "Accepted": ONLY if they explicitly agree to our prior Stage 2 offer (${input.negotiationContext.offerSent}) without requesting a different price.
   - "Too Low / Better Offer Requested": Publisher refuses to discount or asks for higher budget without quoting a workable discounted rate.
   - "Rejected Offer": Publisher declines negotiating further at discounted rates.
   - "Hard Declined": Publisher opts out completely or says they do not accept guest posts at all.
   - "Other": Out-of-Office, Bounced, clarifying questions, or unclear intent.`
      : `\n4. negotiationDecision (we sent Stage ${input.negotiationContext.stage} offer of ${input.negotiationContext.offerSent} against original quote ${input.negotiationContext.quotedPrice}):
   - "Accepted": Publisher clearly agrees to our offered price (${input.negotiationContext.offerSent}), even if they repeat the accepted amount (e.g., "Yes, ${input.negotiationContext.offerSent} works", "Ok ${input.negotiationContext.offerSent}", "Deal, send the article") or quote a rate <= ${input.negotiationContext.offerSent}. Do NOT mark "Accepted" if they ask for a higher price than ${input.negotiationContext.offerSent} or ask unresolved questions.
   - "Counteroffer": Publisher proposes a specific counteroffer amount higher than ${input.negotiationContext.offerSent}.
   - "Too Low / Better Offer Requested": Publisher says the offer is too low, asks for our best possible offer, or asks to negotiate a better price.
   - "Rejected Offer": Publisher rejects the offered rate without opting out of guest posts altogether.
   - "Hard Declined": Publisher opts out completely or says they do not accept guest posts at all.
   - "Other": Out-of-Office, Bounced, clarifying questions, or unclear intent.`
    : '';

  const systemInstruction = `You analyze, translate, and classify publisher email replies to guest-post outreach in any language (including English, Spanish, French, German, Italian, Portuguese, etc.).
TRANSLATION-FIRST RULE:
- First detect the email language (detectedLanguage, in English e.g. "English", "Spanish", "French", "German").
- If the email is NOT in English, translate BOTH the subject (translatedSubjectEn) and full body (translatedBodyEn) accurately into natural English, preserving every price, currency, and publishing condition verbatim. Perform all classification, price extraction, negotiation decision, and counteroffer evaluation using the English translation! If the email is already in English, return "" for translatedSubjectEn and translatedBodyEn.

CLASSIFICATION & EXTRACTION RULES:
1. Classification must be one of: "Interested", "Declined", "Price Quoted", "Out-of-Office", "Bounced".
   - Use "Bounced" for delivery failure / mailer-daemon / address not found / 550 notices.
   - Use "Out-of-Office" for auto-responders / vacation replies.
   - Use "Price Quoted" if the publisher mentions a specific fee, rate, counteroffer, or price (e.g. 80 EUR, $120, 150€).
   - Use "Interested" if they invite a proposal, accept an offer, ask questions, or ask to negotiate without quoting a specific number.
   - Use "Declined" if they reject the offer, say no, or ask not to be contacted.
2. extractedPrice: ONLY copy the exact single price/currency explicitly written in the reply (e.g., "€80", "$150", "100 EUR"). If no clear single price is mentioned (or if range/unclear), return "" or the stated token.
3. extractedTerms: ONLY summarize explicit publishing terms in English (e.g., "Do-follow, 1 link, tagged sponsored, PayPal, upfront payment"). If none mentioned, return "".${negInstructions}
5. counterofferAutoAcceptEligible (boolean) & counterofferHoldReason (string):
   - Set counterofferAutoAcceptEligible = true ONLY when the publisher states a clear, unambiguous single counteroffer price specifically for publishing a guest post / article AND imposes NO non-standard conditions requiring manual approval.
   - Set counterofferAutoAcceptEligible = false (and explain briefly in counterofferHoldReason) if ANY apply:
     a) Unrelated pricing (e.g., banner ad, sidebar link, homepage link, social post, newsletter, multi-post package, or non-guest-post price).
     b) Unclear offer (e.g., price range like "$45-$60", approximate wording like "around/starting at", multiple conflicting prices, or depends on client/topic).
     c) Conditions requiring additional approval (e.g., nofollow link, rel=sponsored / tagged as sponsored, noindex, upfront/prepayment before live link, retention under 12 months, crypto/wire-only/no PayPal/Payoneer, or extra fees).
     d) Reply does not contain a clear guest-post counteroffer price.
6. isUncertain (boolean), requiresManualReview (boolean), hasQuestionsOrUnrelatedInfo (boolean), agreesToTerms (boolean), manualReviewReason (string):
   - Mark isUncertain = true and requiresManualReview = true whenever the reply contains questions about client/topics/guidelines without clear pricing acceptance, unrelated ad pricing, conditional/ambiguous wording, or uncertain intent. NEVER guess or force an acceptance on unclear replies.
   - agreesToTerms = true only when the publisher agrees to guest-post terms cleanly (no conflicting terms like nofollow/sponsored/prepay).
7. recommendedNextStage:
   - One of: "stage_1", "stage_2", "stage_3", "deal_confirmation", "reply_rates", "manual_review", "none".
8. replyAnalysisSummary: Write 1 concise factual sentence in English summarizing the webmaster's stance, quoted rate/terms, and recommended next step (note that user review/approval is required before sending).`;

  try {
    const response = await ai.models.generateContent({
      model: selectedModel,
      contents: `Domain: ${input.domainName}\nFrom: ${input.fromEmail}\nSubject: ${input.subject}${
        input.negotiationContext
          ? `\nNegotiation Context: Stage ${input.negotiationContext.stage}, Original Quote=${input.negotiationContext.quotedPrice}, Our Offer=${input.negotiationContext.offerSent}`
          : ''
      }\n\nEmail Body:\n${input.bodyText.slice(0, 6000)}`,
      config: {
        systemInstruction,
        ...(selectedModel === 'gemini-4-hydrogen'
          ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
          : {}),
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            detectedLanguage: {
              type: Type.STRING,
              description: 'Primary language of the reply in English (e.g. English, Spanish).',
            },
            translatedSubjectEn: {
              type: Type.STRING,
              description: 'English translation of subject if non-English, else empty string.',
            },
            translatedBodyEn: {
              type: Type.STRING,
              description: 'Full English translation of body if non-English, else empty string.',
            },
            classification: {
              type: Type.STRING,
              description: 'Interested | Declined | Price Quoted | Out-of-Office | Bounced',
            },
            extractedPrice: {
              type: Type.STRING,
              description: 'Explicitly quoted price or empty string.',
            },
            extractedTerms: {
              type: Type.STRING,
              description: 'Explicitly stated publishing/payment terms in English or empty string.',
            },
            negotiationDecision: {
              type: Type.STRING,
              description:
                'Accepted | Counteroffer | Too Low / Better Offer Requested | Rejected Offer | Hard Declined | Other',
            },
            counterofferAutoAcceptEligible: {
              type: Type.BOOLEAN,
              description:
                'True only for a clear, single guest-post/article counteroffer with no unrelated prices, ambiguity, or approval-required conditions.',
            },
            counterofferHoldReason: {
              type: Type.STRING,
              description: 'Reason counteroffer requires manual review if ineligible, else empty string.',
            },
            isUncertain: {
              type: Type.BOOLEAN,
              description: 'True when intent is unclear, conditional, or ambiguous.',
            },
            requiresManualReview: {
              type: Type.BOOLEAN,
              description: 'True when human user review is recommended before advancing negotiation.',
            },
            manualReviewReason: {
              type: Type.STRING,
              description: 'Short explanation if requiresManualReview is true.',
            },
            hasQuestionsOrUnrelatedInfo: {
              type: Type.BOOLEAN,
              description: 'True if publisher asked non-price questions or quoted unrelated ad formats.',
            },
            agreesToTerms: {
              type: Type.BOOLEAN,
              description: 'True if publishing terms are acceptable without conflicting restrictions.',
            },
            recommendedNextStage: {
              type: Type.STRING,
              description:
                'stage_1 | stage_2 | stage_3 | deal_confirmation | reply_rates | manual_review | none',
            },
            replyAnalysisSummary: {
              type: Type.STRING,
              description: 'One concise English sentence summarizing webmaster intent and next step.',
            },
          },
          required: ['detectedLanguage', 'classification', 'extractedPrice', 'extractedTerms', 'replyAnalysisSummary'],
        },
      },
    });

    const parsed = safeParseGeminiJson<Partial<ReplyClassificationResult>>(
      response.text ?? '',
      'reply classification'
    );

    const detectedLanguage = (parsed.detectedLanguage || '').trim();
    const isEnglish = detectedLanguage.toLowerCase() === 'english';
    const translatedSubjectEn = isEnglish
      ? ''
      : (parsed.translatedSubjectEn || '').trim();
    const translatedBodyEn = isEnglish
      ? ''
      : (parsed.translatedBodyEn || '').trim();

    const analysisSubject = translatedSubjectEn || input.subject;
    const analysisBody = translatedBodyEn || input.bodyText;
    const translatedFallback = classifyEmailReplyFallback({
      fromEmail: input.fromEmail,
      subject: analysisSubject,
      bodyText: analysisBody,
      negotiationContext: input.negotiationContext,
    });

    const validClasses = [
      'Interested',
      'Declined',
      'Price Quoted',
      'Out-of-Office',
      'Bounced',
    ] as const;
    let classification = validClasses.includes(
      parsed.classification as (typeof validClasses)[number]
    )
      ? (parsed.classification as ReplyClassificationResult['classification'])
      : translatedFallback.classification || fallback.classification;

    let extractedPrice = (parsed.extractedPrice || '').trim();
    if (
      !extractedPrice &&
      (translatedFallback.extractedPrice || fallback.extractedPrice) &&
      classification !== 'Bounced' &&
      classification !== 'Declined'
    ) {
      extractedPrice = translatedFallback.extractedPrice || fallback.extractedPrice;
      classification = 'Price Quoted';
    }

    const extractedTerms =
      (parsed.extractedTerms || '').trim() ||
      translatedFallback.extractedTerms ||
      fallback.extractedTerms;

    const validDecisions: NegotiationReplyDecision[] = [
      'Accepted',
      'Counteroffer',
      'Too Low / Better Offer Requested',
      'Rejected Offer',
      'Hard Declined',
      'Other',
    ];
    let negotiationDecision = validDecisions.includes(
      parsed.negotiationDecision as NegotiationReplyDecision
    )
      ? (parsed.negotiationDecision as NegotiationReplyDecision)
      : translatedFallback.negotiationDecision ?? fallback.negotiationDecision;

    if (input.negotiationContext) {
      negotiationDecision = applyStage1Or2AcceptanceSafeguard({
        stage: input.negotiationContext.stage,
        negotiationDecision,
        extractedPrice,
        offerSent: input.negotiationContext.offerSent,
        combinedText: `${analysisSubject}\n${analysisBody}`,
        classification,
      });
    }

    const knownOfferPrices = input.negotiationContext
      ? [input.negotiationContext.quotedPrice, input.negotiationContext.offerSent]
      : [];

    const detCounterEval = evaluateCounterofferForAutoAccept({
      subject: analysisSubject,
      bodyText: analysisBody,
      extractedPrice,
      extractedTerms,
      classification,
      negotiationDecision,
      knownOfferPrices,
    });

    const detUncertainty = detectUncertainOrQuestionReply({
      subject: analysisSubject,
      bodyText: analysisBody,
      extractedPrice,
      extractedTerms,
      classification,
      negotiationDecision,
      knownOfferPrices,
    });

    const modelEligible =
      parsed.counterofferAutoAcceptEligible === undefined
        ? true
        : Boolean(parsed.counterofferAutoAcceptEligible);
    const counterofferAutoAcceptEligible =
      Boolean(extractedPrice) &&
      detCounterEval.isClearGuestPostCounteroffer &&
      modelEligible &&
      !detUncertainty.hasQuestionsOrUnrelatedInfo;

    const counterofferHoldReason = !counterofferAutoAcceptEligible
      ? detCounterEval.holdReason ||
        (parsed.counterofferHoldReason || '').trim() ||
        detUncertainty.reason ||
        'Manual review required before accepting offer.'
      : '';

    const hasQuestionsOrUnrelatedInfo =
      Boolean(parsed.hasQuestionsOrUnrelatedInfo) || detUncertainty.hasQuestionsOrUnrelatedInfo;
    const isUncertain =
      detUncertainty.isUncertain ||
      (Boolean(parsed.isUncertain) &&
        negotiationDecision !== 'Accepted' &&
        negotiationDecision !== 'Hard Declined' &&
        !counterofferAutoAcceptEligible);
    const requiresManualReview =
      isUncertain ||
      (Boolean(parsed.requiresManualReview) &&
        negotiationDecision !== 'Accepted' &&
        negotiationDecision !== 'Hard Declined' &&
        !counterofferAutoAcceptEligible);
    const manualReviewReason = requiresManualReview
      ? detUncertainty.reason ||
        (parsed.manualReviewReason || '').trim() ||
        counterofferHoldReason ||
        'Manual review required before deciding next step.'
      : '';

    const validNextStages = [
      'stage_1',
      'stage_2',
      'stage_3',
      'deal_confirmation',
      'reply_rates',
      'manual_review',
      'none',
    ] as const;
    const rawRec = parsed.recommendedNextStage;
    const recommendedNextStage: ReplyClassificationResult['recommendedNextStage'] =
      requiresManualReview
        ? 'manual_review'
        : validNextStages.includes(rawRec as (typeof validNextStages)[number])
          ? (rawRec as ReplyClassificationResult['recommendedNextStage'])
          : undefined;

    return {
      classification,
      extractedPrice,
      extractedTerms,
      negotiationDecision,
      detectedLanguage: detectedLanguage || undefined,
      translatedSubjectEn: translatedSubjectEn || undefined,
      translatedBodyEn: translatedBodyEn || undefined,
      replyAnalysisSummary: (parsed.replyAnalysisSummary || '').trim() || undefined,
      counterofferAutoAcceptEligible,
      counterofferHoldReason: counterofferHoldReason || undefined,
      isUncertain,
      requiresManualReview,
      manualReviewReason: manualReviewReason || undefined,
      hasQuestionsOrUnrelatedInfo,
      agreesToTerms:
        parsed.agreesToTerms === undefined
          ? !detCounterEval.requiresAdditionalApproval
          : Boolean(parsed.agreesToTerms),
      recommendedNextStage,
    };
  } catch (err) {
    throwMappedGeminiError(err);
  }
}

export type DraftEmailType =
  | 'initial'
  | 'stage1'
  | 'stage2'
  | 'stage3'
  | 'deal_confirmation'
  | 'followup'
  | 'reply';

export interface GenerateOutreachDraftInput {
  domainName: string;
  siteName?: string;
  websiteUrl: string;
  country?: string;
  categories?: string[];
  aiOverview?: string;
  qualityAnalysis?: string;
  language?: 'en' | 'es';
  emailType?: DraftEmailType;
  templateSubject?: string;
  templateBody?: string;
  originalSubject?: string;
  quotedPrice?: string;
  offerPrice?: string;
  stage1Offer?: string;
  stage2Offer?: string;
  dealPrice?: string;
  followUpNumber?: number;
  lastReplyText?: string;
  replyAnalysisSummary?: string;
  conversationHistory?: Array<{
    direction: string;
    stageLabel?: string;
    subject?: string;
    body: string;
    timestampPKT?: string;
  }>;
  senderName: string;
  senderCompany: string;
  senderEmail?: string;
  model?: GeminiModelId;
}

export async function generateOutreachDraftWithGemini(
  input: GenerateOutreachDraftInput
): Promise<{ subject: string; body: string; model: GeminiModelId }> {
  const ai = getAiClient();
  if (!ai) {
    throw new GeminiApiKeyError(
      'GEMINI_API_KEY is not configured on the server. Please set a valid key in Settings > Secrets.'
    );
  }

  const selectedModel = normalizeGeminiModel(input.model);
  const emailType: DraftEmailType = input.emailType || 'initial';
  const greetingTarget = resolveWebsiteGreetingName(input.siteName, input.domainName);
  const hasRealWebsiteName = greetingTarget !== 'there';
  const greetingInstruction = hasRealWebsiteName
    ? `Start the email greeting using the website's actual brand name: "Hi ${greetingTarget}," (DO NOT greet with the raw domain name "${input.domainName}").`
    : `Official website name is unavailable — start the email with a natural generic greeting such as "Hi there," or "Hello Editorial Team," and NEVER write "Hi ${input.domainName},".`;

  const nicheList =
    input.categories && input.categories.length > 0
      ? input.categories.join(', ')
      : 'editorial publishing';

  const historySummary = (input.conversationHistory || [])
    .slice(-6)
    .map(
      (h, idx) =>
        `[${idx + 1}] ${h.direction}${h.stageLabel ? ` (${h.stageLabel})` : ''}${
          h.timestampPKT ? ` at ${h.timestampPKT}` : ''
        } | Subject: ${h.subject || '(none)'}\n${(h.body || '').slice(0, 600)}`
    )
    .join('\n---\n');

  let systemInstruction = '';
  let prompt = '';

  if (emailType === 'initial') {
    const templateGuidance = input.templateBody?.trim()
      ? `\nFollow the structure and tone of this latest saved Settings template while personalizing naturally:\nTemplate Subject: ${input.templateSubject || ''}\nTemplate Body:\n${input.templateBody}`
      : '';

    systemInstruction = `You write concise, natural, high-converting B2B guest post & editorial collaboration outreach emails in English.
Requirements:
- ALWAYS write the entire subject and body in English.
- ${greetingInstruction}
- Reference their actual niche (${nicheList}) naturally without sounding robotic or over-flattering.
- Ask for their current guest post / sponsored article publishing rates and editorial guidelines.
- Include these 4 clear collaboration requirements cleanly formatted:
  1. Do-follow backlinks
  2. Google-indexed content
  3. Articles stay live for at least 12 months
  4. Payment via PayPal or Payoneer
- Sign off with "${input.senderName}"${input.senderCompany ? ` (${input.senderCompany})` : ''}${input.senderEmail ? ` and ${input.senderEmail}` : ''}.
- Include a brief one-line B2B opt-out instruction (reply "Opt out").
- Keep the email concise (under 180 words) and return valid JSON with "subject" and "body".${templateGuidance}`;

    prompt = `Generate a personalized English outreach email for:
Domain: ${input.domainName}
Website Name: ${hasRealWebsiteName ? greetingTarget : 'Unavailable (use generic greeting)'}
URL: ${input.websiteUrl}
Country: ${input.country || 'Unknown'}
Verified Categories: ${nicheList}
Site Summary: ${input.aiOverview || 'Not available'}
Quality Context: ${input.qualityAnalysis || 'Not available'}`;
  } else {
    const stageInstructionMap: Record<Exclude<DraftEmailType, 'initial'>, string> = {
      stage1: `Stage 1 Negotiation Email: Propose the calculated Stage 1 offer of ${input.offerPrice || input.stage1Offer || '(configured rate)'} against the publisher's quote (${input.quotedPrice || 'N/A'}), emphasize long-term ongoing guest-post collaboration across client campaigns, and follow the saved Stage 1 template faithfully.`,
      stage2: `Stage 2 Negotiation Email: Propose the calculated Stage 2 offer of ${input.offerPrice || input.stage2Offer || '(configured rate)'} per post (improved from Stage 1 ${input.stage1Offer || 'N/A'} against original quote ${input.quotedPrice || 'N/A'}), emphasize recurring orders and long-term collaboration, and follow the saved Stage 2 template faithfully.`,
      stage3: `Stage 3 Best Discounted Rate Request: Do NOT state a higher fixed offer price. Politely ask the webmaster for their best possible discounted price, clearly emphasizing long-term cooperation and regular publishing orders, following the saved Stage 3 template faithfully.`,
      deal_confirmation: `Deal Confirmation Email: Clearly confirm the mutually agreed rate of ${input.dealPrice || input.offerPrice || '(agreed rate)'} per post for a do-follow backlink on ${input.domainName}, PayPal or Payoneer payment upon live link publication, and ask for a sample guest post plus an alternative contact method like WhatsApp, following the saved Confirmation template faithfully.`,
      followup: `Follow-Up #${input.followUpNumber || 1} Email: Politely follow up on the earlier guest post inquiry on ${input.domainName}, briefly reiterate the 4 requirements (do-follow backlinks, Google-indexed content, 12+ months live, PayPal or Payoneer), and include a brief opt-out line.`,
      reply: `Contextual Thread Reply: Write a clear, polite English reply addressing the webmaster's latest message/questions/analysis (${input.replyAnalysisSummary || 'requesting rates and editorial guidelines'}), preserving any negotiation prices accurately without making unauthorized financial commitments.`,
    };

    const threadSubjectRule = input.originalSubject
      ? `Preserve the email thread subject format "${formatThreadReplySubject(input.originalSubject, input.templateSubject || `Re: Collaboration — ${input.domainName}`)}".`
      : `Write a concise, relevant English email subject.`;

    systemInstruction = `You draft clear, polite B2B guest-post negotiation and reply emails in English for user review (never sent automatically).
Requirements:
- ALWAYS write 100% in English.
- ${greetingInstruction}
- ${threadSubjectRule}
- Task for this draft: ${stageInstructionMap[emailType]}
- NEVER change, omit, or invent pricing amounts; preserve the exact provided prices (${[
      input.dealPrice && `Deal Price=${input.dealPrice}`,
      input.offerPrice && `Offer Price=${input.offerPrice}`,
      input.stage1Offer && `Stage 1=${input.stage1Offer}`,
      input.stage2Offer && `Stage 2=${input.stage2Offer}`,
      input.quotedPrice && `Original Quote=${input.quotedPrice}`,
    ]
      .filter(Boolean)
      .join(', ') || 'None'}).
- Sign off with "${input.senderName}"${input.senderCompany ? ` (${input.senderCompany})` : ''}.
- Keep the draft concise, polite, and under 190 words. Return valid JSON with "subject" and "body".`;

    prompt = `Draft Type: ${emailType}
Domain: ${input.domainName}
Website Name: ${hasRealWebsiteName ? greetingTarget : 'Unavailable (use generic greeting)'}
Verified Categories: ${nicheList}
Original Quoted Price: ${input.quotedPrice || 'N/A'}
Stage 1 Offer: ${input.stage1Offer || 'N/A'}
Stage 2 Offer: ${input.stage2Offer || 'N/A'}
Target Offer / Deal Price: ${input.dealPrice || input.offerPrice || 'N/A'}

Latest Saved Settings Template:
Template Subject: ${input.templateSubject || '(default)'}
Template Body:
${input.templateBody || '(none provided)'}

Latest Webmaster Reply / Analysis:
${input.lastReplyText || 'N/A'}
Analysis Summary: ${input.replyAnalysisSummary || 'N/A'}

Recent Conversation History:
${historySummary || 'No prior thread history provided.'}`;
  }

  try {
    const response = await ai.models.generateContent({
      model: selectedModel,
      contents: prompt,
      config: {
        systemInstruction,
        ...(selectedModel === 'gemini-4-hydrogen'
          ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
          : {}),
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            subject: {
              type: Type.STRING,
              description: 'Concise outreach email subject line in English.',
            },
            body: {
              type: Type.STRING,
              description: 'Complete outreach email body in English.',
            },
          },
          required: ['subject', 'body'],
        },
      },
    });

    const parsed = safeParseGeminiJson<{
      subject?: string;
      body?: string;
    }>(response.text ?? '', 'outreach draft generation');
    const subject = (parsed.subject || '').trim();
    const body = (parsed.body || '').trim();
    if (!subject || !body) {
      throw new Error('Gemini returned an incomplete outreach draft.');
    }
    return { subject, body, model: selectedModel };
  } catch (err) {
    throwMappedGeminiError(err);
  }
}

export async function translateReplyToEnglishWithGemini(input: {
  subject: string;
  bodyText: string;
  domainName?: string;
  model?: GeminiModelId;
}): Promise<{
  detectedLanguage: string;
  translatedSubjectEn: string;
  translatedBodyEn: string;
  analysisSummaryEn: string;
  model: GeminiModelId;
}> {
  const ai = getAiClient();
  if (!ai) {
    throw new GeminiApiKeyError(
      'GEMINI_API_KEY is not configured on the server. Please set a valid key in Settings > Secrets.'
    );
  }

  const selectedModel = normalizeGeminiModel(input.model);

  try {
    const response = await ai.models.generateContent({
      model: selectedModel,
      contents: `Website: ${input.domainName || 'Unknown'}\nSubject: ${input.subject}\n\nEmail Body:\n${input.bodyText.slice(0, 8000)}`,
      config: {
        systemInstruction: `Translate the incoming webmaster email reply accurately into natural English, preserving all prices, currencies, payment methods, link terms, and dates verbatim. Also detect the original language and write a 1-sentence English analysis summary of the webmaster's response.`,
        ...(selectedModel === 'gemini-4-hydrogen'
          ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
          : {}),
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            detectedLanguage: {
              type: Type.STRING,
              description: 'Detected source language name in English (e.g. Spanish, German, English).',
            },
            translatedSubjectEn: {
              type: Type.STRING,
              description: 'Subject translated to English.',
            },
            translatedBodyEn: {
              type: Type.STRING,
              description: 'Full email body translated cleanly into English.',
            },
            analysisSummaryEn: {
              type: Type.STRING,
              description: 'One concise English sentence summarizing intent, price, and conditions.',
            },
          },
          required: ['detectedLanguage', 'translatedSubjectEn', 'translatedBodyEn', 'analysisSummaryEn'],
        },
      },
    });

    const parsed = safeParseGeminiJson<{
      detectedLanguage?: string;
      translatedSubjectEn?: string;
      translatedBodyEn?: string;
      analysisSummaryEn?: string;
    }>(response.text ?? '', 'reply translation');

    const translatedBodyEn = (parsed.translatedBodyEn || '').trim();
    if (!translatedBodyEn) {
      throw new Error('Gemini returned an empty translation.');
    }

    return {
      detectedLanguage: (parsed.detectedLanguage || 'Unknown').trim(),
      translatedSubjectEn: (parsed.translatedSubjectEn || input.subject).trim(),
      translatedBodyEn,
      analysisSummaryEn: (parsed.analysisSummaryEn || '').trim(),
      model: selectedModel,
    };
  } catch (err) {
    throwMappedGeminiError(err);
  }
}
