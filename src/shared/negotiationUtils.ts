export interface NegotiationOfferResult {
  valid: boolean;
  originalQuote: string;
  numericQuote: number | null;
  numericOffer: number | null;
  formattedOffer: string;
  currency: string;
}

export type Stage1OfferResult = NegotiationOfferResult;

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
  const amountText =
    Math.abs(numericOffer - Math.round(numericOffer)) < 0.005
      ? String(Math.round(numericOffer))
      : numericOffer.toFixed(2);

  const { symbol, code } = detectCurrency(originalQuote);
  const formattedOffer = symbol
    ? `${symbol}${amountText}`
    : `${amountText} ${code}`;

  return {
    valid: true,
    originalQuote,
    numericQuote,
    numericOffer,
    formattedOffer,
    currency: symbol || code,
  };
}

export function calculateStage1Offer(quotedPrice: string): NegotiationOfferResult {
  return calculateOfferPercentage(quotedPrice, 0.2);
}

export function calculateStage2Offer(
  originalQuotedPrice: string
): NegotiationOfferResult {
  // Always calculate Stage 2 at 35% of the publisher's ORIGINAL quoted price
  return calculateOfferPercentage(originalQuotedPrice, 0.35);
}

export function buildStage1NegotiationEmail(
  initialOffer: string,
  senderName = 'Benjamin Walker',
  threadSubject?: string
): { subject: string; body: string } {
  const cleanName = (senderName || 'Benjamin Walker').trim() || 'Benjamin Walker';
  const subject = formatThreadReplySubject(
    threadSubject,
    'Publishing Rate Negotiation'
  );
  return {
    subject,
    body: `Hi,

Thank you for sharing your publishing rates.

We're interested in establishing a long-term collaboration with your website. Would you be willing to offer this placement for ${initialOffer}?

We regularly work with publishers and have clients across different industries. We would appreciate the opportunity to build a mutually beneficial, ongoing partnership.

Looking forward to hearing from you.

Best regards,
${cleanName}`,
  };
}

export function buildStage2NegotiationEmail(
  stage2Price: string,
  senderName = 'Benjamin Walker',
  threadSubject?: string
): { subject: string; body: string } {
  const cleanName = (senderName || 'Benjamin Walker').trim() || 'Benjamin Walker';
  const subject = formatThreadReplySubject(
    threadSubject,
    'Long-Term Publishing Collaboration'
  );
  return {
    subject,
    body: `Hi,

I'm interested in adding your website to my publisher database and bringing you regular guest post orders.

I can offer ${stage2Price} per post and look forward to building a lasting collaboration.

These rates would allow me to promote your website to my clients and potentially bring you recurring orders over time.

I look forward to hearing your best offer.

Best regards,
${cleanName}`,
  };
}

export function buildStage3NegotiationEmail(
  senderName = 'Benjamin Walker',
  threadSubject?: string
): { subject: string; body: string } {
  const cleanName = (senderName || 'Benjamin Walker').trim() || 'Benjamin Walker';
  const subject = formatThreadReplySubject(
    threadSubject,
    'Long-Term Publishing Cooperation — Best Discounted Rate'
  );
  return {
    subject,
    body: `Hi,

Could you please offer me your best discounted rate for long-term cooperation?

These rates would allow me to promote your website to my clients and potentially bring you recurring orders over time.

I look forward to receiving your best offer.

Best regards,
${cleanName}`,
  };
}

export function buildDealConfirmationEmail(
  dealPrice: string,
  domainName: string,
  senderName = 'Benjamin Walker',
  threadSubject?: string
): { subject: string; body: string } {
  const cleanName = (senderName || 'Benjamin Walker').trim() || 'Benjamin Walker';
  const subject = formatThreadReplySubject(
    threadSubject,
    `Deal Confirmation — ${domainName}`
  );
  return {
    subject,
    body: `Hi,

We agree to the rate of ${dealPrice} per post, including a do-follow backlink on your website, ${domainName}.

I'll send you my first article shortly, ensuring that it is relevant to your website and meets your editorial guidelines.

Payment will be made via PayPal or Payoneer once the article is published and you provide the live link.

Could you also please share a sample of a previously published guest post and an alternative contact method, such as WhatsApp, for easier communication?

Best regards,
${cleanName}`,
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

