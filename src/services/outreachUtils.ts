import * as XLSX from 'xlsx';
import {
  extractNumericPrice,
  isValidOutreachEmail,
  normalizeWebsiteUrl,
} from '../shared/urlUtils.ts';
import {
  extractPKTDateFromStamp,
  formatPKTDateTime,
  getPKTToday,
} from '../shared/timezone.ts';
import {
  formatCategoriesString,
  getPrimaryCategory,
  getSiteCategories,
  isResearchCompleted,
  mergeCategories,
  parseCategories,
} from '../shared/researchCategories.ts';
import { normalizeCountryName } from '../shared/countryUtils.ts';
import {
  buildDealConfirmationEmail,
  buildStage1NegotiationEmail,
  buildStage2NegotiationEmail,
  buildStage3NegotiationEmail,
  calculateStage1Offer,
  calculateStage2Offer,
  compareCounterofferToStage2,
  DEFAULT_PRICING_CONFIG,
  DEFAULT_STAGE_TEMPLATES,
  formatThreadReplySubject,
  parseNegotiationAmount,
  resolveWebsiteGreetingName,
} from '../shared/negotiationUtils.ts';
import {
  detectUncertainOrQuestionReply,
  evaluateCounterofferForAutoAccept,
  parseSimplePriceNumber,
  type NegotiationReplyDecision,
  type ReplyCategory,
} from '../shared/replyClassifier.ts';
import { extractEmailAddress } from './gmailService.ts';
import {
  isBlankOrUnavailableValue,
  isFinalizedDealSite,
} from './googleSheets.ts';
import {
  FINAL_RESULTS_HEADERS,
  SHEET_MASTER_HEADERS,
  type ActivityLogEntry,
  type EmailHistoryEntry,
  type EmailHistoryStageLabel,
  type FinalReportData,
  type GmailReplyItem,
  type OriginalDataRow,
  type OutreachDraft,
  type OutreachSettings,
  type WebsiteRow,
} from '../shared/types.ts';

export const DEFAULT_INITIAL_TEMPLATE = {
  englishSubject: 'Guest Post Inquiry — {{domain}}',
  englishBody: `Hi {{greetingName}},

I’m interested in publishing guest posts on your website and establishing a long-term working relationship.

Could you please share your current publishing rates and guest post guidelines? My key requirements are:

1. Do-follow backlinks
2. Google-indexed content
3. Articles remain published for at least one year
4. Payment via PayPal or Payoneer

I look forward to hearing from you and exploring potential collaboration opportunities.

Best regards,
{{senderName}}`,
} as const;

export const DEFAULT_SETTINGS: OutreachSettings = {
  senderName: 'Benjamin Walker',
  senderCompany: 'Editorial Outreach Desk',
  senderWebsite: '',
  timeZone: 'Asia/Karachi',
  dailyResearchLimit: 100,
  dailyEmailLimit: 30,
  minDelayMinutes: 2,
  maxDelayMinutes: 6,
  requireFollowUpApproval: true,
  autoNegotiateStage1: false,
  autoNegotiateStage2: false,
  autoNegotiateStage3: false,
  autoDealConfirmation: false,
  maxNegotiationBudgetPercent: 60,
  stage1Percent: DEFAULT_PRICING_CONFIG.stage1Percent,
  stage2Percent: DEFAULT_PRICING_CONFIG.stage2Percent,
  stage1MinPrice: DEFAULT_PRICING_CONFIG.stage1MinPrice,
  stage2Increment: DEFAULT_PRICING_CONFIG.stage2Increment,
  bounceRateThresholdPercent: 5,
  outreachPaused: false,
  pauseReason: '',
  respectBusinessHours: true,
  gmailDraftName: 'Guest Post Collaboration Opportunity',
  englishSubject: DEFAULT_INITIAL_TEMPLATE.englishSubject,
  englishBody: DEFAULT_INITIAL_TEMPLATE.englishBody,
  ...DEFAULT_STAGE_TEMPLATES,
  geminiModel: 'gemini-4-hydrogen',
};

export function personalizeTemplate(
  template: string,
  site: WebsiteRow,
  settings: OutreachSettings,
  senderEmail: string
): string {
  const primaryCat = getPrimaryCategory(site);
  const cleanCategory =
    primaryCat && primaryCat !== 'Unknown' ? primaryCat : 'editorial';
  const greetingName = resolveWebsiteGreetingName(site.siteName, site.domainName);
  const displaySiteName =
    greetingName !== 'there' ? greetingName : site.domainName;
  return template
    .replace(/\{\{greetingName\}\}/gi, greetingName)
    .replace(/\{\{websiteName\}\}/gi, displaySiteName)
    .replace(/\{\{siteName\}\}/gi, displaySiteName)
    .replace(/\{\{domain\}\}/gi, site.domainName)
    .replace(/\[Domain Name\]/gi, site.domainName)
    .replace(/\[domain\]/gi, site.domainName)
    .replace(/\{\{websiteUrl\}\}/gi, site.websiteUrl)
    .replace(/\{\{category\}\}/gi, cleanCategory)
    .replace(/\{\{senderName\}\}/gi, settings.senderName || 'Benjamin Walker')
    .replace(/\{\{senderCompany\}\}/gi, settings.senderCompany || 'Editorial Outreach Desk')
    .replace(/\{\{senderEmail\}\}/gi, senderEmail || '');
}

export function computeDealStatus(site: WebsiteRow): string {
  const stage = site.negotiationStage || 'None';
  if (stage === 'Spreadsheet Archived' || site.spreadsheetVerifiedAtPKT) {
    return 'Spreadsheet Archived';
  }
  if (stage === 'Deal Confirmed' || site.dealConfirmedAtPKT) {
    return 'Deal Confirmed';
  }
  if (stage === 'Negotiation Rejected' || site.optedOut) {
    return 'Negotiation Rejected';
  }
  if (stage === 'Manual Review Required') {
    return 'Manual Review Required';
  }
  if (stage === 'Deal Confirmation Queued') {
    return 'Deal Confirmation Queued';
  }
  if (stage === 'Accepted') {
    return 'Accepted — Ready for Deal Confirmation';
  }
  if (stage === 'Counteroffer Received' || stage === 'Awaiting Final Approval') {
    return stage === 'Awaiting Final Approval'
      ? 'Deal Confirmed (Pending Confirmation Email)'
      : 'Counteroffer Received';
  }
  if (
    stage === 'Stage 3 — Best Rate Requested' ||
    stage === 'Stage 3 Sent'
  ) {
    return 'Stage 3 Sent';
  }
  if (
    stage.startsWith('Stage 2') ||
    stage === 'Stage 2 Sent'
  ) {
    return 'Stage 2 Sent';
  }
  if (
    stage.startsWith('Stage 1') ||
    stage === 'Stage 1 Sent'
  ) {
    return 'Stage 1 Sent';
  }
  if (stage === 'Awaiting Publisher Response') {
    return 'Awaiting Publisher Response';
  }
  if (site.emailStatus === 'Sent') {
    return site.replyStatus === 'No Reply'
      ? 'Initial Contact Sent'
      : site.publisherCounteroffer
        ? 'Counteroffer Received'
        : 'Awaiting Publisher Response';
  }
  return site.dealStatus || 'Not Started';
}

export function extractTemplateSignatureSnippet(templateBody?: string): string {
  if (!templateBody) return '';
  const stripped = templateBody
    .replace(/\{\{[^}]+\}\}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const sentences = stripped
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 22 && !/^(hi|hello|best regards|thank you)/i.test(s));
  return (sentences[0] || '').toLowerCase();
}

export function detectStageLabelFromEmail(
  direction: 'Outgoing' | 'Incoming',
  body: string,
  subject: string,
  settings?: Partial<OutreachSettings>
): EmailHistoryStageLabel {
  if (direction === 'Incoming') return 'Publisher Reply';
  const normBody = (body || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const lowerSubj = (subject || '').toLowerCase();

  const customDealSnippet = extractTemplateSignatureSnippet(settings?.dealConfirmationBody);
  const customS3Snippet = extractTemplateSignatureSnippet(settings?.stage3Body);
  const customS2Snippet = extractTemplateSignatureSnippet(settings?.stage2Body);
  const customS1Snippet = extractTemplateSignatureSnippet(settings?.stage1Body);

  if (
    normBody.includes('we agree to the rate of') ||
    lowerSubj.includes('deal confirmation') ||
    (customDealSnippet && normBody.includes(customDealSnippet))
  ) {
    return 'Deal Confirmation';
  }
  if (
    normBody.includes('best discounted rate for long-term cooperation') ||
    (customS3Snippet && normBody.includes(customS3Snippet))
  ) {
    return 'Stage 3 (Best Rate)';
  }
  if (
    normBody.includes('per post and look forward to building a lasting collaboration') ||
    (customS2Snippet && normBody.includes(customS2Snippet))
  ) {
    return 'Stage 2 (35%)';
  }
  if (
    normBody.includes('would you be willing to offer this placement for') ||
    (customS1Snippet && normBody.includes(customS1Snippet))
  ) {
    return 'Stage 1 (20%)';
  }
  if (lowerSubj.startsWith('re:') && normBody.includes('follow up')) {
    return 'Follow-Up #1';
  }
  return 'Initial Contact';
}

export function mergeEmailHistory(
  existing: EmailHistoryEntry[] | undefined,
  additions: EmailHistoryEntry[]
): EmailHistoryEntry[] {
  const map = new Map<string, EmailHistoryEntry>();
  const normBody = (b: string) => (b || '').replace(/\r\n/g, '\n').trim();
  const makeFallbackKey = (item: EmailHistoryEntry) =>
    `${item.direction}|${item.timestampPKT}|${normBody(item.body).slice(0, 100)}`;

  for (const item of existing || []) {
    map.set(item.id || makeFallbackKey(item), item);
  }
  for (const item of additions) {
    const idKey = item.id || makeFallbackKey(item);
    const itemNorm = normBody(item.body);
    const dupByContent = Array.from(map.values()).find(
      (prev) =>
        (Boolean(item.id) && prev.id === item.id) ||
        (prev.direction === item.direction &&
          normBody(prev.body) === itemNorm &&
          prev.timestampPKT === item.timestampPKT)
    );
    if (!dupByContent) {
      map.set(idKey, item);
    }
  }
  return Array.from(map.values()).sort((a, b) =>
    (a.timestampPKT || '').localeCompare(b.timestampPKT || '')
  );
}

export function buildFollowUpDraftText(
  site: WebsiteRow,
  followUpNumber: number,
  settings: OutreachSettings,
  senderEmail: string
): { subject: string; body: string } {
  const greetingName = resolveWebsiteGreetingName(site.siteName, site.domainName);
  return {
    subject: `Re: Guest Post Collaboration Opportunity — ${site.domainName}`,
    body:
      followUpNumber === 1
        ? `Hi ${greetingName},\n\nI wanted to follow up briefly on my earlier message regarding a guest post or sponsored article collaboration on ${site.domainName}.\n\nCould you let me know your rates and guidelines (do-follow link, Google-indexed, minimum 12 months live, PayPal or Payoneer)?\n\nThank you,\n${settings.senderName}\n${senderEmail}\nReply "Opt out" if you prefer not to receive future emails.`
        : `Hi ${greetingName},\n\nJust a final quick follow-up in case my previous inquiry about contributing a guest post on ${site.domainName} was missed.\n\nIf you are open to sponsored collaborations, please share your rates whenever convenient.\n\nBest regards,\n${settings.senderName}\n${senderEmail}\nReply "Opt out" if you prefer not to receive future emails.`,
  };
}

export function buildInterestedReplyDraftText(
  site: WebsiteRow | undefined,
  reply: GmailReplyItem,
  settings: OutreachSettings
): { subject: string; body: string } {
  const domain = site?.domainName || reply.domainName;
  const greetingName = resolveWebsiteGreetingName(site?.siteName, domain);
  const senderName = (settings.senderName || 'Benjamin Walker').trim() || 'Benjamin Walker';
  const subject = formatThreadReplySubject(
    reply.translatedSubjectEn || reply.subject || site?.originalEmailSubject,
    `Re: Guest Post Collaboration — ${domain}`
  );
  return {
    subject,
    body: `Hi ${greetingName},\n\nThank you for getting back to us regarding a collaboration on ${domain}.\n\nCould you please share your best publishing rate and editorial requirements (do-follow backlink, Google-indexed, minimum 12 months live, PayPal or Payoneer payment)?\n\nLooking forward to your reply.\n\nBest regards,\n${senderName}`,
  };
}

export function buildSuggestedInboxReplyDraft(
  reply: GmailReplyItem,
  site: WebsiteRow | undefined,
  settings: OutreachSettings,
  senderEmail: string
): OutreachDraft | null {
  if (
    site?.optedOut ||
    reply.classification === 'Declined' ||
    reply.classification === 'Bounced'
  ) {
    return null;
  }

  const stage = site?.negotiationStage || 'None';
  if (
    stage === 'Deal Confirmed' ||
    stage === 'Spreadsheet Archived' ||
    stage === 'Negotiation Rejected' ||
    stage === 'Finalized'
  ) {
    return null;
  }

  const replyToEmail =
    extractEmailAddress(reply.fromEmail) ||
    extractEmailAddress(site?.contactEmail || '') ||
    site?.contactEmail ||
    '';
  if (!replyToEmail) return null;

  const domainName = site?.domainName || reply.domainName;
  const threadId =
    reply.threadId || site?.replyThreadId || site?.gmailThreadId || undefined;
  const baseSubjectSource =
    reply.translatedSubjectEn || reply.subject || site?.originalEmailSubject;
  const nowPKT = formatPKTDateTime(new Date());

  // Manual Review Required / Uncertain replies never auto-advance or confirm deals
  if (reply.requiresManualReview || stage === 'Manual Review Required') {
    const replyText = buildInterestedReplyDraftText(site, reply, settings);
    return {
      id: `inbox-review-${reply.siteId}-${reply.messageId}`,
      siteId: reply.siteId,
      domainName,
      toEmail: replyToEmail,
      country: site?.country || 'Global',
      category: site?.category || 'General',
      language: 'en',
      subject: replyText.subject,
      body: replyText.body,
      isFollowUp: false,
      followUpNumber: 0,
      threadId,
      replyMessageId: reply.messageId,
      suggestionKind: 'reply',
      approvalStatus: 'Pending Approval',
      createdAtPKT: nowPKT,
    };
  }

  // 1. Deal Confirmation when publisher accepted Stage 1 / Stage 2 or has an agreed/counteroffer price ready
  const dealCandidatePrice = (
    site?.finalPrice ||
    (site?.negotiationOutcome === 'Accepted'
      ? site?.negotiationStage3Rate ||
        site?.publisherCounteroffer ||
        site?.negotiationStage2Offer ||
        site?.negotiationOffer ||
        ''
      : '')
  ).trim();
  const isReadyForDealConfirm =
    Boolean(dealCandidatePrice) &&
    parseNegotiationAmount(dealCandidatePrice) !== null &&
    (stage === 'Awaiting Final Approval' ||
      stage === 'Accepted' ||
      stage === 'Deal Confirmation Queued' ||
      site?.negotiationOutcome === 'Accepted');

  if (isReadyForDealConfirm) {
    const email = buildDealConfirmationEmail(
      dealCandidatePrice,
      domainName,
      settings.senderName,
      baseSubjectSource,
      {
        templateSubject: settings.dealConfirmationSubject,
        templateBody: settings.dealConfirmationBody,
        domainName,
        siteName: site?.siteName,
        quotedPrice: site?.quotedPrice,
        stage1Offer: site?.negotiationOffer,
        stage2Offer: site?.negotiationStage2Offer,
        senderCompany: settings.senderCompany,
        senderEmail,
      }
    );
    return {
      id: `inbox-s4-${reply.siteId}-${reply.messageId}`,
      siteId: reply.siteId,
      domainName,
      toEmail: replyToEmail,
      country: site?.country || 'Global',
      category: site?.category || 'General',
      language: 'en',
      subject: email.subject,
      body: email.body,
      isFollowUp: false,
      followUpNumber: 0,
      isNegotiation: true,
      negotiationStage: 4,
      negotiationOffer: dealCandidatePrice,
      dealPrice: dealCandidatePrice,
      threadId,
      replyMessageId: reply.messageId,
      suggestionKind: 'negotiation',
      approvalStatus: 'Pending Approval',
      createdAtPKT: nowPKT,
    };
  }

  // 2. Stage 3 (Best Discounted Rate)
  const isStage3Candidate =
    site &&
    !site.negotiationStage3SentAtPKT &&
    (stage === 'Open for Stage 3' ||
      stage === 'Stage 3 — Best Rate Queued' ||
      (Boolean(site.negotiationStage2SentAtPKT) &&
        (stage === 'Awaiting Publisher Response' || stage === 'Counteroffer Received')));
  if (isStage3Candidate) {
    const email = buildStage3NegotiationEmail(
      settings.senderName,
      baseSubjectSource,
      {
        templateSubject: settings.stage3Subject,
        templateBody: settings.stage3Body,
        domainName,
        siteName: site.siteName,
        quotedPrice: site.quotedPrice,
        stage1Offer: site.negotiationOffer,
        stage2Offer: site.negotiationStage2Offer,
        senderCompany: settings.senderCompany,
        senderEmail,
      }
    );
    return {
      id: `inbox-s3-${reply.siteId}-${reply.messageId}`,
      siteId: reply.siteId,
      domainName,
      toEmail: replyToEmail,
      country: site.country,
      category: site.category,
      language: 'en',
      subject: email.subject,
      body: email.body,
      isFollowUp: false,
      followUpNumber: 0,
      isNegotiation: true,
      negotiationStage: 3,
      negotiationOffer: 'Best Discounted Rate',
      threadId,
      replyMessageId: reply.messageId,
      suggestionKind: 'negotiation',
      approvalStatus: 'Pending Approval',
      createdAtPKT: nowPKT,
    };
  }

  // 3. Stage 2
  const effectiveQuote = (site?.quotedPrice || reply.extractedPrice || '').trim();
  const stage2Offer = calculateStage2Offer(effectiveQuote, settings);
  const isStage2Candidate =
    site &&
    !site.negotiationStage2SentAtPKT &&
    stage2Offer.valid &&
    (stage === 'Awaiting Publisher Response' ||
      stage === 'Counteroffer Received' ||
      stage === 'Stage 1 — Response Received' ||
      stage === 'Stage 2 — Second Offer Queued');
  if (isStage2Candidate) {
    const email = buildStage2NegotiationEmail(
      stage2Offer.formattedOffer,
      settings.senderName,
      baseSubjectSource,
      {
        templateSubject: settings.stage2Subject,
        templateBody: settings.stage2Body,
        domainName,
        siteName: site.siteName,
        quotedPrice: effectiveQuote,
        stage1Offer: site.negotiationOffer,
        senderCompany: settings.senderCompany,
        senderEmail,
      }
    );
    return {
      id: `inbox-s2-${reply.siteId}-${reply.messageId}`,
      siteId: reply.siteId,
      domainName,
      toEmail: replyToEmail,
      country: site.country,
      category: site.category,
      language: 'en',
      subject: email.subject,
      body: email.body,
      isFollowUp: false,
      followUpNumber: 0,
      isNegotiation: true,
      negotiationStage: 2,
      negotiationOffer: stage2Offer.formattedOffer,
      threadId,
      replyMessageId: reply.messageId,
      suggestionKind: 'negotiation',
      approvalStatus: 'Pending Approval',
      createdAtPKT: nowPKT,
    };
  }

  // 4. Stage 1
  const stage1Offer = calculateStage1Offer(effectiveQuote, settings);
  const isStage1Candidate =
    stage1Offer.valid &&
    (stage === 'None' ||
      stage === 'Initial Contact Sent' ||
      stage === 'Stage 1 — Initial Offer Queued');
  if (isStage1Candidate) {
    const email = buildStage1NegotiationEmail(
      stage1Offer.formattedOffer,
      settings.senderName,
      baseSubjectSource,
      {
        templateSubject: settings.stage1Subject,
        templateBody: settings.stage1Body,
        domainName,
        siteName: site?.siteName,
        quotedPrice: effectiveQuote,
        senderCompany: settings.senderCompany,
        senderEmail,
      }
    );
    return {
      id: `inbox-s1-${reply.siteId}-${reply.messageId}`,
      siteId: reply.siteId,
      domainName,
      toEmail: replyToEmail,
      country: site?.country || 'Global',
      category: site?.category || 'General',
      language: 'en',
      subject: email.subject,
      body: email.body,
      isFollowUp: false,
      followUpNumber: 0,
      isNegotiation: true,
      negotiationStage: 1,
      negotiationOffer: stage1Offer.formattedOffer,
      threadId,
      replyMessageId: reply.messageId,
      suggestionKind: 'negotiation',
      approvalStatus: 'Pending Approval',
      createdAtPKT: nowPKT,
    };
  }

  // 5. Out-of-Office -> Follow-up suggestion
  if (reply.classification === 'Out-of-Office' && site) {
    const nextFollowUpNum = Math.min(2, (site.followUpCount || 0) + 1);
    const text = buildFollowUpDraftText(
      site,
      nextFollowUpNum,
      settings,
      senderEmail
    );
    return {
      id: `inbox-ooo-${reply.siteId}-${reply.messageId}`,
      siteId: reply.siteId,
      domainName,
      toEmail: replyToEmail,
      country: site.country,
      category: site.category,
      language: 'en',
      subject: formatThreadReplySubject(baseSubjectSource, text.subject),
      body: text.body,
      isFollowUp: true,
      followUpNumber: nextFollowUpNum,
      threadId,
      replyMessageId: reply.messageId,
      suggestionKind: 'followup',
      approvalStatus: 'Pending Approval',
      createdAtPKT: nowPKT,
    };
  }

  // 6. Interested / general reply -> ask for rates & requirements
  const replyText = buildInterestedReplyDraftText(site, reply, settings);
  return {
    id: `inbox-reply-${reply.siteId}-${reply.messageId}`,
    siteId: reply.siteId,
    domainName,
    toEmail: replyToEmail,
    country: site?.country || 'Global',
    category: site?.category || 'General',
    language: 'en',
    subject: replyText.subject,
    body: replyText.body,
    isFollowUp: false,
    followUpNumber: 0,
    threadId,
    replyMessageId: reply.messageId,
    suggestionKind: 'reply',
    approvalStatus: 'Pending Approval',
    createdAtPKT: nowPKT,
  };
}

export type NegotiationTransitionAction =
  | 'queue_stage_1'
  | 'queue_stage_2'
  | 'queue_stage_3'
  | 'queue_deal_confirmation'
  | 'queue_reply_rates'
  | 'manual_review'
  | 'hard_declined'
  | 'none';

export interface NegotiationReplyTransitionResult {
  action: NegotiationTransitionAction;
  nextStage: WebsiteRow['negotiationStage'];
  nextOutcome?: WebsiteRow['negotiationOutcome'];
  finalPrice: string;
  stage1Offer: string;
  stage2Offer: string;
  stage3Rate?: string;
  publisherCounteroffer?: string;
  optedOut?: boolean;
  requiresManualReview: boolean;
  manualReviewReason: string;
  logMessage: string;
  remarkNote: string;
}

export function evaluateNegotiationReplyTransition(params: {
  respondingToStage: 0 | 1 | 2 | 3;
  site?: WebsiteRow;
  subject: string;
  bodyText: string;
  classification: ReplyCategory;
  negotiationDecision?: NegotiationReplyDecision;
  extractedPrice: string;
  extractedTerms?: string;
  receivedAtPKT: string;
  settings: OutreachSettings;
  modelCounterEligible?: boolean;
  modelCounterHoldReason?: string;
  modelRequiresManualReview?: boolean;
  modelManualReviewReason?: string;
  modelIsUncertain?: boolean;
}): NegotiationReplyTransitionResult {
  const {
    respondingToStage,
    site,
    subject,
    bodyText,
    classification,
    negotiationDecision,
    extractedPrice,
    extractedTerms = '',
    receivedAtPKT,
    settings,
    modelCounterEligible,
    modelCounterHoldReason,
    modelRequiresManualReview,
    modelManualReviewReason,
    modelIsUncertain,
  } = params;

  const existingQuote = site?.quotedPrice || '';
  const effectiveQuote =
    respondingToStage === 0 ? extractedPrice || existingQuote : existingQuote;
  const stage1Calc = calculateStage1Offer(effectiveQuote, settings);
  const stage2Calc = calculateStage2Offer(effectiveQuote, settings);

  const stage1Offer =
    site?.negotiationOffer || (stage1Calc.valid ? stage1Calc.formattedOffer : '');
  const stage2Offer =
    site?.negotiationStage2Offer || (stage2Calc.valid ? stage2Calc.formattedOffer : '');

  if (classification === 'Out-of-Office' || classification === 'Bounced') {
    return {
      action: 'none',
      nextStage: site?.negotiationStage || 'None',
      nextOutcome: site?.negotiationOutcome,
      finalPrice: site?.finalPrice || '',
      stage1Offer,
      stage2Offer,
      requiresManualReview: false,
      manualReviewReason: '',
      logMessage: `${classification} reply received on ${receivedAtPKT}.`,
      remarkNote:
        classification === 'Out-of-Office'
          ? 'Out-of-Office auto-reply received'
          : 'Email delivery bounced',
    };
  }

  const counterEval = evaluateCounterofferForAutoAccept({
    subject,
    bodyText,
    extractedPrice,
    extractedTerms,
    classification,
    negotiationDecision,
    knownOfferPrices: [existingQuote, stage1Offer, stage2Offer].filter(Boolean),
  });
  const uncertaintyCheck = detectUncertainOrQuestionReply({
    subject,
    bodyText,
    extractedPrice,
    extractedTerms,
    classification,
    negotiationDecision,
    knownOfferPrices: [existingQuote, stage1Offer, stage2Offer].filter(Boolean),
  });

  const isClearCounteroffer =
    Boolean(extractedPrice) &&
    counterEval.isClearGuestPostCounteroffer &&
    (modelCounterEligible ?? true) &&
    !uncertaintyCheck.hasQuestionsOrUnrelatedInfo;

  // Hard Decline (opted out / never accept guest posts)
  if (negotiationDecision === 'Hard Declined') {
    return {
      action: 'hard_declined',
      nextStage: 'Negotiation Rejected',
      nextOutcome: 'Negotiation Rejected',
      finalPrice: '',
      stage1Offer,
      stage2Offer,
      optedOut: true,
      requiresManualReview: false,
      manualReviewReason: '',
      logMessage: `Publisher declined guest posts / opted out (${receivedAtPKT}).`,
      remarkNote: `Publisher declined guest posts (${receivedAtPKT})`,
    };
  }

  // Initial Outreach reply (before Stage 1 was sent)
  if (respondingToStage === 0) {
    if (classification === 'Declined') {
      return {
        action: 'hard_declined',
        nextStage: 'Negotiation Rejected',
        nextOutcome: 'Negotiation Rejected',
        finalPrice: '',
        stage1Offer,
        stage2Offer,
        optedOut: true,
        requiresManualReview: false,
        manualReviewReason: '',
        logMessage: `Publisher declined initial outreach (${receivedAtPKT}).`,
        remarkNote: `Publisher declined outreach (${receivedAtPKT})`,
      };
    }

    if (
      uncertaintyCheck.hasQuestionsOrUnrelatedInfo ||
      (modelRequiresManualReview && !stage1Calc.valid) ||
      (extractedPrice && !counterEval.isClearGuestPostCounteroffer)
    ) {
      const reason =
        uncertaintyCheck.reason ||
        counterEval.holdReason ||
        modelManualReviewReason ||
        'Reply includes questions, unrelated pricing, or conditions requiring manual review.';
      return {
        action: 'manual_review',
        nextStage: 'Manual Review Required',
        nextOutcome: 'Manual Review Required',
        finalPrice: '',
        stage1Offer,
        stage2Offer,
        publisherCounteroffer: extractedPrice || site?.publisherCounteroffer,
        requiresManualReview: true,
        manualReviewReason: reason,
        logMessage: `Initial reply flagged for manual review: ${reason}`,
        remarkNote: `Manual review required: ${reason}`,
      };
    }

    if (stage1Calc.valid && (classification === 'Price Quoted' || Boolean(extractedPrice))) {
      return {
        action: 'queue_stage_1',
        nextStage: 'Stage 1 — Initial Offer Queued',
        nextOutcome: 'In Progress',
        finalPrice: '',
        stage1Offer,
        stage2Offer,
        requiresManualReview: false,
        manualReviewReason: '',
        logMessage: `Publisher quoted ${effectiveQuote}. Prepared Stage 1 offer (${stage1Offer}) for user review.`,
        remarkNote: `Quote ${effectiveQuote} received — Stage 1 (${stage1Offer}) queued for approval`,
      };
    }

    if (modelIsUncertain && classification === 'Interested' && bodyText.includes('?')) {
      const reason =
        modelManualReviewReason ||
        'Publisher asked questions without quoting a rate — review and customize reply.';
      return {
        action: 'manual_review',
        nextStage: 'Manual Review Required',
        nextOutcome: 'Manual Review Required',
        finalPrice: '',
        stage1Offer,
        stage2Offer,
        requiresManualReview: true,
        manualReviewReason: reason,
        logMessage: `Reply needs review before responding: ${reason}`,
        remarkNote: `Manual review required: ${reason}`,
      };
    }

    return {
      action: 'queue_reply_rates',
      nextStage: site?.negotiationStage || 'None',
      nextOutcome: 'In Progress',
      finalPrice: '',
      stage1Offer,
      stage2Offer,
      requiresManualReview: false,
      manualReviewReason: '',
      logMessage: `Publisher showed interest without quoting a rate. Prepared rate inquiry reply for user review.`,
      remarkNote: `Interested reply received — suggested reply queued for approval`,
    };
  }

  // Stage 1 Reply Workflow
  if (respondingToStage === 1) {
    if (uncertaintyCheck.hasQuestionsOrUnrelatedInfo) {
      const reason =
        uncertaintyCheck.reason ||
        counterEval.holdReason ||
        modelManualReviewReason ||
        'Unclear response or conditions require manual review.';
      return {
        action: 'manual_review',
        nextStage: 'Manual Review Required',
        nextOutcome: 'Manual Review Required',
        finalPrice: '',
        stage1Offer,
        stage2Offer,
        publisherCounteroffer: extractedPrice || site?.publisherCounteroffer,
        requiresManualReview: true,
        manualReviewReason: reason,
        logMessage: `Held Stage 1 reply for manual review: ${reason}`,
        remarkNote: `Stage 1 reply held: ${reason}`,
      };
    }

    // 1a. Accepts Stage 1 -> Deal Confirmation
    if (negotiationDecision === 'Accepted') {
      const extractedNum = parseSimplePriceNumber(extractedPrice);
      const stage1Num = parseSimplePriceNumber(stage1Offer);
      const agreedPrice =
        extractedPrice &&
        extractedNum !== null &&
        stage1Num !== null &&
        extractedNum < stage1Num
          ? extractedPrice
          : stage1Offer || extractedPrice;

      return {
        action: 'queue_deal_confirmation',
        nextStage: 'Deal Confirmation Queued',
        nextOutcome: 'Accepted',
        finalPrice: agreedPrice,
        stage1Offer,
        stage2Offer,
        requiresManualReview: false,
        manualReviewReason: '',
        logMessage: `Publisher accepted Stage 1 offer (${agreedPrice}). Prepared Deal Confirmation draft for user approval.`,
        remarkNote: `Stage 1 accepted (${agreedPrice}) on ${receivedAtPKT} — Deal Confirmation queued for approval`,
      };
    }

    // 1b. Counteroffer after Stage 1 -> compare with Stage 2 price
    if (
      extractedPrice &&
      (negotiationDecision === 'Counteroffer' || classification === 'Price Quoted')
    ) {
      if (!isClearCounteroffer) {
        const reason =
          counterEval.holdReason ||
          modelCounterHoldReason ||
          modelManualReviewReason ||
          'Counteroffer is unclear or requires manual approval.';
        return {
          action: 'manual_review',
          nextStage: 'Manual Review Required',
          nextOutcome: 'Manual Review Required',
          finalPrice: '',
          stage1Offer,
          stage2Offer,
          publisherCounteroffer: extractedPrice,
          requiresManualReview: true,
          manualReviewReason: reason,
          logMessage: `Held Stage 1 counteroffer (${extractedPrice}) for manual review: ${reason}`,
          remarkNote: `Counteroffer (${extractedPrice}) held: ${reason}`,
        };
      }

      const cmp = compareCounterofferToStage2(extractedPrice, stage2Offer);
      if (cmp.decision === 'accept_counteroffer') {
        return {
          action: 'queue_deal_confirmation',
          nextStage: 'Deal Confirmation Queued',
          nextOutcome: 'Accepted',
          finalPrice: extractedPrice,
          stage1Offer,
          stage2Offer,
          publisherCounteroffer: extractedPrice,
          requiresManualReview: false,
          manualReviewReason: '',
          logMessage: `Accepted Stage 1 counteroffer (${extractedPrice} < Stage 2 ${stage2Offer}). Preserved Stage 1 (${stage1Offer}) & Stage 2 (${stage2Offer}) and prepared Deal Confirmation for user approval.`,
          remarkNote: `Counteroffer accepted (${extractedPrice} < Stage 2 ${stage2Offer}); Stage 1 & Stage 2 preserved — Deal Confirmation queued`,
        };
      }

      if (cmp.decision === 'proceed_to_stage2') {
        return {
          action: 'queue_stage_2',
          nextStage: 'Stage 2 — Second Offer Queued',
          nextOutcome: 'In Progress',
          finalPrice: '',
          stage1Offer,
          stage2Offer,
          publisherCounteroffer: extractedPrice,
          requiresManualReview: false,
          manualReviewReason: '',
          logMessage: `Counteroffer (${extractedPrice}) >= Stage 2 (${stage2Offer}). Prepared Stage 2 offer (${stage2Offer}) for user approval.`,
          remarkNote: `Counteroffer (${extractedPrice}) >= Stage 2 (${stage2Offer}) — Stage 2 (${stage2Offer}) queued for approval`,
        };
      }

      return {
        action: 'manual_review',
        nextStage: 'Manual Review Required',
        nextOutcome: 'Manual Review Required',
        finalPrice: '',
        stage1Offer,
        stage2Offer,
        publisherCounteroffer: extractedPrice,
        requiresManualReview: true,
        manualReviewReason: cmp.reason,
        logMessage: `Stage 1 counteroffer comparison requires review: ${cmp.reason}`,
        remarkNote: `Manual review required: ${cmp.reason}`,
      };
    }

    // 1c. Rejects Stage 1 / Too Low / Better Offer Requested -> Move to Stage 2
    if (
      negotiationDecision === 'Rejected Offer' ||
      negotiationDecision === 'Too Low / Better Offer Requested' ||
      classification === 'Declined'
    ) {
      return {
        action: 'queue_stage_2',
        nextStage: 'Stage 2 — Second Offer Queued',
        nextOutcome: 'In Progress',
        finalPrice: '',
        stage1Offer,
        stage2Offer,
        requiresManualReview: false,
        manualReviewReason: '',
        logMessage: `Stage 1 rejected or rate too low (${negotiationDecision || classification}). Prepared Stage 2 offer (${stage2Offer}) for user approval.`,
        remarkNote: `Stage 1 rejected — Stage 2 (${stage2Offer}) queued for approval`,
      };
    }

    // 1d. Uncertain / Other -> Manual Review Required
    const reason =
      modelManualReviewReason ||
      uncertaintyCheck.reason ||
      'Webmaster reply after Stage 1 is unclear — manual review required.';
    return {
      action: 'manual_review',
      nextStage: 'Manual Review Required',
      nextOutcome: 'Manual Review Required',
      finalPrice: '',
      stage1Offer,
      stage2Offer,
      requiresManualReview: true,
      manualReviewReason: reason,
      logMessage: `Stage 1 reply requires manual review: ${reason}`,
      remarkNote: `Manual review required: ${reason}`,
    };
  }

  // Stage 2 Reply Workflow
  if (respondingToStage === 2) {
    if (uncertaintyCheck.hasQuestionsOrUnrelatedInfo) {
      const reason =
        uncertaintyCheck.reason ||
        counterEval.holdReason ||
        modelManualReviewReason ||
        'Unclear response or conditions require manual review.';
      return {
        action: 'manual_review',
        nextStage: 'Manual Review Required',
        nextOutcome: 'Manual Review Required',
        finalPrice: '',
        stage1Offer,
        stage2Offer,
        publisherCounteroffer: extractedPrice || site?.publisherCounteroffer,
        requiresManualReview: true,
        manualReviewReason: reason,
        logMessage: `Held Stage 2 reply for manual review: ${reason}`,
        remarkNote: `Stage 2 reply held: ${reason}`,
      };
    }

    // 2a. Accepts Stage 2 -> Deal Confirmation
    if (negotiationDecision === 'Accepted') {
      const extractedNum = parseSimplePriceNumber(extractedPrice);
      const stage2Num = parseSimplePriceNumber(stage2Offer);
      const agreedPrice =
        extractedPrice &&
        extractedNum !== null &&
        stage2Num !== null &&
        extractedNum < stage2Num
          ? extractedPrice
          : stage2Offer || extractedPrice;

      return {
        action: 'queue_deal_confirmation',
        nextStage: 'Deal Confirmation Queued',
        nextOutcome: 'Accepted',
        finalPrice: agreedPrice,
        stage1Offer,
        stage2Offer,
        requiresManualReview: false,
        manualReviewReason: '',
        logMessage: `Publisher accepted Stage 2 offer (${agreedPrice}). Prepared Deal Confirmation draft for user approval.`,
        remarkNote: `Stage 2 accepted (${agreedPrice}) on ${receivedAtPKT} — Deal Confirmation queued for approval`,
      };
    }

    // 2b. Counteroffer after Stage 2
    if (
      extractedPrice &&
      (negotiationDecision === 'Counteroffer' || classification === 'Price Quoted')
    ) {
      if (isClearCounteroffer) {
        return {
          action: 'queue_deal_confirmation',
          nextStage: 'Deal Confirmation Queued',
          nextOutcome: 'Accepted',
          finalPrice: extractedPrice,
          stage1Offer,
          stage2Offer,
          publisherCounteroffer: extractedPrice,
          requiresManualReview: false,
          manualReviewReason: '',
          logMessage: `Accepted clear Stage 2 counteroffer (${extractedPrice}). Preserved Stage 1 (${stage1Offer}) & Stage 2 (${stage2Offer}) and prepared Deal Confirmation for user approval.`,
          remarkNote: `Clear Stage 2 counteroffer accepted (${extractedPrice}) — Deal Confirmation queued for approval`,
        };
      }

      // If no clear counteroffer (unclear/range price without unrelated-ad/condition blockers), move to Stage 3
      if (!counterEval.hasUnrelatedPrices && !counterEval.requiresAdditionalApproval) {
        return {
          action: 'queue_stage_3',
          nextStage: 'Stage 3 — Best Rate Queued',
          nextOutcome: 'Open for Stage 3',
          finalPrice: '',
          stage1Offer,
          stage2Offer,
          publisherCounteroffer: extractedPrice,
          requiresManualReview: false,
          manualReviewReason: '',
          logMessage: `No clear counteroffer received after Stage 2 (${counterEval.holdReason || 'unclear amount'}). Prepared Stage 3 best discounted rate request for user approval.`,
          remarkNote: `Unclear Stage 2 counteroffer — Stage 3 best rate request queued for approval`,
        };
      }

      const reason =
        counterEval.holdReason ||
        modelCounterHoldReason ||
        'Manual review required before accepting Stage 2 counteroffer.';
      return {
        action: 'manual_review',
        nextStage: 'Manual Review Required',
        nextOutcome: 'Manual Review Required',
        finalPrice: '',
        stage1Offer,
        stage2Offer,
        publisherCounteroffer: extractedPrice,
        requiresManualReview: true,
        manualReviewReason: reason,
        logMessage: `Held Stage 2 counteroffer for manual review: ${reason}`,
        remarkNote: `Stage 2 counteroffer held: ${reason}`,
      };
    }

    // 2c. Rejects Stage 2 or asks for better price -> Move to Stage 3
    if (
      negotiationDecision === 'Rejected Offer' ||
      negotiationDecision === 'Too Low / Better Offer Requested' ||
      classification === 'Declined'
    ) {
      return {
        action: 'queue_stage_3',
        nextStage: 'Stage 3 — Best Rate Queued',
        nextOutcome: 'Open for Stage 3',
        finalPrice: '',
        stage1Offer,
        stage2Offer,
        requiresManualReview: false,
        manualReviewReason: '',
        logMessage: `Stage 2 unsuccessful (${negotiationDecision || classification}). Prepared Stage 3 best discounted rate request for user approval.`,
        remarkNote: `Stage 2 rejected / better rate needed — Stage 3 queued for approval`,
      };
    }

    const reason =
      modelManualReviewReason ||
      uncertaintyCheck.reason ||
      'Webmaster reply after Stage 2 is unclear — manual review required.';
    return {
      action: 'manual_review',
      nextStage: 'Manual Review Required',
      nextOutcome: 'Manual Review Required',
      finalPrice: '',
      stage1Offer,
      stage2Offer,
      requiresManualReview: true,
      manualReviewReason: reason,
      logMessage: `Stage 2 reply requires manual review: ${reason}`,
      remarkNote: `Manual review required: ${reason}`,
    };
  }

  // Stage 3 Reply Workflow
  if (uncertaintyCheck.hasQuestionsOrUnrelatedInfo) {
    const reason =
      uncertaintyCheck.reason ||
      counterEval.holdReason ||
      modelManualReviewReason ||
      'Stage 3 reply contains questions or conditions requiring manual review.';
    return {
      action: 'manual_review',
      nextStage: 'Manual Review Required',
      nextOutcome: 'Manual Review Required',
      finalPrice: '',
      stage1Offer,
      stage2Offer,
      stage3Rate: extractedPrice || site?.negotiationStage3Rate,
      publisherCounteroffer: extractedPrice || site?.publisherCounteroffer,
      requiresManualReview: true,
      manualReviewReason: reason,
      logMessage: `Held Stage 3 reply for manual review: ${reason}`,
      remarkNote: `Stage 3 reply held: ${reason}`,
    };
  }

  if (negotiationDecision === 'Accepted' && !extractedPrice && stage2Offer) {
    return {
      action: 'queue_deal_confirmation',
      nextStage: 'Deal Confirmation Queued',
      nextOutcome: 'Accepted',
      finalPrice: stage2Offer,
      stage1Offer,
      stage2Offer,
      requiresManualReview: false,
      manualReviewReason: '',
      logMessage: `Publisher agreed to prior rate (${stage2Offer}) in Stage 3 reply. Prepared Deal Confirmation for user approval.`,
      remarkNote: `Publisher accepted ${stage2Offer} in Stage 3 — Deal Confirmation queued for approval`,
    };
  }

  if (extractedPrice) {
    if (isClearCounteroffer) {
      return {
        action: 'queue_deal_confirmation',
        nextStage: 'Deal Confirmation Queued',
        nextOutcome: 'Accepted',
        finalPrice: extractedPrice,
        stage1Offer,
        stage2Offer,
        stage3Rate: extractedPrice,
        publisherCounteroffer: extractedPrice,
        requiresManualReview: false,
        manualReviewReason: '',
        logMessage: `Publisher proposed clear final rate (${extractedPrice}) in Stage 3. Prepared Deal Confirmation draft for user approval.`,
        remarkNote: `Stage 3 discounted rate (${extractedPrice}) agreed — Deal Confirmation queued for approval`,
      };
    }
    const reason =
      counterEval.holdReason ||
      modelCounterHoldReason ||
      'Stage 3 rate requires manual review before Deal Confirmation.';
    return {
      action: 'manual_review',
      nextStage: 'Manual Review Required',
      nextOutcome: 'Manual Review Required',
      finalPrice: '',
      stage1Offer,
      stage2Offer,
      stage3Rate: extractedPrice,
      publisherCounteroffer: extractedPrice,
      requiresManualReview: true,
      manualReviewReason: reason,
      logMessage: `Held Stage 3 offer (${extractedPrice}) for manual review: ${reason}`,
      remarkNote: `Stage 3 offer (${extractedPrice}) held: ${reason}`,
    };
  }

  const fallbackReason =
    modelManualReviewReason ||
    uncertaintyCheck.reason ||
    'Stage 3 reply does not state a clear agreed price — manual review required.';
  return {
    action: 'manual_review',
    nextStage: 'Manual Review Required',
    nextOutcome: 'Manual Review Required',
    finalPrice: '',
    stage1Offer,
    stage2Offer,
    requiresManualReview: true,
    manualReviewReason: fallbackReason,
    logMessage: `Stage 3 reply needs manual review: ${fallbackReason}`,
    remarkNote: `Manual review required (${receivedAtPKT}): ${fallbackReason}`,
  };
}

export interface ImportedSiteInput {
  url: string;
  country?: string;
  categories?: string[];
  da?: number | null;
  pa?: number | null;
  monthlyTraffic?: number | null;
}

function parseOptionalMetric(raw: unknown): number | null {
  if (raw === undefined || raw === null) return null;
  const str = String(raw).trim();
  if (!str) return null;
  const cleaned = str.replace(/,/g, '').replace(/\s+/g, '');
  const kMatch = cleaned.match(/^(\d+(?:\.\d+)?)k$/i);
  if (kMatch) return Math.round(Number(kMatch[1]) * 1000);
  const mMatch = cleaned.match(/^(\d+(?:\.\d+)?)m$/i);
  if (mMatch) return Math.round(Number(mMatch[1]) * 1000000);
  const num = Number(cleaned.replace(/[^\d.]/g, ''));
  return Number.isFinite(num) && num >= 0 ? num : null;
}

export function deduplicateAndBuildRows(
  rawInputs: Array<string | ImportedSiteInput>,
  existingSites: WebsiteRow[],
  existingOriginalCount: number,
  sourceLabel: string
): {
  newSites: WebsiteRow[];
  updatedExistingSites: WebsiteRow[];
  originalRows: OriginalDataRow[];
  duplicatesCount: number;
  invalidCount: number;
} {
  const nowPKT = formatPKTDateTime(new Date());
  const existingMap = new Map<string, WebsiteRow>(
    existingSites.map((s) => [s.domainName.toLowerCase(), s])
  );
  const updatedExistingMap = new Map<string, WebsiteRow>();
  const newSitesByDomain = new Map<string, WebsiteRow>();
  const newSites: WebsiteRow[] = [];
  const originalRows: OriginalDataRow[] = [];
  let duplicatesCount = 0;
  let invalidCount = 0;

  for (let i = 0; i < rawInputs.length; i++) {
    const entry = rawInputs[i];
    const item: ImportedSiteInput =
      typeof entry === 'string' ? { url: entry } : entry;
    const raw = (item.url || '').trim();
    if (!raw) continue;

    const norm = normalizeWebsiteUrl(raw);
    const rowNum = existingOriginalCount + originalRows.length + 1;

    if (!norm.valid) {
      invalidCount++;
      originalRows.push({
        rowNumber: rowNum,
        rawInput: raw,
        normalizedUrl: '',
        domainName: '',
        duplicateStatus: `Invalid URL (${norm.reason || 'Malformed'})`,
        importedAtPKT: nowPKT,
        source: sourceLabel,
      });
      continue;
    }

    const domainKey = norm.domainName.toLowerCase();
    const importedCats = parseCategories(item.categories, { canonicalOnly: false });
    const importedCountry = item.country ? normalizeCountryName(item.country) : '';

    const existingMatch = updatedExistingMap.get(domainKey) || existingMap.get(domainKey);
    if (existingMatch) {
      duplicatesCount++;
      // Merge newly imported categories/metadata into the single existing website record without creating duplicates
      if (
        importedCats.length > 0 ||
        (importedCountry && importedCountry !== 'Unknown' && existingMatch.country === 'Unknown') ||
        (item.da !== undefined && item.da !== null && (existingMatch.da === undefined || existingMatch.da === null)) ||
        (item.pa !== undefined && item.pa !== null && (existingMatch.pa === undefined || existingMatch.pa === null)) ||
        (item.monthlyTraffic !== undefined &&
          item.monthlyTraffic !== null &&
          (existingMatch.monthlyTraffic === undefined || existingMatch.monthlyTraffic === null))
      ) {
        const mergedCats = mergeCategories(getSiteCategories(existingMatch), importedCats, {
          canonicalOnly: false,
        });
        updatedExistingMap.set(domainKey, {
          ...existingMatch,
          categories: mergedCats,
          category: formatCategoriesString(mergedCats),
          country:
            existingMatch.country && existingMatch.country !== 'Unknown'
              ? existingMatch.country
              : importedCountry || 'Unknown',
          da: existingMatch.da ?? item.da ?? null,
          pa: existingMatch.pa ?? item.pa ?? null,
          monthlyTraffic: existingMatch.monthlyTraffic ?? item.monthlyTraffic ?? null,
        });
      }

      originalRows.push({
        rowNumber: rowNum,
        rawInput: raw,
        normalizedUrl: norm.websiteUrl,
        domainName: norm.domainName,
        duplicateStatus: `Duplicate (of ${norm.domainName})`,
        importedAtPKT: nowPKT,
        source: sourceLabel,
      });
      continue;
    }

    const newMatch = newSitesByDomain.get(domainKey);
    if (newMatch) {
      duplicatesCount++;
      if (importedCats.length > 0) {
        const mergedCats = mergeCategories(getSiteCategories(newMatch), importedCats, {
          canonicalOnly: false,
        });
        newMatch.categories = mergedCats;
        newMatch.category = formatCategoriesString(mergedCats);
      }
      if (
        importedCountry &&
        importedCountry !== 'Unknown' &&
        (!newMatch.country || newMatch.country === 'Unknown')
      ) {
        newMatch.country = importedCountry;
      }
      if (newMatch.da === undefined || newMatch.da === null) {
        newMatch.da = item.da ?? null;
      }
      if (newMatch.pa === undefined || newMatch.pa === null) {
        newMatch.pa = item.pa ?? null;
      }
      if (newMatch.monthlyTraffic === undefined || newMatch.monthlyTraffic === null) {
        newMatch.monthlyTraffic = item.monthlyTraffic ?? null;
      }

      originalRows.push({
        rowNumber: rowNum,
        rawInput: raw,
        normalizedUrl: norm.websiteUrl,
        domainName: norm.domainName,
        duplicateStatus: `Duplicate (of ${norm.domainName})`,
        importedAtPKT: nowPKT,
        source: sourceLabel,
      });
      continue;
    }

    originalRows.push({
      rowNumber: rowNum,
      rawInput: raw,
      normalizedUrl: norm.websiteUrl,
      domainName: norm.domainName,
      duplicateStatus: 'Unique',
      importedAtPKT: nowPKT,
      source: sourceLabel,
    });

    const newSite: WebsiteRow = {
      id: `site-${domainKey}-${Date.now()}-${i}`,
      no: existingSites.length + newSites.length + 1,
      websiteUrl: norm.websiteUrl,
      domainName: norm.domainName,
      country: importedCountry || 'Unknown',
      category: formatCategoriesString(importedCats),
      categories: importedCats,
      da: item.da ?? null,
      pa: item.pa ?? null,
      monthlyTraffic: item.monthlyTraffic ?? null,
      contactEmail: '',
      secondaryEmails: '',
      researchStatus: 'Pending',
      emailSentDate: '',
      emailStatus: 'Not Started',
      remarks: `Imported from ${sourceLabel} on ${nowPKT}`,
      replyStatus: 'No Reply',
      quotedPrice: '',
      finalPrice: '',
      negotiationStage: 'None',
      negotiationOffer: '',
      negotiationStage2Offer: '',
      publisherCounteroffer: '',
      negotiationResponse: '',
      negotiationOutcome: 'In Progress',
      termsOffered: '',
      nextFollowUpDate: '',
      fitScore: 'Unscored',
      language: 'en',
      gmailThreadId: '',
      gmailMessageId: '',
      senderAccount: '',
      followUpCount: 0,
      lastReplyDate: '',
      optedOut: false,
    };
    newSitesByDomain.set(domainKey, newSite);
    newSites.push(newSite);
  }

  const updatedExistingSites = existingSites.map(
    (s) => updatedExistingMap.get(s.domainName.toLowerCase()) || s
  );

  return { newSites, updatedExistingSites, originalRows, duplicatesCount, invalidCount };
}

export async function parseUploadedSpreadsheet(file: File): Promise<ImportedSiteInput[]> {
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: 'array' });
  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) return [];

  const worksheet = workbook.Sheets[firstSheetName];
  const rows = XLSX.utils.sheet_to_json<unknown[]>(worksheet, { header: 1 });
  if (rows.length === 0) return [];

  const headerCells = (rows[0] || []).map((c) => String(c ?? '').trim().toLowerCase());
  const findCol = (names: string[]): number =>
    headerCells.findIndex((h) => names.includes(h));

  const urlHeaderIdx = findCol([
    'url',
    'website',
    'website url',
    'domain',
    'domain name',
    'site',
    'sitio web',
    'original input',
  ]);
  const hasHeader = urlHeaderIdx !== -1 || headerCells.some((h) => ['category', 'categories', 'country', 'da', 'pa', 'traffic'].includes(h));
  const urlCol = urlHeaderIdx !== -1 ? urlHeaderIdx : 0;
  const catCol = findCol(['categories', 'category', 'niche', 'niches']);
  const countryCol = findCol(['country', 'country name']);
  const daCol = findCol(['da', 'domain authority']);
  const paCol = findCol(['pa', 'page authority']);
  const trafficCol = findCol(['monthly traffic', 'traffic', 'organic traffic']);

  const parsed: ImportedSiteInput[] = [];
  const startRow = hasHeader ? 1 : 0;

  for (let i = startRow; i < rows.length; i++) {
    const row = rows[i] || [];
    const firstCell = String(row[urlCol] ?? '').trim();
    if (!firstCell) continue;

    const categories =
      catCol !== -1
        ? parseCategories(String(row[catCol] ?? ''), { canonicalOnly: false })
        : undefined;
    const countryRaw = countryCol !== -1 ? String(row[countryCol] ?? '').trim() : '';
    const da = daCol !== -1 ? parseOptionalMetric(row[daCol]) : undefined;
    const pa = paCol !== -1 ? parseOptionalMetric(row[paCol]) : undefined;
    const monthlyTraffic =
      trafficCol !== -1 ? parseOptionalMetric(row[trafficCol]) : undefined;

    parsed.push({
      url: firstCell,
      ...(countryRaw ? { country: normalizeCountryName(countryRaw) } : {}),
      ...(categories && categories.length > 0 ? { categories } : {}),
      ...(da !== undefined ? { da } : {}),
      ...(pa !== undefined ? { pa } : {}),
      ...(monthlyTraffic !== undefined ? { monthlyTraffic } : {}),
    });
  }
  return parsed;
}

export function mergeSheetAndAppSites(
  appSites: WebsiteRow[],
  sheetSites: WebsiteRow[]
): {
  mergedSites: WebsiteRow[];
  importedFromSheetCount: number;
  updatedFromSheetCount: number;
} {
  if (sheetSites.length === 0) {
    return {
      mergedSites: appSites,
      importedFromSheetCount: 0,
      updatedFromSheetCount: 0,
    };
  }

  const normalizeKey = (s: Pick<WebsiteRow, 'domainName' | 'websiteUrl'>): string => {
    const raw = (s.domainName || s.websiteUrl || '').trim();
    const norm = normalizeWebsiteUrl(raw);
    return (norm.valid ? norm.domainName : raw).toLowerCase();
  };

  const sheetByDomain = new Map<string, WebsiteRow>();
  for (const s of sheetSites) {
    const key = normalizeKey(s);
    if (key && !sheetByDomain.has(key)) {
      sheetByDomain.set(key, s);
    }
  }

  const pickVal = (appVal: string | undefined, sheetVal: string | undefined): string => {
    if (!isBlankOrUnavailableValue(appVal)) return (appVal || '').trim();
    if (!isBlankOrUnavailableValue(sheetVal)) return (sheetVal || '').trim();
    return (appVal || sheetVal || '').trim();
  };

  const pickSheetStatus = <T extends string>(
    appStatus: T | undefined,
    sheetStatus: T | undefined,
    initialValues: string[]
  ): T => {
    const initialSet = new Set(initialValues.map((x) => x.toLowerCase()));
    const a = (appStatus || '').trim();
    const b = (sheetStatus || '').trim();
    if (a && !initialSet.has(a.toLowerCase())) return a as T;
    if (b && !initialSet.has(b.toLowerCase())) return b as T;
    return (a || b || initialValues[0]) as T;
  };

  let updatedFromSheetCount = 0;
  const seenDomains = new Set<string>();

  const mergedExisting = appSites.map((appRow) => {
    const key = normalizeKey(appRow);
    if (key) seenDomains.add(key);
    const sheetRow = key ? sheetByDomain.get(key) : undefined;
    if (!sheetRow) return appRow;

    const mergedCats = mergeCategories(
      getSiteCategories(appRow),
      getSiteCategories(sheetRow),
      { canonicalOnly: false }
    );
    const nextCountry = !isBlankOrUnavailableValue(appRow.country)
      ? appRow.country
      : !isBlankOrUnavailableValue(sheetRow.country)
        ? sheetRow.country
        : appRow.country || 'Unknown';
    const nextDa = appRow.da ?? sheetRow.da ?? null;
    const nextPa = appRow.pa ?? sheetRow.pa ?? null;
    const nextTraffic = appRow.monthlyTraffic ?? sheetRow.monthlyTraffic ?? null;
    const nextEmail = pickVal(appRow.contactEmail, sheetRow.contactEmail);
    const nextResearch = pickSheetStatus(
      appRow.researchStatus === 'Researched' ? 'Completed' : appRow.researchStatus,
      sheetRow.researchStatus,
      ['Pending', 'In Progress']
    );
    const nextEmailStatus = pickSheetStatus(
      appRow.emailStatus,
      sheetRow.emailStatus,
      ['Not Started']
    );
    const nextReplyStatus = pickSheetStatus(
      appRow.replyStatus,
      sheetRow.replyStatus,
      ['No Reply']
    );
    const nextNegotiationStage = pickSheetStatus(
      appRow.negotiationStage,
      sheetRow.negotiationStage,
      ['None', 'Not Started']
    );
    const nextQuoted = pickVal(appRow.quotedPrice, sheetRow.quotedPrice);
    const nextStage1 = pickVal(appRow.negotiationOffer, sheetRow.negotiationOffer);
    const nextStage2 = pickVal(
      appRow.negotiationStage2Offer,
      sheetRow.negotiationStage2Offer
    );
    const nextStage3Rate = pickVal(
      appRow.negotiationStage3Rate,
      sheetRow.negotiationStage3Rate
    );
    const nextCounter = pickVal(
      appRow.publisherCounteroffer,
      sheetRow.publisherCounteroffer
    );
    const nextFinal = pickVal(appRow.finalPrice, sheetRow.finalPrice);
    const nextSentDate = pickVal(appRow.emailSentDate, sheetRow.emailSentDate);
    const nextTerms = pickVal(appRow.termsOffered, sheetRow.termsOffered);
    const nextRemarks = pickVal(appRow.remarks, sheetRow.remarks);

    const changed =
      nextCountry !== appRow.country ||
      nextDa !== (appRow.da ?? null) ||
      nextPa !== (appRow.pa ?? null) ||
      nextTraffic !== (appRow.monthlyTraffic ?? null) ||
      nextEmail !== appRow.contactEmail ||
      nextResearch !== appRow.researchStatus ||
      nextEmailStatus !== appRow.emailStatus ||
      nextReplyStatus !== appRow.replyStatus ||
      nextQuoted !== appRow.quotedPrice ||
      nextFinal !== appRow.finalPrice ||
      formatCategoriesString(mergedCats) !== formatCategoriesString(getSiteCategories(appRow));

    if (changed) updatedFromSheetCount++;

    return {
      ...appRow,
      country: nextCountry,
      categories: mergedCats,
      category: formatCategoriesString(mergedCats),
      da: nextDa,
      pa: nextPa,
      monthlyTraffic: nextTraffic,
      contactEmail: nextEmail,
      researchStatus: nextResearch,
      emailStatus: nextEmailStatus,
      emailSentDate: nextSentDate,
      replyStatus: nextReplyStatus,
      quotedPrice: nextQuoted,
      negotiationOffer: nextStage1,
      negotiationStage2Offer: nextStage2,
      negotiationStage3Rate: nextStage3Rate,
      publisherCounteroffer: nextCounter,
      negotiationStage: nextNegotiationStage,
      negotiationOutcome:
        nextNegotiationStage === 'Spreadsheet Archived'
          ? 'Spreadsheet Archived'
          : nextNegotiationStage === 'Deal Confirmed'
            ? 'Deal Confirmed'
            : appRow.negotiationOutcome || sheetRow.negotiationOutcome,
      dealStatus:
        nextNegotiationStage === 'Spreadsheet Archived'
          ? 'Spreadsheet Archived'
          : nextNegotiationStage === 'Deal Confirmed'
            ? 'Deal Confirmed'
            : appRow.dealStatus || sheetRow.dealStatus,
      finalPrice: nextFinal,
      termsOffered: nextTerms,
      remarks: nextRemarks,
    };
  });

  const newFromSheet: WebsiteRow[] = [];
  for (const sheetRow of sheetSites) {
    const key = normalizeKey(sheetRow);
    if (!key || seenDomains.has(key)) continue;
    seenDomains.add(key);
    newFromSheet.push({
      ...sheetRow,
      no: mergedExisting.length + newFromSheet.length + 1,
    });
  }

  return {
    mergedSites: [...mergedExisting, ...newFromSheet],
    importedFromSheetCount: newFromSheet.length,
    updatedFromSheetCount,
  };
}

export function computeFinalReport(
  sites: WebsiteRow[],
  originalRows: OriginalDataRow[]
): FinalReportData {
  const researched = sites.filter((s) => isResearchCompleted(s.researchStatus)).length;
  const failedResearch = sites.filter((s) => s.researchStatus === 'Failed').length;
  const inaccessible = sites.filter(
    (s) => s.researchStatus === 'Website Inaccessible'
  ).length;
  const manualNeeded = sites.filter(
    (s) => s.researchStatus === 'Needs Manual Research'
  ).length;
  const pendingResearch = sites.filter(
    (s) => s.researchStatus === 'Pending' || s.researchStatus === 'In Progress'
  ).length;
  const accessible = sites.length - inaccessible - failedResearch - pendingResearch;

  const confirmedCountries = new Set<string>();
  let countriesIdentifiedCount = 0;
  const confirmedCategories = new Set<string>();
  let categoriesIdentifiedCount = 0;
  let emailsFound = 0;
  let emailsNotFound = 0;

  for (const s of sites) {
    if (s.country && s.country !== 'Unknown') {
      countriesIdentifiedCount++;
      confirmedCountries.add(s.country);
    }
    const siteCats = getSiteCategories(s);
    if (siteCats.length > 0) {
      categoriesIdentifiedCount++;
      for (const cat of siteCats) {
        confirmedCategories.add(cat);
      }
    }
    if (
      s.contactEmail &&
      s.contactEmail !== 'Not Found' &&
      isValidOutreachEmail(s.contactEmail).valid
    ) {
      emailsFound++;
    } else if (s.researchStatus !== 'Pending') {
      emailsNotFound++;
    }
  }

  const sent = sites.filter((s) => s.emailStatus === 'Sent').length;
  const failed = sites.filter((s) => s.emailStatus === 'Failed').length;
  const skippedNoEmail = sites.filter(
    (s) => s.emailStatus === 'Skipped — No Email'
  ).length;
  const skippedInvalidEmail = sites.filter(
    (s) => s.emailStatus === 'Skipped — Invalid Email'
  ).length;
  const skipped = skippedNoEmail + skippedInvalidEmail;

  const accountsSet = new Set<string>();
  const quotedPrices: number[] = [];
  let repliesReceived = 0;
  let bounced = 0;

  for (const s of sites) {
    if (s.senderAccount) accountsSet.add(s.senderAccount);
    if (s.replyStatus !== 'No Reply') {
      if (s.replyStatus === 'Bounced') {
        bounced++;
      } else {
        repliesReceived++;
      }
    }
    const price = extractNumericPrice(s.quotedPrice);
    if (price !== null) quotedPrices.push(price);
  }

  const averageQuotedPrice =
    quotedPrices.length > 0
      ? quotedPrices.reduce((a, b) => a + b, 0) / quotedPrices.length
      : null;

  const bounceRatePercent = sent > 0 ? (bounced / sent) * 100 : 0;

  const invalidUrls = originalRows.filter((r) =>
    r.duplicateStatus.startsWith('Invalid URL')
  ).length;
  const missingEmails = sites.filter(
    (s) =>
      s.researchStatus !== 'Pending' &&
      (!s.contactEmail || s.contactEmail === 'Not Found')
  ).length;
  const otherIssues = sites.filter(
    (s) => s.emailStatus === 'Pending Manual Action'
  ).length;

  return {
    generatedAtPKT: formatPKTDateTime(new Date()),
    research: {
      totalOriginalRows: originalRows.length || sites.length,
      uniqueSites: sites.length,
      researched,
      accessible: Math.max(0, accessible),
      inaccessible,
      failed: failedResearch,
      pending: pendingResearch,
    },
    collection: {
      countriesIdentifiedCount,
      uniqueCountries: Array.from(confirmedCountries).sort(),
      categoriesIdentifiedCount,
      uniqueCategories: Array.from(confirmedCategories).sort(),
      emailsFound,
      emailsNotFound,
    },
    outreach: {
      sent,
      failed,
      skipped,
      skippedNoEmail,
      skippedInvalidEmail,
      gmailAccountsUsed: Array.from(accountsSet),
      repliesReceived,
      bounced,
      bounceRatePercent,
      averageQuotedPrice,
      quotedPricesCount: quotedPrices.length,
    },
    pending: {
      manualResearchNeeded: manualNeeded,
      missingEmails,
      invalidUrls,
      failedSends: failed,
      otherIssues,
    },
  };
}

export function getDailyStatsPKT(sites: WebsiteRow[], activityLog: ActivityLogEntry[]) {
  const today = getPKTToday();
  const researchedToday = sites.filter(
    (s) => extractPKTDateFromStamp(s.researchedAtPKT || '') === today
  ).length;
  const sentToday = sites.filter(
    (s) =>
      s.emailStatus === 'Sent' && extractPKTDateFromStamp(s.emailSentDate) === today
  ).length;
  const logsToday = activityLog.filter(
    (l) => extractPKTDateFromStamp(l.timestampPKT) === today
  ).length;

  return { today, researchedToday, sentToday, logsToday };
}

export function exportOutreachExcel(
  sites: WebsiteRow[],
  originalRows: OriginalDataRow[],
  report: FinalReportData,
  activityLog: ActivityLogEntry[]
): void {
  const wb = XLSX.utils.book_new();

  const masterRows = sites.map((s) => {
    const categoriesStr = formatCategoriesString(getSiteCategories(s));
    const stage3Counter = [s.negotiationStage3Rate, s.publisherCounteroffer]
      .map((x) => (x || '').trim())
      .filter(Boolean)
      .join(' / ');
    const dealTerms = [s.backlinkTerms, s.paymentMethod, s.termsOffered]
      .map((x) => (x || '').trim())
      .filter(Boolean)
      .join(' · ');
    return {
      'Domain Name': s.domainName,
      DA: s.da ?? '',
      PA: s.pa ?? '',
      Traffic: s.monthlyTraffic ?? '',
      Country: s.country,
      'Research Status': s.researchStatus === 'Researched' ? 'Completed' : s.researchStatus,
      'Contact Email': s.contactEmail,
      'Email Status': s.emailStatus,
      'Sent Date': s.emailSentDate,
      'Reply Status': s.replyStatus,
      'Quoted Price': s.quotedPrice,
      'Stage 1 (20%)': s.negotiationOffer || '',
      'Stage 2 (35%)': s.negotiationStage2Offer || '',
      'Stage 3 / Counter': stage3Counter,
      Negotiation: computeDealStatus(s),
      'Final Price': s.finalPrice || '',
      'Deal Terms': dealTerms,
      Remarks: s.remarks,
      Categories: categoriesStr,
    };
  });
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(masterRows, {
      header: Array.from(SHEET_MASTER_HEADERS),
    }),
    'Outreach Master'
  );

  const finalizedSites = sites.filter(isFinalizedDealSite);
  const finalResultsRows = finalizedSites.map((s) => ({
    'Website URL': s.websiteUrl,
    'Domain Name': s.domainName,
    Country: s.country || 'Unknown',
    DA: s.da ?? '',
    PA: s.pa ?? '',
    Traffic: s.monthlyTraffic ?? '',
    'Final Price': s.finalPrice || '',
    'Quoted Price': s.quotedPrice || '',
    Category: formatCategoriesString(getSiteCategories(s)),
  }));
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(finalResultsRows, {
      header: Array.from(FINAL_RESULTS_HEADERS),
    }),
    'Final Results'
  );

  const origData = originalRows.map((o) => ({
    'No.': o.rowNumber,
    'Original Input': o.rawInput,
    'Normalized URL': o.normalizedUrl,
    'Domain Name': o.domainName,
    'Duplicate Status': o.duplicateStatus,
    'Imported At (PKT)': o.importedAtPKT,
    Source: o.source,
  }));
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(origData),
    'Original Data'
  );

  const reportRows = [
    { Section: 'Meta', Metric: 'Generated At (Asia/Karachi)', Value: report.generatedAtPKT },
    { Section: 'Research', Metric: 'Total Original Rows', Value: report.research.totalOriginalRows },
    { Section: 'Research', Metric: 'Unique Sites', Value: report.research.uniqueSites },
    { Section: 'Research', Metric: 'Researched', Value: report.research.researched },
    { Section: 'Research', Metric: 'Accessible', Value: report.research.accessible },
    { Section: 'Research', Metric: 'Inaccessible', Value: report.research.inaccessible },
    { Section: 'Collection', Metric: 'Countries Identified', Value: report.collection.countriesIdentifiedCount },
    { Section: 'Collection', Metric: 'Categories Identified', Value: report.collection.categoriesIdentifiedCount },
    { Section: 'Collection', Metric: 'Emails Found', Value: report.collection.emailsFound },
    { Section: 'Collection', Metric: 'Emails Not Found', Value: report.collection.emailsNotFound },
    { Section: 'Outreach', Metric: 'Sent', Value: report.outreach.sent },
    { Section: 'Outreach', Metric: 'Failed', Value: report.outreach.failed },
    { Section: 'Outreach', Metric: 'Skipped', Value: report.outreach.skipped },
    { Section: 'Outreach', Metric: 'Replies Received', Value: report.outreach.repliesReceived },
    {
      Section: 'Outreach',
      Metric: 'Average Quoted Price',
      Value: report.outreach.averageQuotedPrice ?? 'N/A',
    },
    { Section: 'Pending', Metric: 'Manual Research Needed', Value: report.pending.manualResearchNeeded },
    { Section: 'Pending', Metric: 'Missing Emails', Value: report.pending.missingEmails },
    { Section: 'Pending', Metric: 'Invalid URLs', Value: report.pending.invalidUrls },
    { Section: 'Pending', Metric: 'Failed Sends', Value: report.pending.failedSends },
  ];
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(reportRows),
    'Final Report'
  );

  const logRows = activityLog.map((l) => ({
    'Timestamp (Asia/Karachi)': l.timestampPKT,
    Action: l.action,
    Domain: l.domainName,
    Account: l.actor,
    Details: l.details,
  }));
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(logRows),
    'Activity Log'
  );

  XLSX.writeFile(wb, `outreach-report-${getPKTToday()}.xlsx`);
}

export function exportOutreachCsv(sites: WebsiteRow[]): void {
  const rows = sites.map((s) => ({
    'Domain Name': s.domainName,
    DA: s.da ?? '',
    PA: s.pa ?? '',
    Traffic: s.monthlyTraffic ?? '',
    Country: s.country,
    'Research Status': s.researchStatus === 'Researched' ? 'Completed' : s.researchStatus,
    'Contact Email': s.contactEmail,
    'Email Status': s.emailStatus,
    'Sent Date': s.emailSentDate,
    'Reply Status': s.replyStatus,
    'Quoted Price': s.quotedPrice,
    'Stage 1 (20%)': s.negotiationOffer || '',
    'Stage 2 (35%)': s.negotiationStage2Offer || '',
    'Stage 3 / Counter': [s.negotiationStage3Rate, s.publisherCounteroffer]
      .map((x) => (x || '').trim())
      .filter(Boolean)
      .join(' / '),
    Negotiation: computeDealStatus(s),
    'Final Price': s.finalPrice || '',
    'Deal Terms': [s.backlinkTerms, s.paymentMethod, s.termsOffered]
      .map((x) => (x || '').trim())
      .filter(Boolean)
      .join(' · '),
    Remarks: s.remarks,
    Categories: formatCategoriesString(getSiteCategories(s)),
  }));
  const ws = XLSX.utils.json_to_sheet(rows, {
    header: Array.from(SHEET_MASTER_HEADERS),
  });
  const csv = XLSX.utils.sheet_to_csv(ws);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `outreach-sites-${getPKTToday()}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

export function isRegeneratableDraft(draft: OutreachDraft): boolean {
  return (
    draft.approvalStatus === 'Draft' ||
    draft.approvalStatus === 'Pending Approval' ||
    draft.approvalStatus === 'Approved'
  );
}

export function regenerateOutreachDraft(
  draft: OutreachDraft,
  site: WebsiteRow | undefined,
  settings: OutreachSettings,
  senderEmail: string,
  replies: GmailReplyItem[] = []
): OutreachDraft {
  if (!isRegeneratableDraft(draft)) {
    return draft;
  }

  const domainName = site?.domainName || draft.domainName;
  const resolvedCategories = site
    ? getSiteCategories(site)
    : draft.categories || parseCategories(draft.category || '');
  const resolvedCategoryStr =
    resolvedCategories.length > 0
      ? formatCategoriesString(resolvedCategories)
      : draft.category;
  const resolvedCountry = site?.country || draft.country;
  const siteEmail = (site?.contactEmail || '').trim();
  const resolvedToEmail =
    siteEmail && isValidOutreachEmail(siteEmail).valid
      ? siteEmail
      : draft.toEmail;

  const baseSite: WebsiteRow = site || {
    id: draft.siteId,
    no: 0,
    websiteUrl: `https://${domainName}`,
    domainName,
    country: resolvedCountry,
    category: resolvedCategoryStr,
    categories: resolvedCategories,
    contactEmail: resolvedToEmail,
    secondaryEmails: '',
    researchStatus: 'Completed',
    emailSentDate: '',
    emailStatus: 'Not Started',
    remarks: '',
    replyStatus: 'No Reply',
    quotedPrice: '',
    finalPrice: '',
    termsOffered: '',
    nextFollowUpDate: '',
    fitScore: 'Medium-Fit',
    language: 'en',
    gmailThreadId: draft.threadId || '',
    gmailMessageId: '',
    senderAccount: senderEmail,
    followUpCount: 0,
    lastReplyDate: '',
    optedOut: false,
  };

  let nextSubject = draft.subject;
  let nextBody = draft.body;
  let nextNegotiationOffer = draft.negotiationOffer;
  let nextDealPrice = draft.dealPrice;

  if (draft.isNegotiation) {
    const stageNum = draft.negotiationStage || 1;
    const threadSubject = site?.originalEmailSubject || draft.subject;

    if (stageNum === 4) {
      const dealPrice = (
        draft.dealPrice ||
        draft.negotiationOffer ||
        site?.finalPrice ||
        ''
      ).trim();
      const email = buildDealConfirmationEmail(
        dealPrice,
        domainName,
        settings.senderName,
        threadSubject,
        {
          templateSubject: settings.dealConfirmationSubject,
          templateBody: settings.dealConfirmationBody,
          domainName,
          siteName: site?.siteName,
          quotedPrice: site?.quotedPrice,
          stage1Offer: site?.negotiationOffer,
          stage2Offer: site?.negotiationStage2Offer,
          senderCompany: settings.senderCompany,
          senderEmail,
        }
      );
      nextSubject = email.subject;
      nextBody = email.body;
      nextDealPrice = dealPrice || draft.dealPrice;
      nextNegotiationOffer = dealPrice || draft.negotiationOffer;
    } else if (stageNum === 3) {
      const email = buildStage3NegotiationEmail(
        settings.senderName,
        threadSubject,
        {
          templateSubject: settings.stage3Subject,
          templateBody: settings.stage3Body,
          domainName,
          siteName: site?.siteName,
          quotedPrice: site?.quotedPrice,
          stage1Offer: site?.negotiationOffer,
          stage2Offer: site?.negotiationStage2Offer,
          senderCompany: settings.senderCompany,
          senderEmail,
        }
      );
      nextSubject = email.subject;
      nextBody = email.body;
    } else if (stageNum === 2) {
      const offer = calculateStage2Offer(site?.quotedPrice || '', settings);
      const offerPrice = offer.valid
        ? offer.formattedOffer
        : draft.negotiationOffer || '';
      const email = buildStage2NegotiationEmail(
        offerPrice,
        settings.senderName,
        threadSubject,
        {
          templateSubject: settings.stage2Subject,
          templateBody: settings.stage2Body,
          domainName,
          siteName: site?.siteName,
          quotedPrice: site?.quotedPrice,
          stage1Offer: site?.negotiationOffer,
          senderCompany: settings.senderCompany,
          senderEmail,
        }
      );
      nextSubject = email.subject;
      nextBody = email.body;
      nextNegotiationOffer = offerPrice;
    } else {
      const offer = calculateStage1Offer(site?.quotedPrice || '', settings);
      const offerPrice = offer.valid
        ? offer.formattedOffer
        : draft.negotiationOffer || '';
      const email = buildStage1NegotiationEmail(
        offerPrice,
        settings.senderName,
        threadSubject,
        {
          templateSubject: settings.stage1Subject,
          templateBody: settings.stage1Body,
          domainName,
          siteName: site?.siteName,
          quotedPrice: site?.quotedPrice,
          senderCompany: settings.senderCompany,
          senderEmail,
        }
      );
      nextSubject = email.subject;
      nextBody = email.body;
      nextNegotiationOffer = offerPrice;
    }
  } else if (draft.isFollowUp) {
    const fuNum = draft.followUpNumber || 1;
    const text = buildFollowUpDraftText(
      baseSite,
      fuNum,
      settings,
      senderEmail
    );
    nextSubject = site?.originalEmailSubject
      ? formatThreadReplySubject(site.originalEmailSubject, text.subject)
      : text.subject;
    nextBody = text.body;
  } else if (draft.suggestionKind === 'reply') {
    const matchedReply =
      replies.find(
        (r) => draft.replyMessageId && r.messageId === draft.replyMessageId
      ) || replies.find((r) => r.siteId === draft.siteId);
    if (matchedReply) {
      const replyText = buildInterestedReplyDraftText(site, matchedReply, settings);
      nextSubject = replyText.subject;
      nextBody = replyText.body;
    }
  } else {
    nextSubject = personalizeTemplate(
      settings.englishSubject || DEFAULT_SETTINGS.englishSubject,
      baseSite,
      settings,
      senderEmail
    );
    nextBody = personalizeTemplate(
      settings.englishBody || DEFAULT_SETTINGS.englishBody,
      baseSite,
      settings,
      senderEmail
    );
  }

  return {
    ...draft,
    domainName,
    toEmail: resolvedToEmail,
    country: resolvedCountry,
    category: resolvedCategoryStr,
    categories: resolvedCategories,
    language: 'en',
    subject: nextSubject,
    body: nextBody,
    negotiationOffer: nextNegotiationOffer,
    dealPrice: nextDealPrice,
    isEdited: false,
    isGeminiGenerated: false,
    approvalStatus: 'Pending Approval',
    queuedForAutoSend: false,
    scheduledSendAtMs: undefined,
    scheduledForPKT: undefined,
    errorReason: undefined,
  };
}

export function computeRandomQueueDelayMs(
  minDelayMinutes: number,
  maxDelayMinutes: number
): number {
  const safeMin =
    typeof minDelayMinutes === 'number' && Number.isFinite(minDelayMinutes)
      ? Math.max(0, minDelayMinutes)
      : 2;
  const safeMax =
    typeof maxDelayMinutes === 'number' && Number.isFinite(maxDelayMinutes)
      ? Math.max(safeMin, maxDelayMinutes)
      : Math.max(safeMin, 6);
  const minMs = Math.round(safeMin * 60 * 1000);
  const maxMs = Math.round(safeMax * 60 * 1000);
  if (maxMs <= minMs) return minMs;
  return minMs + Math.floor(Math.random() * (maxMs - minMs + 1));
}

export function formatCountdownSeconds(totalSeconds: number): string {
  const safe = Math.max(0, Math.ceil(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  if (mins <= 0) return `${secs}s`;
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}


