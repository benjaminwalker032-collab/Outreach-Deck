export type ReplyCategory =
  | 'Interested'
  | 'Declined'
  | 'Price Quoted'
  | 'Out-of-Office'
  | 'Bounced';

export type NegotiationReplyDecision =
  | 'Accepted'
  | 'Counteroffer'
  | 'Too Low / Better Offer Requested'
  | 'Rejected Offer'
  | 'Hard Declined'
  | 'Other';

export interface DeterministicReplyClassification {
  classification: ReplyCategory;
  extractedPrice: string;
  extractedTerms: string;
  negotiationDecision?: NegotiationReplyDecision;
}

export interface CounterofferEvaluation {
  isClearGuestPostCounteroffer: boolean;
  hasUnrelatedPrices: boolean;
  isUnclearOffer: boolean;
  requiresAdditionalApproval: boolean;
  holdReason: string;
}

export function stripQuotedReplyText(bodyText: string): string {
  const lines = (bodyText || '').replace(/\r\n/g, '\n').split('\n');
  const kept: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('>')) continue;
    if (/^On .+wrote:\s*$/i.test(trimmed)) break;
    if (/^From:\s*.+@/i.test(trimmed) && kept.length > 0) break;
    if (/^-{2,}\s*Original Message\s*-{2,}/i.test(trimmed)) break;
    kept.push(line);
  }
  return kept.join('\n').trim() || (bodyText || '');
}

const UNRELATED_PRICE_REGEX =
  /\b(banner|sidebar|footer\s+link|homepage\s+link|site-?wide|social\s+(?:post|share|media)|newsletter|podcast|ad\s+slot|display\s+ad|monthly\s+fee|per\s+month|\/mo\b|subscription|package\s+of\s+\d+|for\s+\d+\s+(?:posts|articles|links))\b/i;

const RANGE_OR_MULTI_PRICE_REGEX =
  /(?:[$€£¥₹]\s*\d[\d.,]*\s*(?:-|–|to|or)\s*[$€£¥₹]?\s*\d[\d.,]*|\d[\d.,]*\s*(?:-|–|to)\s*\d[\d.,]*\s*(?:USD|EUR|GBP|[$€£¥₹]))/i;

const UNCLEAR_OFFER_REGEX =
  /\b(around|approx(?:imately)?|roughly|about\s+[$€£¥₹]?\s*\d|starting\s+(?:at|from)|starts?\s+at|from\s+[$€£¥₹]\s*\d|at\s+least\s+[$€£¥₹]?\s*\d|up\s+to\s+[$€£¥₹]?\s*\d|depends?\s+on|depending\s+on|varies|subject\s+to\s+review|not\s+sure|maybe|might\s+be|estimate|estimated|tbd|plus\s+tax|plus\s+vat|\+\s*vat|\+\s*fee|excluding\s+(?:paypal\s+)?fees?)\b/i;

const APPROVAL_CONDITIONS_REGEX =
  /\b(no-?follow|no\s+follow|no-?index|no\s+index|rel\s*=\s*["']?sponsored|rel\s*=\s*["']?ugc|sponsored\s+(?:tag|label|disclosure|notice)|marked\s+as\s+sponsored|tagged\s+(?:as\s+)?sponsored|labeled\s+(?:as\s+)?sponsored|labelled\s+(?:as\s+)?sponsored|upfront|in\s+advance|pay\s+first|payment\s+first|before\s+(?:publishing|publication|posting|we\s+publish|going\s+live)|prepay|pre-?payment|temporary\s+link|(?:[1-9]|10|11)\s*months?\s+(?:only|retention|live|duration)|crypto\s+only|bitcoin\s+only|usdt\s+only|wire\s+(?:transfer\s+)?only|bank\s+transfer\s+only|no\s+paypal|cannot\s+(?:use|accept)\s+paypal|can't\s+(?:use|accept)\s+paypal|no\s+payoneer|extra\s+(?:charge|fee)\s+for\s+(?:do-?follow|dofollow|paypal)|writing\s+fee\s+extra|if\s+(?:our\s+|my\s+|the\s+)?(?:manager|editor|editorial\s+team|team|admin|owner|client)\s+approves?|subject\s+to\s+(?:editorial\s+|manager\s+|team\s+)?approval|pending\s+(?:editorial\s+|manager\s+|team\s+)?approval|needs?\s+(?:editorial\s+|manager\s+|team\s+)?approval|only\s+if\s+approved)\b/i;

export function evaluateCounterofferForAutoAccept(params: {
  subject: string;
  bodyText: string;
  extractedPrice: string;
  extractedTerms?: string;
  classification: ReplyCategory;
  negotiationDecision?: NegotiationReplyDecision;
  knownOfferPrices?: string[];
}): CounterofferEvaluation {
  const {
    subject,
    bodyText,
    extractedPrice,
    extractedTerms = '',
    classification,
    negotiationDecision,
    knownOfferPrices = [],
  } = params;

  const cleanBody = stripQuotedReplyText(bodyText);
  const combined = `${subject}\n${cleanBody}`.trim();
  const termsAndText = `${combined}\n${extractedTerms}`.trim();

  if (
    classification === 'Bounced' ||
    classification === 'Out-of-Office' ||
    classification === 'Declined' ||
    negotiationDecision === 'Hard Declined' ||
    negotiationDecision === 'Rejected Offer'
  ) {
    return {
      isClearGuestPostCounteroffer: false,
      hasUnrelatedPrices: false,
      isUnclearOffer: false,
      requiresAdditionalApproval: false,
      holdReason: 'Reply is not an active counteroffer.',
    };
  }

  const numericPrice = parseSimplePriceNumber(extractedPrice);
  if (numericPrice === null || numericPrice <= 0) {
    return {
      isClearGuestPostCounteroffer: false,
      hasUnrelatedPrices: false,
      isUnclearOffer: true,
      requiresAdditionalApproval: false,
      holdReason: 'No clear numeric counteroffer price was found.',
    };
  }

  const hasUnrelatedPrices = UNRELATED_PRICE_REGEX.test(combined);
  let isUnclearOffer =
    RANGE_OR_MULTI_PRICE_REGEX.test(combined) || UNCLEAR_OFFER_REGEX.test(combined);

  if (!isUnclearOffer) {
    const knownNums = new Set(
      knownOfferPrices
        .map((p) => parseSimplePriceNumber(p))
        .filter((n): n is number => n !== null && n > 0)
    );
    const priceTokens =
      combined.match(
        /(?:[$€£¥₹]\s*\d[\d.,]*|\d[\d.,]*\s*(?:[$€£¥₹]|USD|EUR|GBP|CAD|AUD|CHF)\b|\b(?:USD|EUR|GBP|CAD|AUD|CHF)\s*\d[\d.,]*)/gi
      ) || [];
    const distinctNewPrices = new Set<number>();
    for (const tok of priceTokens) {
      const n = parseSimplePriceNumber(tok);
      if (n !== null && n > 0 && !knownNums.has(n)) {
        distinctNewPrices.add(n);
      }
    }
    if (distinctNewPrices.size > 1) {
      isUnclearOffer = true;
    }
  }

  const requiresAdditionalApproval = APPROVAL_CONDITIONS_REGEX.test(termsAndText);

  const reasons: string[] = [];
  if (hasUnrelatedPrices) {
    reasons.push('unrelated placement or package pricing detected');
  }
  if (isUnclearOffer) {
    reasons.push('unclear, approximate, range, or multi-price offer');
  }
  if (requiresAdditionalApproval) {
    reasons.push('additional approval conditions detected (e.g., link attribute, payment, or duration terms)');
  }

  return {
    isClearGuestPostCounteroffer: reasons.length === 0,
    hasUnrelatedPrices,
    isUnclearOffer,
    requiresAdditionalApproval,
    holdReason:
      reasons.length > 0
        ? `Manual review required: ${reasons.join('; ')}.`
        : '',
  };
}

export function extractPriceToken(text: string): string {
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

export function parseSimplePriceNumber(raw: string): number | null {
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

const HARD_DECLINE_REGEX =
  /\b(unsubscribe|opt out|stop emailing|remove my email|do not accept guest posts|don't accept guest posts|never accept|no aceptamos artículos)\b/i;

const NEGATED_ACCEPT_REGEX =
  /\b(cannot accept|can't accept|unable to accept|won't accept|do not accept|not able to accept|cannot do|can't do|unable to do|not possible|no podemos aceptar|no aceptamos)\b/i;

const ACCEPTANCE_PHRASE_REGEX =
  /\b(we accept|accept your offer|i accept|accepted|deal|agreed|i agree|we agree|sounds good|works for us|works for me|works fine|fine by us|fine by me|fine with us|fine with me|ok with|okay with|good with|go ahead|let'?s proceed|let'?s do it|we can do that|we can do|happy to proceed|ready to proceed|send the article|send over the article|send over the content|please send|confirm(?:ed)?|aceptamos|acepto|de acuerdo|trato hecho|vale|perfecto|está bien|podemos hacerlo)\b/i;

const SHORT_AFFIRMATIVE_REGEX =
  /^(?:yes|ok|okay|sure|fine|deal|agreed|si|sí|vale)[!.,\s]*$/i;

const TOO_LOW_OR_BETTER_OFFER_REGEX =
  /\b(too low|way too low|much too low|best offer|best possible|better offer|better rate|higher rate|increase|can you do|negotiate|meet in the middle|closer to|minimum is|lowest i can|lowest we can|demasiado bajo|mejor oferta|subir)\b/i;

const REJECTED_OFFER_REGEX =
  /\b(reject|not interested in|cannot do that|can't do that|no thanks|not possible at|rechazamos)\b/i;

export function detectNegotiationDecisionDeterministically(
  combined: string,
  classification: ReplyCategory,
  extractedPrice: string,
  offerSent?: string,
  stage?: 1 | 2 | 3
): NegotiationReplyDecision {
  if (classification === 'Bounced' || classification === 'Out-of-Office') {
    return 'Other';
  }
  const lower = (combined || '').toLowerCase();

  if (HARD_DECLINE_REGEX.test(lower)) {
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

  const negatedAccept = NEGATED_ACCEPT_REGEX.test(lower);
  const tooLow = TOO_LOW_OR_BETTER_OFFER_REGEX.test(lower);
  const rejected = REJECTED_OFFER_REGEX.test(lower);

  const hasExplicitAcceptance =
    !negatedAccept &&
    !tooLow &&
    !rejected &&
    (ACCEPTANCE_PHRASE_REGEX.test(lower) ||
      SHORT_AFFIRMATIVE_REGEX.test(lower.trim()));

  if (hasExplicitAcceptance) {
    return 'Accepted';
  }

  // If publisher replied to Stage 1 or Stage 2 stating a price <= our offer (e.g., "Yes, $20") without any rejection/too-low signal, treat as Accepted
  if (
    (stage === 1 || stage === 2) &&
    !negatedAccept &&
    !tooLow &&
    !rejected &&
    classification !== 'Declined' &&
    counterNum !== null &&
    offerNum !== null &&
    counterNum <= offerNum
  ) {
    return 'Accepted';
  }

  if (tooLow) {
    return 'Too Low / Better Offer Requested';
  }

  if (negatedAccept || classification === 'Declined' || rejected) {
    return 'Rejected Offer';
  }

  if (counterNum !== null) {
    return 'Counteroffer';
  }

  return 'Other';
}

export function applyStage1Or2AcceptanceSafeguard(params: {
  stage?: 1 | 2 | 3;
  negotiationDecision?: NegotiationReplyDecision;
  extractedPrice: string;
  offerSent?: string;
  combinedText: string;
  classification: ReplyCategory;
}): NegotiationReplyDecision | undefined {
  const {
    stage,
    negotiationDecision,
    extractedPrice,
    offerSent,
    combinedText,
    classification,
  } = params;

  if (!stage) return negotiationDecision;

  const counterNum = parseSimplePriceNumber(extractedPrice);
  const offerNum = parseSimplePriceNumber(offerSent || '');

  // Stage 3 never auto-accepts when a numeric rate was stated
  if (stage === 3 && counterNum !== null && negotiationDecision !== 'Hard Declined') {
    return 'Counteroffer';
  }
  // Any price higher than our offered price is a Counteroffer, never Accepted
  if (counterNum !== null && offerNum !== null && counterNum > offerNum) {
    return 'Counteroffer';
  }

  if (
    (stage === 1 || stage === 2) &&
    classification !== 'Bounced' &&
    classification !== 'Out-of-Office' &&
    classification !== 'Declined' &&
    negotiationDecision !== 'Hard Declined' &&
    negotiationDecision !== 'Rejected Offer'
  ) {
    const lower = (combinedText || '').toLowerCase();
    const hasBlocker =
      NEGATED_ACCEPT_REGEX.test(lower) ||
      TOO_LOW_OR_BETTER_OFFER_REGEX.test(lower) ||
      REJECTED_OFFER_REGEX.test(lower) ||
      HARD_DECLINE_REGEX.test(lower);

    if (!hasBlocker) {
      if (counterNum !== null && offerNum !== null && counterNum <= offerNum) {
        return 'Accepted';
      }
      if (
        (negotiationDecision === 'Other' || !negotiationDecision) &&
        (ACCEPTANCE_PHRASE_REGEX.test(lower) || SHORT_AFFIRMATIVE_REGEX.test(lower.trim()))
      ) {
        return 'Accepted';
      }
    }
  }

  return negotiationDecision;
}

export function classifyEmailReplyDeterministically(input: {
  fromEmail: string;
  subject: string;
  bodyText: string;
  negotiationContext?: {
    stage: 1 | 2 | 3;
    quotedPrice: string;
    offerSent: string;
  };
}): DeterministicReplyClassification {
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

const SUBSTANTIVE_QUESTION_REGEX =
  /\b(what\s+(?:niche|niches|topic|topics|url|site|website|client|content|anchor|anchors|link|links)|which\s+(?:niche|topic|url|client|website)|who\s+is\s+(?:the\s+)?client|can\s+you\s+(?:send|share)\s+(?:sample|the\s+article|the\s+topic|more\s+details|your\s+client)|are\s+(?:you|these)\s+(?:casino|gambling|cbd|crypto|adult)|do\s+you\s+accept\s+invoice|clarify|could\s+you\s+clarify|please\s+confirm\s+(?:if|whether))\b/i;

export interface UncertaintyCheckResult {
  isUncertain: boolean;
  hasQuestionsOrUnrelatedInfo: boolean;
  reason: string;
}

export function detectUncertainOrQuestionReply(params: {
  subject: string;
  bodyText: string;
  extractedPrice: string;
  extractedTerms?: string;
  classification: ReplyCategory;
  negotiationDecision?: NegotiationReplyDecision;
  knownOfferPrices?: string[];
}): UncertaintyCheckResult {
  const {
    subject,
    bodyText,
    extractedPrice,
    extractedTerms = '',
    classification,
    negotiationDecision,
    knownOfferPrices = [],
  } = params;

  if (classification === 'Out-of-Office' || classification === 'Bounced') {
    return { isUncertain: false, hasQuestionsOrUnrelatedInfo: false, reason: '' };
  }

  const cleanBody = stripQuotedReplyText(bodyText);
  const combined = `${subject}\n${cleanBody}`.trim();

  if (UNRELATED_PRICE_REGEX.test(combined)) {
    return {
      isUncertain: true,
      hasQuestionsOrUnrelatedInfo: true,
      reason: 'Reply references unrelated ad/package pricing (e.g. banner, sidebar, monthly fee) instead of a guest post.',
    };
  }

  if (APPROVAL_CONDITIONS_REGEX.test(`${combined}\n${extractedTerms}`)) {
    return {
      isUncertain: true,
      hasQuestionsOrUnrelatedInfo: true,
      reason: 'Reply includes non-standard conditions (e.g. nofollow, sponsored tag, upfront payment, short retention) requiring manual approval.',
    };
  }

  const hasSubstantiveQuestion = SUBSTANTIVE_QUESTION_REGEX.test(combined);
  if (
    hasSubstantiveQuestion &&
    negotiationDecision !== 'Accepted' &&
    negotiationDecision !== 'Hard Declined' &&
    negotiationDecision !== 'Rejected Offer' &&
    !extractedPrice
  ) {
    return {
      isUncertain: true,
      hasQuestionsOrUnrelatedInfo: true,
      reason: 'Webmaster asked clarifying questions about client, topics, or terms without a clear offer or acceptance.',
    };
  }

  if (extractedPrice) {
    const evalRes = evaluateCounterofferForAutoAccept({
      subject,
      bodyText,
      extractedPrice,
      extractedTerms,
      classification,
      negotiationDecision,
      knownOfferPrices,
    });
    if (evalRes.hasUnrelatedPrices || evalRes.requiresAdditionalApproval) {
      return {
        isUncertain: true,
        hasQuestionsOrUnrelatedInfo: true,
        reason: evalRes.holdReason,
      };
    }
    if (evalRes.isUnclearOffer && negotiationDecision !== 'Too Low / Better Offer Requested') {
      return {
        isUncertain: true,
        hasQuestionsOrUnrelatedInfo: false,
        reason: evalRes.holdReason,
      };
    }
  }

  if (
    negotiationDecision === 'Other' &&
    classification !== 'Declined' &&
    !TOO_LOW_OR_BETTER_OFFER_REGEX.test(combined) &&
    !REJECTED_OFFER_REGEX.test(combined)
  ) {
    return {
      isUncertain: true,
      hasQuestionsOrUnrelatedInfo: hasSubstantiveQuestion || combined.includes('?'),
      reason: 'Reply intent is unclear or ambiguous — manual user review required.',
    };
  }

  return { isUncertain: false, hasQuestionsOrUnrelatedInfo: false, reason: '' };
}

