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

const attemptQuotaCooldownUntil = new Map<string, number>();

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
    lower.includes('timed out')
  );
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
  if (isQuotaOrRateLimitError(err)) {
    if (context?.noFetchedPages) {
      return `Website blocked direct inspection (${context.fetchError || 'HTTP blocked'}) and Gemini Search Grounding quota is reached (429). Click Again Research later or check billing in Settings > Secrets.`;
    }
    return 'Gemini API quota or rate limit reached (429). Wait a moment and click Again Research, or check your plan/billing in Settings > Secrets.';
  }
  if (isTransientServerError(err)) {
    return 'Gemini model is temporarily busy due to high demand (503). Please click Again Research in a few seconds.';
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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getAiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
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
  country: string;
  category: string;
  categories: string[];
  contactEmail: string;
  secondaryEmails: string[];
  aiOverview: string;
  categorySource: CategoryDetectionSource;
  searchQueries: string[];
  remarks: string;
  groundingSources: GroundingSourceItem[];
}

function parseGroundedResearchMarkdown(
  rawText: string,
  expectedDomain: string
): {
  domainName: string;
  country: string;
  category: string;
  categories: string[];
  emails: string[];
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

  const evidenceLine = lines.find((l) => /^evidence\s*:/i.test(l));
  const evidence = evidenceLine
    ? evidenceLine.replace(/^evidence\s*:\s*/i, '').trim()
    : '';

  return {
    domainName,
    country,
    category,
    categories,
    emails,
    aiOverview,
    evidence,
  };
}

export async function researchSiteWithGeminiGrounding(
  input: SiteResearchInput
): Promise<SiteResearchResult> {
  const ai = getAiClient();
  if (!ai) {
    throw new Error(
      'GEMINI_API_KEY is not configured on the server. Add your key to use Gemini website research.'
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
For every website provided, research and extract ONLY these four fields plus a concise Google AI Overview synthesis:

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

STRICT OUTPUT RULES:
- Do NOT extract, include, or invent DA, PA, traffic, or any additional table columns.
- Return ONLY the exact Markdown table below plus an AI Overview line and an Evidence line:

| Domain Name | Country Name | Categories | Contact Email |
|---|---|---|---|
| ${input.domainName} | <Country Name or Unknown> | <Primary Category, Secondary Category, ... or Unknown> | <Verified Email(s) or Not Found> |
AI Overview: <1-2 concise factual sentences synthesizing what the website covers and its main topic categories>
Evidence: <one short factual sentence citing Google Search / About / Contact / navigation / sections findings>`;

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
    model: string;
    mode: CategoryDetectionSource;
    thinkingLevel?: ThinkingLevel;
  };

  const attempts: ResearchAttempt[] = [
    { model: 'gemini-4-hydrogen', mode: 'google-ai-overview', thinkingLevel: ThinkingLevel.LOW },
    { model: 'gemini-3.1-flash-lite', mode: 'google-ai-overview' },
    { model: 'gemini-4-hydrogen', mode: 'url-context', thinkingLevel: ThinkingLevel.LOW },
  ];
  if (input.fetchedPages.length > 0) {
    attempts.push({ model: 'gemini-4-hydrogen', mode: 'page-inspection', thinkingLevel: ThinkingLevel.LOW });
    attempts.push({ model: 'gemini-3.1-flash-lite', mode: 'page-inspection' });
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

  const parsed = parseGroundedResearchMarkdown(rawText, input.domainName);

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
    country: parsed.country,
    category: parsed.category,
    categories: parsed.categories,
    contactEmail: rankedEmails.primaryEmail,
    secondaryEmails: rankedEmails.secondaryEmails,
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
  negotiationContext?: {
    stage: 1 | 2 | 3;
    quotedPrice: string;
    offerSent: string;
  };
}

export type NegotiationReplyDecision =
  | 'Accepted'
  | 'Counteroffer'
  | 'Too Low / Better Offer Requested'
  | 'Rejected Offer'
  | 'Hard Declined'
  | 'Other';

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
}

function extractPriceToken(text: string): string {
  if (!text) return '';
  const patterns = [
    /(?:[$€£¥₹]\s*\d[\d.,]*)/,
    /(?:\d[\d.,]*\s*(?:[$€£¥₹]|USD|EUR|GBP|CAD|AUD|CHF|PKR|INR)\b)/i,
    /(?:\b(?:USD|EUR|GBP|CAD|AUD|CHF|PKR|INR)\s*\d[\d.,]*)/i,
  ];
  for (const pat of patterns) {
    const m = text.match(pat);
    if (m) return m[0].replace(/\s+/g, ' ').trim();
  }
  return '';
}

function parseSimplePriceNumber(raw: string): number | null {
  const m = (raw || '').match(/\d[\d.,]*/);
  if (!m) return null;
  let numStr = m[0];
  if (numStr.includes(',') && !numStr.includes('.')) {
    numStr = /^\d{1,3}(?:,\d{3})+$/.test(numStr)
      ? numStr.replace(/,/g, '')
      : numStr.replace(',', '.');
  } else {
    numStr = numStr.replace(/,/g, '');
  }
  const n = Number(numStr);
  return Number.isFinite(n) ? n : null;
}

function detectNegotiationDecisionDeterministically(
  combined: string,
  classification: ReplyClassificationResult['classification'],
  extractedPrice: string,
  offerSent?: string,
  stage?: 1 | 2 | 3
): NegotiationReplyDecision {
  if (classification === 'Bounced' || classification === 'Out-of-Office') {
    return 'Other';
  }
  const lower = combined.toLowerCase();

  if (
    /\b(unsubscribe|opt out|stop emailing|remove my email|do not accept guest posts|don't accept guest posts|never accept|no aceptamos artículos)\b/i.test(
      lower
    )
  ) {
    return 'Hard Declined';
  }

  const counterNum = parseSimplePriceNumber(extractedPrice);
  const offerNum = parseSimplePriceNumber(offerSent || '');
  if (stage === 3 && counterNum !== null) {
    return 'Counteroffer';
  }
  if (counterNum !== null && offerNum !== null && counterNum > offerNum) {
    return 'Counteroffer';
  }

  const negatedAccept =
    /\b(cannot accept|can't accept|unable to accept|won't accept|do not accept|not able to accept|no podemos aceptar)\b/i.test(
      lower
    );

  if (
    !negatedAccept &&
    /\b(we accept|accept your offer|i accept|deal|agreed|sounds good|works for us|works for me|let's proceed|send the article|send over the content|yes.*(?:ok|fine|works|deal)|aceptamos|de acuerdo|trato hecho)\b/i.test(
      lower
    )
  ) {
    return 'Accepted';
  }

  if (
    /\b(too low|way too low|much too low|best offer|best possible|better offer|better rate|higher rate|increase|can you do|negotiate|meet in the middle|closer to|minimum is|lowest i can|lowest we can|demasiado bajo|mejor oferta|subir)\b/i.test(
      lower
    )
  ) {
    return 'Too Low / Better Offer Requested';
  }

  if (
    negatedAccept ||
    classification === 'Declined' ||
    /\b(reject|not interested in|cannot do that|can't do that|no thanks|not possible at|rechazamos)\b/i.test(
      lower
    )
  ) {
    return 'Rejected Offer';
  }

  if (counterNum !== null) {
    return 'Counteroffer';
  }

  return 'Other';
}

function classifyEmailReplyDeterministically(
  input: ReplyClassificationInput
): ReplyClassificationResult {
  const combined = `${input.subject}\n${input.bodyText}`.trim();
  const lower = combined.toLowerCase();

  if (
    input.fromEmail.toLowerCase().includes('mailer-daemon') ||
    input.fromEmail.toLowerCase().includes('postmaster') ||
    /\b(delivery status notification|undeliverable|address not found|550\s+5\.|message not delivered|recipient address rejected|user unknown)\b/i.test(
      lower
    )
  ) {
    return {
      classification: 'Bounced',
      extractedPrice: '',
      extractedTerms: '',
      negotiationDecision: 'Other',
    };
  }

  if (
    /\b(out of office|automatic reply|auto-?reply|away from the office|on vacation|fuera de la oficina|respuesta automática|fuori ufficio)\b/i.test(
      lower
    )
  ) {
    return {
      classification: 'Out-of-Office',
      extractedPrice: '',
      extractedTerms: '',
      negotiationDecision: 'Other',
    };
  }

  const price = extractPriceToken(combined);
  if (
    !price &&
    /\b(not interested|no thanks|no thank you|do not accept guest posts|don't accept guest posts|stop emailing|unsubscribe|opt out|no aceptamos|no nos interesa|non accettiamo)\b/i.test(
      lower
    )
  ) {
    return {
      classification: 'Declined',
      extractedPrice: '',
      extractedTerms: '',
      negotiationDecision: input.negotiationContext
        ? detectNegotiationDecisionDeterministically(
            combined,
            'Declined',
            '',
            input.negotiationContext.offerSent,
            input.negotiationContext.stage
          )
        : undefined,
    };
  }

  if (price) {
    const terms: string[] = [];
    if (/do-?follow|dofollow/i.test(lower)) terms.push('Do-follow');
    if (/no-?follow|nofollow/i.test(lower)) terms.push('Nofollow');
    if (/paypal/i.test(lower)) terms.push('PayPal');
    if (/payoneer/i.test(lower)) terms.push('Payoneer');
    if (/wise/i.test(lower)) terms.push('Wise');
    if (/sponsored/i.test(lower)) terms.push('Sponsored tag');
    return {
      classification: 'Price Quoted',
      extractedPrice: price,
      extractedTerms: terms.join(', '),
      negotiationDecision: input.negotiationContext
        ? detectNegotiationDecisionDeterministically(
            combined,
            'Price Quoted',
            price,
            input.negotiationContext.offerSent,
            input.negotiationContext.stage
          )
        : undefined,
    };
  }

  return {
    classification: 'Interested',
    extractedPrice: '',
    extractedTerms: '',
    negotiationDecision: input.negotiationContext
      ? detectNegotiationDecisionDeterministically(
          combined,
          'Interested',
          '',
          input.negotiationContext.offerSent,
          input.negotiationContext.stage
        )
      : undefined,
  };
}

export async function classifyEmailReplyWithGemini(
  input: ReplyClassificationInput
): Promise<ReplyClassificationResult> {
  const fallback = classifyEmailReplyDeterministically(input);
  const ai = getAiClient();
  if (!ai) {
    return fallback;
  }

  const negInstructions = input.negotiationContext
    ? input.negotiationContext.stage === 3
      ? `\n4. negotiationDecision (Stage 3: we asked the publisher for their best discounted rate; original quote=${input.negotiationContext.quotedPrice}, previous Stage 2 offer=${input.negotiationContext.offerSent}):
   - "Counteroffer": Publisher states ANY discounted rate or price (copy it to extractedPrice). Do NOT mark "Accepted" if they state a new/discounted rate that still needs our approval.
   - "Accepted": ONLY if they explicitly agree to our prior Stage 2 offer (${input.negotiationContext.offerSent}) without requesting a different price.
   - "Too Low / Better Offer Requested": Publisher refuses to discount or asks for higher budget without quoting a workable discounted rate.
   - "Rejected Offer": Publisher declines negotiating further at discounted rates.
   - "Hard Declined": Publisher opts out completely or says they do not accept guest posts at all.
   - "Other": Out-of-Office, Bounced, or unclear.`
      : `\n4. negotiationDecision (we sent Stage ${input.negotiationContext.stage} offer of ${input.negotiationContext.offerSent} against original quote ${input.negotiationContext.quotedPrice}):
   - "Accepted": Publisher clearly accepts our offered price (${input.negotiationContext.offerSent}). Do NOT mark "Accepted" if they ask for a higher price.
   - "Counteroffer": Publisher proposes a specific counteroffer amount higher than ${input.negotiationContext.offerSent}.
   - "Too Low / Better Offer Requested": Publisher says the offer is too low, asks for our best possible offer, or asks to negotiate a better price.
   - "Rejected Offer": Publisher rejects the offered rate without opting out of guest posts altogether.
   - "Hard Declined": Publisher opts out completely or says they do not accept guest posts at all.
   - "Other": Out-of-Office, Bounced, or unclear.`
    : '';

  const systemInstruction = `You classify publisher email replies to guest-post outreach in English or Spanish.
CRITICAL RULES:
1. Classification must be one of: "Interested", "Declined", "Price Quoted", "Out-of-Office", "Bounced".
   - Use "Bounced" for delivery failure / mailer-daemon / address not found / 550 notices.
   - Use "Out-of-Office" for auto-responders / vacation replies.
   - Use "Price Quoted" if the publisher mentions a specific fee, rate, counteroffer, or price list (e.g. 80 EUR, $120, 150€).
   - Use "Interested" if they invite a proposal, accept an offer, or ask to negotiate without quoting a specific number.
   - Use "Declined" if they reject the offer, say no, or ask not to be contacted.
2. extractedPrice: ONLY copy the exact price/currency explicitly written in the reply (e.g., "€80", "$150", "100 EUR"). If no price is mentioned, return "".
3. extractedTerms: ONLY summarize explicit publishing terms mentioned in the reply (e.g., "Do-follow, 1 link, tagged sponsored, PayPal"). If none mentioned, return "".${negInstructions}`;

  try {
    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: `Domain: ${input.domainName}\nFrom: ${input.fromEmail}\nSubject: ${input.subject}${
        input.negotiationContext
          ? `\nNegotiation Context: Stage ${input.negotiationContext.stage}, Original Quote=${input.negotiationContext.quotedPrice}, Our Offer=${input.negotiationContext.offerSent}`
          : ''
      }\n\nEmail Body:\n${input.bodyText.slice(0, 6000)}`,
      config: {
        systemInstruction,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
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
              description: 'Explicitly stated publishing/payment terms or empty string.',
            },
            negotiationDecision: {
              type: Type.STRING,
              description:
                'Accepted | Counteroffer | Too Low / Better Offer Requested | Rejected Offer | Hard Declined | Other',
            },
          },
          required: ['classification', 'extractedPrice', 'extractedTerms'],
        },
      },
    });

    const parsed = JSON.parse((response.text ?? '{}').trim()) as Partial<ReplyClassificationResult>;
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
      : fallback.classification;

    let extractedPrice = (parsed.extractedPrice || '').trim();
    if (!extractedPrice && fallback.extractedPrice && classification !== 'Bounced' && classification !== 'Declined') {
      extractedPrice = fallback.extractedPrice;
      classification = 'Price Quoted';
    }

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
      : fallback.negotiationDecision;

    // Safeguard: never mark Accepted if a higher counteroffer (or any Stage 3 rate) was explicitly stated
    if (input.negotiationContext && extractedPrice) {
      const counterNum = parseSimplePriceNumber(extractedPrice);
      const offerNum = parseSimplePriceNumber(input.negotiationContext.offerSent);
      if (
        input.negotiationContext.stage === 3 &&
        counterNum !== null &&
        negotiationDecision !== 'Hard Declined'
      ) {
        negotiationDecision = 'Counteroffer';
      } else if (counterNum !== null && offerNum !== null && counterNum > offerNum) {
        negotiationDecision = 'Counteroffer';
      }
    }

    return {
      classification,
      extractedPrice,
      extractedTerms: (parsed.extractedTerms || '').trim() || fallback.extractedTerms,
      negotiationDecision,
    };
  } catch {
    return fallback;
  }
}
