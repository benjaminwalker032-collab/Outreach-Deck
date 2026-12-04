export interface NegotiationOfferResult {
  valid: boolean;
  originalQuote: string;
  numericQuote: number | null;
  numericOffer: number | null;
  formattedOffer: string;
  currency: string;
  usedMinimumFloor?: boolean;
}

export type Stage1OfferResult = NegotiationOfferResult;

export interface PricingConfig {
  stage1Percent: number;
  stage2Percent: number;
  stage1MinPrice: number;
  stage2Increment: number;
}

export const DEFAULT_PRICING_CONFIG: PricingConfig = {
  stage1Percent: 20,
  stage2Percent: 35,
  stage1MinPrice: 10,
  stage2Increment: 5,
};

export interface NegotiationTemplateOptions {
  templateSubject?: string;
  templateBody?: string;
  domainName?: string;
  siteName?: string;
  quotedPrice?: string;
  stage1Offer?: string;
  stage2Offer?: string;
  senderCompany?: string;
  senderEmail?: string;
}

export const DEFAULT_STAGE_TEMPLATES = {
  stage1Subject: 'Publishing Rate Negotiation',
  stage1Body: `Hi,

Thank you for sharing your publishing rates.

We're interested in establishing a long-term collaboration with your website. Would you be willing to offer this placement for {{offerPrice}}?

We regularly work with publishers and have clients across different industries. We would appreciate the opportunity to build a mutually beneficial, ongoing partnership.

Looking forward to hearing from you.

Best regards,
{{senderName}}`,
  stage2Subject: 'Long-Term Publishing Collaboration',
  stage2Body: `Hi,

I'm interested in adding your website to my publisher database and bringing you regular guest post orders.

I can offer {{offerPrice}} per post and look forward to building a lasting collaboration.

These rates would allow me to promote your website to my clients and potentially bring you recurring orders over time.

I look forward to hearing your best offer.

Best regards,
{{senderName}}`,
  stage3Subject: 'Long-Term Publishing Cooperation — Best Discounted Rate',
  stage3Body: `Hi,

Could you please offer me your best discounted rate for long-term cooperation?

These rates would allow me to promote your website to my clients and potentially bring you recurring orders over time.

I look forward to receiving your best offer.

Best regards,
{{senderName}}`,
  dealConfirmationSubject: 'Deal Confirmation — {{domain}}',
  dealConfirmationBody: `Hi,

We agree to the rate of {{dealPrice}} per post, including a do-follow backlink on your website, {{domain}}.

I'll send you my first article shortly, ensuring that it is relevant to your website and meets your editorial guidelines.

Payment will be made via PayPal or Payoneer once the article is published and you provide the live link.

Could you also please share a sample of a previously published guest post and an alternative contact method, such as WhatsApp, for easier communication?

Best regards,
{{senderName}}`,
} as const;

const CURRENCY_SYMBOLS = ['$', '€', '£', '¥', '₹'];
const CURRENCY_CODES = [
  'USD',
  'EUR',
  'GBP',
  'CAD',
  'AUD',
  'CHF',
  'PKR',
  'INR',
  'MXN',
  'BRL',
];

function parseNumericAmount(raw: string): number | null {
  if (!raw) return null;
  const tokenMatch = raw.match(/\d[\d.,]*/);
  if (!tokenMatch) return null;
  let numStr = tokenMatch[0];

  const hasDot = numStr.includes('.');
  const hasComma = numStr.includes(',');

  if (hasDot && hasComma) {
    if (numStr.lastIndexOf(',') > numStr.lastIndexOf('.')) {
      numStr = numStr.replace(/\./g, '').replace(',', '.');
    } else {
      numStr = numStr.replace(/,/g, '');
    }
  } else if (hasComma) {
    if (/^\d{1,3}(?:,\d{3})+$/.test(numStr)) {
      numStr = numStr.replace(/,/g, '');
    } else {
      numStr = numStr.replace(',', '.');
    }
  }

  const parsed = Number(numStr);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function detectCurrency(raw: string): { symbol: string; code: string } {
  const trimmed = (raw || '').trim();
  for (const sym of CURRENCY_SYMBOLS) {
    if (trimmed.includes(sym)) {
      return { symbol: sym, code: '' };
    }
  }
  const upper = trimmed.toUpperCase();
  for (const code of CURRENCY_CODES) {
    const regex = new RegExp(`(?:^|[^A-Z])${code}(?:$|[^A-Z])`);
    if (regex.test(upper)) {
      return { symbol: '', code };
    }
  }
  return { symbol: '$', code: '' };
}

function formatOfferCurrency(amount: number, symbol: string, code: string): string {
  const rounded = Math.round(amount * 100) / 100;
  const amountText =
    Math.abs(rounded - Math.round(rounded)) < 0.005
      ? String(Math.round(rounded))
      : rounded.toFixed(2);
  return symbol ? `${symbol}${amountText}` : `${amountText} ${code}`;
}

export function resolvePricingConfig(config?: Partial<PricingConfig>): PricingConfig {
  const s1Pct = Number(config?.stage1Percent);
  const s2Pct = Number(config?.stage2Percent);
  const minP = Number(config?.stage1MinPrice);
  const inc = Number(config?.stage2Increment);

  return {
    stage1Percent:
      Number.isFinite(s1Pct) && s1Pct > 0 && s1Pct <= 100
        ? s1Pct
        : DEFAULT_PRICING_CONFIG.stage1Percent,
    stage2Percent:
      Number.isFinite(s2Pct) && s2Pct > 0 && s2Pct <= 100
        ? s2Pct
        : DEFAULT_PRICING_CONFIG.stage2Percent,
    stage1MinPrice:
      Number.isFinite(minP) && minP >= 0 ? minP : DEFAULT_PRICING_CONFIG.stage1MinPrice,
    stage2Increment:
      Number.isFinite(inc) && inc >= 0 ? inc : DEFAULT_PRICING_CONFIG.stage2Increment,
  };
}

export function resolveWebsiteGreetingName(
  siteName?: string,
  domainName?: string
): string {
  const rawName = (siteName || '').replace(/\s+/g, ' ').trim();
  if (!rawName) return 'there';

  const normalizedName = rawName.toLowerCase();
  if (
    normalizedName === 'unknown' ||
    normalizedName === 'not found' ||
    normalizedName === 'n/a' ||
    normalizedName === 'na' ||
    normalizedName === 'none' ||
    normalizedName === '-'
  ) {
    return 'there';
  }

  const cleanDomain = (domainName || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/\/.*$/, '');
  const normalizedNameNoProto = normalizedName
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/\/.*$/, '');

  // Never use the raw domain string (e.g., outreachdesk.com) as the greeting name
  if (cleanDomain && normalizedNameNoProto === cleanDomain) {
    return 'there';
  }
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(rawName)) {
    return 'there';
  }

  return rawName;
}

export function calculateOfferPercentage(
  originalQuotedPrice: string,
  percentage: number
): NegotiationOfferResult {
  const originalQuote = (originalQuotedPrice || '').trim();
  const numericQuote = parseNumericAmount(originalQuote);
  if (numericQuote === null) {
    return {
      valid: false,
      originalQuote,
      numericQuote: null,
      numericOffer: null,
      formattedOffer: '',
      currency: '',
    };
  }

  const numericOffer = Math.round(numericQuote * percentage * 100) / 100;
  const { symbol, code } = detectCurrency(originalQuote);
  const formattedOffer = formatOfferCurrency(numericOffer, symbol, code);

  return {
    valid: true,
    originalQuote,
    numericQuote,
    numericOffer,
    formattedOffer,
    currency: symbol || code,
  };
}

export function calculateStage1Offer(
  quotedPrice: string,
  pricingConfig?: Partial<PricingConfig>
): NegotiationOfferResult {
  const originalQuote = (quotedPrice || '').trim();
  const numericQuote = parseNumericAmount(originalQuote);
  if (numericQuote === null) {
    return {
      valid: false,
      originalQuote,
      numericQuote: null,
      numericOffer: null,
      formattedOffer: '',
      currency: '',
    };
  }

  const cfg = resolvePricingConfig(pricingConfig);
  const rawStage1 = Math.round(numericQuote * (cfg.stage1Percent / 100) * 100) / 100;
  const usedMinimumFloor = rawStage1 < cfg.stage1MinPrice;
  const finalNumeric = usedMinimumFloor
    ? Math.round(cfg.stage1MinPrice * 100) / 100
    : rawStage1;

  const { symbol, code } = detectCurrency(originalQuote);
  return {
    valid: true,
    originalQuote,
    numericQuote,
    numericOffer: finalNumeric,
    formattedOffer: formatOfferCurrency(finalNumeric, symbol, code),
    currency: symbol || code,
    usedMinimumFloor,
  };
}

export function calculateStage2Offer(
  originalQuotedPrice: string,
  pricingConfig?: Partial<PricingConfig>
): NegotiationOfferResult {
  const originalQuote = (originalQuotedPrice || '').trim();
  const numericQuote = parseNumericAmount(originalQuote);
  if (numericQuote === null) {
    return {
      valid: false,
      originalQuote,
      numericQuote: null,
      numericOffer: null,
      formattedOffer: '',
      currency: '',
    };
  }

  const cfg = resolvePricingConfig(pricingConfig);
  const rawStage1 = Math.round(numericQuote * (cfg.stage1Percent / 100) * 100) / 100;
  const usedMinimumFloor = rawStage1 < cfg.stage1MinPrice;

  // If Stage 1 percentage falls below minimum default price, Stage 1 = min price and Stage 2 = Stage 1 + increment
  const finalNumeric = usedMinimumFloor
    ? Math.round((cfg.stage1MinPrice + cfg.stage2Increment) * 100) / 100
    : Math.round(numericQuote * (cfg.stage2Percent / 100) * 100) / 100;

  const { symbol, code } = detectCurrency(originalQuote);
  return {
    valid: true,
    originalQuote,
    numericQuote,
    numericOffer: finalNumeric,
    formattedOffer: formatOfferCurrency(finalNumeric, symbol, code),
    currency: symbol || code,
    usedMinimumFloor,
  };
}

function applyNegotiationPlaceholders(
  template: string,
  values: {
    offerPrice?: string;
    stage1Offer?: string;
    stage2Offer?: string;
    dealPrice?: string;
    quotedPrice?: string;
    domainName?: string;
    siteName?: string;
    senderName?: string;
    senderCompany?: string;
    senderEmail?: string;
  }
): string {
  const cleanDomain = (values.domainName || '').trim();
  const greetingName = resolveWebsiteGreetingName(values.siteName, cleanDomain);
  const displaySiteName =
    greetingName !== 'there' ? greetingName : cleanDomain || 'Editorial Team';
  const cleanSender = (values.senderName || 'Benjamin Walker').trim() || 'Benjamin Walker';

  return template
    .replace(/\{\{offerPrice\}\}/gi, values.offerPrice || values.dealPrice || '')
    .replace(/\{\{stage1Offer\}\}/gi, values.stage1Offer || values.offerPrice || '')
    .replace(/\{\{stage2Offer\}\}/gi, values.stage2Offer || values.offerPrice || '')
    .replace(/\{\{dealPrice\}\}/gi, values.dealPrice || values.offerPrice || '')
    .replace(/\{\{finalPrice\}\}/gi, values.dealPrice || values.offerPrice || '')
    .replace(/\{\{quotedPrice\}\}/gi, values.quotedPrice || '')
    .replace(/\{\{domain\}\}/gi, cleanDomain)
    .replace(/\[Domain Name\]/gi, cleanDomain)
    .replace(/\{\{websiteName\}\}/gi, displaySiteName)
    .replace(/\{\{siteName\}\}/gi, displaySiteName)
    .replace(/\{\{greetingName\}\}/gi, greetingName)
    .replace(/\{\{senderName\}\}/gi, cleanSender)
    .replace(/\{\{senderCompany\}\}/gi, values.senderCompany || 'Editorial Outreach Desk')
    .replace(/\{\{senderEmail\}\}/gi, values.senderEmail || '');
}

export function buildStage1NegotiationEmail(
  initialOffer: string,
  senderName = 'Benjamin Walker',
  threadSubject?: string,
  options?: NegotiationTemplateOptions
): { subject: string; body: string } {
  const rawSubject = options?.templateSubject?.trim() || DEFAULT_STAGE_TEMPLATES.stage1Subject;
  const rawBody = options?.templateBody?.trim() || DEFAULT_STAGE_TEMPLATES.stage1Body;
  const values = {
    offerPrice: initialOffer,
    stage1Offer: initialOffer,
    quotedPrice: options?.quotedPrice,
    domainName: options?.domainName,
    siteName: options?.siteName,
    senderName,
    senderCompany: options?.senderCompany,
    senderEmail: options?.senderEmail,
  };
  const fallbackSubject = applyNegotiationPlaceholders(rawSubject, values);
  const subject = formatThreadReplySubject(threadSubject, fallbackSubject);
  return {
    subject,
    body: applyNegotiationPlaceholders(rawBody, values),
  };
}

export function buildStage2NegotiationEmail(
  stage2Price: string,
  senderName = 'Benjamin Walker',
  threadSubject?: string,
  options?: NegotiationTemplateOptions
): { subject: string; body: string } {
  const rawSubject = options?.templateSubject?.trim() || DEFAULT_STAGE_TEMPLATES.stage2Subject;
  const rawBody = options?.templateBody?.trim() || DEFAULT_STAGE_TEMPLATES.stage2Body;
  const values = {
    offerPrice: stage2Price,
    stage2Offer: stage2Price,
    stage1Offer: options?.stage1Offer,
    quotedPrice: options?.quotedPrice,
    domainName: options?.domainName,
    siteName: options?.siteName,
    senderName,
    senderCompany: options?.senderCompany,
    senderEmail: options?.senderEmail,
  };
  const fallbackSubject = applyNegotiationPlaceholders(rawSubject, values);
  const subject = formatThreadReplySubject(threadSubject, fallbackSubject);
  return {
    subject,
    body: applyNegotiationPlaceholders(rawBody, values),
  };
}

export function buildStage3NegotiationEmail(
  senderName = 'Benjamin Walker',
  threadSubject?: string,
  options?: NegotiationTemplateOptions
): { subject: string; body: string } {
  const rawSubject = options?.templateSubject?.trim() || DEFAULT_STAGE_TEMPLATES.stage3Subject;
  const rawBody = options?.templateBody?.trim() || DEFAULT_STAGE_TEMPLATES.stage3Body;
  const values = {
    quotedPrice: options?.quotedPrice,
    stage1Offer: options?.stage1Offer,
    stage2Offer: options?.stage2Offer,
    domainName: options?.domainName,
    siteName: options?.siteName,
    senderName,
    senderCompany: options?.senderCompany,
    senderEmail: options?.senderEmail,
  };
  const fallbackSubject = applyNegotiationPlaceholders(rawSubject, values);
  const subject = formatThreadReplySubject(threadSubject, fallbackSubject);
  return {
    subject,
    body: applyNegotiationPlaceholders(rawBody, values),
  };
}

export function buildDealConfirmationEmail(
  dealPrice: string,
  domainName: string,
  senderName = 'Benjamin Walker',
  threadSubject?: string,
  options?: NegotiationTemplateOptions
): { subject: string; body: string } {
  const rawSubject =
    options?.templateSubject?.trim() || DEFAULT_STAGE_TEMPLATES.dealConfirmationSubject;
  const rawBody =
    options?.templateBody?.trim() || DEFAULT_STAGE_TEMPLATES.dealConfirmationBody;
  const values = {
    dealPrice,
    offerPrice: dealPrice,
    quotedPrice: options?.quotedPrice,
    stage1Offer: options?.stage1Offer,
    stage2Offer: options?.stage2Offer,
    domainName: options?.domainName || domainName,
    siteName: options?.siteName,
    senderName,
    senderCompany: options?.senderCompany,
    senderEmail: options?.senderEmail,
  };
  const fallbackSubject = applyNegotiationPlaceholders(rawSubject, values);
  const subject = formatThreadReplySubject(threadSubject, fallbackSubject);
  return {
    subject,
    body: applyNegotiationPlaceholders(rawBody, values),
  };
}

export function formatThreadReplySubject(
  originalSubject: string | undefined,
  fallbackSubject: string
): string {
  const clean = (originalSubject || '').replace(/[\r\n]+/g, ' ').trim();
  if (!clean) return fallbackSubject;
  return /^re:/i.test(clean) ? clean : `Re: ${clean}`;
}

export function parseNegotiationAmount(raw: string): number | null {
  return parseNumericAmount(raw);
}

export interface Stage3OfferEvaluation {
  valid: boolean;
  numericOriginal: number | null;
  numericRate: number | null;
  percentOfOriginal: number | null;
  discountPercent: number | null;
  isReasonable: boolean;
  summary: string;
}

export function evaluateStage3Offer(
  originalQuotedPrice: string,
  publisherRate: string,
  maxBudgetPercent = 60
): Stage3OfferEvaluation {
  const numericOriginal = parseNumericAmount(originalQuotedPrice);
  const numericRate = parseNumericAmount(publisherRate);
  if (numericRate === null) {
    return {
      valid: false,
      numericOriginal,
      numericRate: null,
      percentOfOriginal: null,
      discountPercent: null,
      isReasonable: false,
      summary: 'No numeric rate provided — manual review required.',
    };
  }
  if (numericOriginal === null || numericOriginal <= 0) {
    return {
      valid: true,
      numericOriginal: null,
      numericRate,
      percentOfOriginal: null,
      discountPercent: null,
      isReasonable: false,
      summary: `Quoted ${publisherRate} — review against budget before confirming.`,
    };
  }
  const percentOfOriginal = Math.round((numericRate / numericOriginal) * 100);
  const discountPercent = Math.round(100 - percentOfOriginal);
  const threshold = Math.max(20, Math.min(100, maxBudgetPercent || 60));
  const isReasonable = numericRate < numericOriginal && percentOfOriginal <= threshold;

  return {
    valid: true,
    numericOriginal,
    numericRate,
    percentOfOriginal,
    discountPercent,
    isReasonable,
    summary: isReasonable
      ? `${publisherRate} (${percentOfOriginal}% of ${originalQuotedPrice} quote, ${discountPercent}% discount — within ${threshold}% budget; ready for approval)`
      : `${publisherRate} (${percentOfOriginal}% of ${originalQuotedPrice} quote — exceeds ${threshold}% budget; manual review required)`,
  };
}

export interface Stage1CounterofferComparison {
  valid: boolean;
  counterAmount: number | null;
  stage2Amount: number | null;
  counterCurrency: string;
  stage2Currency: string;
  currencyMismatch: boolean;
  decision: 'accept_counteroffer' | 'proceed_to_stage2' | 'manual_review';
  reason: string;
}

function detectExplicitCurrencyTag(raw: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  for (const sym of CURRENCY_SYMBOLS) {
    if (trimmed.includes(sym)) {
      if (sym === '$') return 'USD';
      if (sym === '€') return 'EUR';
      if (sym === '£') return 'GBP';
      if (sym === '¥') return 'JPY';
      if (sym === '₹') return 'INR';
      return sym;
    }
  }
  const upper = trimmed.toUpperCase();
  for (const code of CURRENCY_CODES) {
    const regex = new RegExp(`(?:^|[^A-Z])${code}(?:$|[^A-Z])`);
    if (regex.test(upper)) {
      return code;
    }
  }
  return '';
}

export function compareCounterofferToStage2(
  counterofferPrice: string,
  stage2OfferPrice: string
): Stage1CounterofferComparison {
  const counterAmount = parseNumericAmount(counterofferPrice);
  const stage2Amount = parseNumericAmount(stage2OfferPrice);
  const counterCurrency = detectExplicitCurrencyTag(counterofferPrice);
  const stage2Currency = detectExplicitCurrencyTag(stage2OfferPrice);

  if (counterAmount === null || stage2Amount === null) {
    return {
      valid: false,
      counterAmount,
      stage2Amount,
      counterCurrency,
      stage2Currency,
      currencyMismatch: false,
      decision: 'manual_review',
      reason: 'Missing or invalid numeric counteroffer or Stage 2 price.',
    };
  }

  const currencyMismatch =
    Boolean(counterCurrency) &&
    Boolean(stage2Currency) &&
    counterCurrency !== stage2Currency;

  if (currencyMismatch) {
    return {
      valid: true,
      counterAmount,
      stage2Amount,
      counterCurrency,
      stage2Currency,
      currencyMismatch: true,
      decision: 'manual_review',
      reason: `Currency mismatch between counteroffer (${counterofferPrice}) and Stage 2 price (${stage2OfferPrice}) — manual review required.`,
    };
  }

  if (counterAmount < stage2Amount) {
    return {
      valid: true,
      counterAmount,
      stage2Amount,
      counterCurrency,
      stage2Currency,
      currencyMismatch: false,
      decision: 'accept_counteroffer',
      reason: `Counteroffer (${counterofferPrice}) is lower than Stage 2 offer (${stage2OfferPrice}).`,
    };
  }

  return {
    valid: true,
    counterAmount,
    stage2Amount,
    counterCurrency,
    stage2Currency,
    currencyMismatch: false,
    decision: 'proceed_to_stage2',
    reason: `Counteroffer (${counterofferPrice}) is equal to or higher than Stage 2 offer (${stage2OfferPrice}) — proceeding to Stage 2.`,
  };
}


