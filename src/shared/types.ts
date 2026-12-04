export type ResearchStatus =
  | 'Pending'
  | 'In Progress'
  | 'Completed'
  | 'Researched'
  | 'Failed'
  | 'Website Inaccessible'
  | 'Needs Manual Research';

export type EmailStatus =
  | 'Not Started'
  | 'Sent'
  | 'Failed'
  | 'Skipped — No Email'
  | 'Skipped — Invalid Email'
  | 'Pending Manual Action';

export type ReplyStatus =
  | 'No Reply'
  | 'Replied — Interested'
  | 'Replied — Declined'
  | 'Replied — Price Quoted'
  | 'Bounced';

export type FitScore = 'High-Fit' | 'Medium-Fit' | 'Low-Fit' | 'Unscored';

export type GeminiModelId = 'gemini-4-hydrogen' | 'gemini-3.1-flash-lite';

export type GeminiConnectionStatus = 'untested' | 'testing' | 'connected' | 'error';

export interface GeminiStatusInfo {
  status: GeminiConnectionStatus;
  model: GeminiModelId;
  message: string;
  checkedAtPKT?: string;
  errorCode?: string;
}

export type SiteLanguage = 'es' | 'en' | 'other';

export type NegotiationStage =
  | 'None'
  | 'Initial Contact Sent'
  | 'Stage 1 — Initial Offer Queued'
  | 'Stage 1 — Offer Sent (20%)'
  | 'Stage 1 — Offer Sent'
  | 'Stage 1 — Initial Offer Sent (20%)'
  | 'Stage 1 Sent'
  | 'Stage 1 — Response Received'
  | 'Awaiting Publisher Response'
  | 'Counteroffer Received'
  | 'Stage 2 — Second Offer Queued'
  | 'Stage 2 — Offer Sent (35%)'
  | 'Stage 2 — Second Offer Sent (35%)'
  | 'Stage 2 Sent'
  | 'Stage 3 — Best Rate Queued'
  | 'Stage 3 — Best Rate Requested'
  | 'Stage 3 Sent'
  | 'Deal Confirmation Queued'
  | 'Deal Confirmed'
  | 'Spreadsheet Archived'
  | 'Negotiation Rejected'
  | 'Manual Review Required'
  | 'Accepted'
  | 'Open for Stage 3'
  | 'Awaiting Final Approval'
  | 'Negotiation Completed'
  | 'Not Completed'
  | 'Finalized';

export type NegotiationOutcome =
  | 'In Progress'
  | 'Initial Contact Sent'
  | 'Awaiting Publisher Response'
  | 'Stage 1 Sent'
  | 'Stage 2 Sent'
  | 'Stage 3 Sent'
  | 'Counteroffer Received'
  | 'Deal Confirmed'
  | 'Spreadsheet Archived'
  | 'Negotiation Rejected'
  | 'Manual Review Required'
  | 'Accepted'
  | 'Open for Stage 3'
  | 'Negotiation Completed'
  | 'Not Completed';

export type EmailHistoryDirection = 'Outgoing' | 'Incoming';

export type EmailHistoryStageLabel =
  | 'Initial Contact'
  | 'Follow-Up #1'
  | 'Follow-Up #2'
  | 'Stage 1 (20%)'
  | 'Stage 2 (35%)'
  | 'Stage 3 (Best Rate)'
  | 'Deal Confirmation'
  | 'Publisher Reply'
  | 'Reply Sent';

export interface EmailHistoryEntry {
  id: string;
  direction: EmailHistoryDirection;
  stageLabel: EmailHistoryStageLabel;
  fromEmail: string;
  toEmail: string;
  subject: string;
  body: string;
  detectedLanguage?: string;
  translatedSubject?: string;
  translatedBody?: string;
  timestampPKT: string;
  threadId: string;
  extractedPrice?: string;
  statusSnapshot?: string;
}

export interface WebsiteRow {
  id: string;
  no: number;
  websiteUrl: string;
  domainName: string;
  country: string;
  category: string;
  categories?: string[];
  da?: number | null;
  pa?: number | null;
  monthlyTraffic?: number | null;
  contactEmail: string;
  secondaryEmails: string;
  researchStatus: ResearchStatus;
  emailSentDate: string;
  emailStatus: EmailStatus;
  remarks: string;
  replyStatus: ReplyStatus;
  quotedPrice: string;
  finalPrice: string;
  negotiationStage?: NegotiationStage;
  negotiationOffer?: string;
  negotiationStage2Offer?: string;
  negotiationStage3Rate?: string;
  publisherCounteroffer?: string;
  negotiationResponse?: string;
  negotiationOutcome?: NegotiationOutcome;
  negotiationSentAtPKT?: string;
  negotiationStage2SentAtPKT?: string;
  negotiationStage3SentAtPKT?: string;
  paymentMethod?: string;
  backlinkTerms?: string;
  dealConfirmedAtPKT?: string;
  originalEmailSubject?: string;
  initialEmailBody?: string;
  stage1EmailBody?: string;
  stage2EmailBody?: string;
  stage3EmailBody?: string;
  dealConfirmationEmailBody?: string;
  dealConfirmationSentAtPKT?: string;
  publisherResponsesHistory?: string[];
  publisherCounteroffersHistory?: string[];
  emailHistory?: EmailHistoryEntry[];
  dealStatus?: string;
  spreadsheetVerifiedAtPKT?: string;
  spreadsheetSyncError?: string;
  lastIncomingMessageId?: string;
  termsOffered: string;
  nextFollowUpDate: string;
  fitScore: FitScore;
  language: SiteLanguage;
  gmailThreadId: string;
  replyThreadId?: string;
  gmailMessageId: string;
  senderAccount: string;
  followUpCount: number;
  lastReplyDate: string;
  optedOut: boolean;
  researchedAtPKT?: string;
  siteName?: string;
  qualityAnalysis?: string;
  aiOverview?: string;
  categorySource?: 'google-ai-overview' | 'url-context' | 'page-inspection';
  searchQueries?: string[];
  groundingSources?: Array<{ title: string; uri: string }>;
}

export interface OriginalDataRow {
  rowNumber: number;
  rawInput: string;
  normalizedUrl: string;
  domainName: string;
  duplicateStatus: string;
  importedAtPKT: string;
  source: string;
}

export interface OutreachDraft {
  id: string;
  siteId: string;
  domainName: string;
  toEmail: string;
  country: string;
  category: string;
  categories?: string[];
  language: SiteLanguage;
  subject: string;
  body: string;
  isFollowUp: boolean;
  followUpNumber: number;
  isNegotiation?: boolean;
  /** 1 = Stage 1 (20%), 2 = Stage 2 (35%), 3 = Stage 3 (Best Rate), 4 = Deal Confirmation */
  negotiationStage?: number;
  negotiationOffer?: string;
  dealPrice?: string;
  threadId?: string;
  replyMessageId?: string;
  isEdited?: boolean;
  isGeminiGenerated?: boolean;
  suggestionKind?: 'negotiation' | 'followup' | 'reply';
  approvalStatus: 'Draft' | 'Pending Approval' | 'Approved' | 'Skipped' | 'Sent' | 'Failed';
  queuedForAutoSend?: boolean;
  scheduledSendAtMs?: number;
  scheduledForPKT?: string;
  sendAttempts?: number;
  errorReason?: string;
  createdAtPKT: string;
}

export interface ActivityLogEntry {
  id: string;
  timestampPKT: string;
  action:
    | 'Import'
    | 'Sheet Sync'
    | 'Research'
    | 'Draft Created'
    | 'Email Approved'
    | 'Email Sent'
    | 'Email Failed'
    | 'Email Skipped'
    | 'Reply Synced'
    | 'Negotiation Queued'
    | 'Negotiation Sent'
    | 'Negotiation Reply'
    | 'Deal Confirmed'
    | 'Deal Archived'
    | 'Mode Changed'
    | 'Report Written'
    | 'Final Results Saved'
    | 'Compliance Pause'
    | 'Site Deleted';
  domainName: string;
  actor: string;
  details: string;
}

export interface GmailReplyItem {
  siteId: string;
  domainName: string;
  fromEmail: string;
  subject: string;
  snippet: string;
  bodyText: string;
  threadId: string;
  messageId: string;
  receivedAtPKT: string;
  classification:
    | 'Interested'
    | 'Declined'
    | 'Price Quoted'
    | 'Out-of-Office'
    | 'Bounced';
  extractedPrice: string;
  extractedTerms: string;
  numericPrice: number | null;
  matchType?: 'Thread Reply' | 'New Email (Matched)' | 'Domain Match';
  detectedLanguage?: string;
  translatedSubjectEn?: string;
  translatedBodyEn?: string;
  replyAnalysisSummary?: string;
  negotiationDecision?: string;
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

export interface SheetConfig {
  spreadsheetId: string;
  spreadsheetTitle: string;
  sourceTabName: string;
  workingTabName: string;
  originalDataTabName: string;
  finalReportTabName: string;
  finalResultsTabName: string;
  activityLogTabName: string;
  lastSyncedPKT: string;
  lastSyncStatus?: 'idle' | 'syncing' | 'synced' | 'error';
  lastSyncError?: string;
}

export interface OutreachSettings {
  senderName: string;
  senderCompany: string;
  senderWebsite: string;
  timeZone: 'Asia/Karachi';
  dailyResearchLimit: number;
  dailyEmailLimit: number;
  minDelayMinutes: number;
  maxDelayMinutes: number;
  requireFollowUpApproval: boolean;
  autoNegotiateStage1: boolean;
  autoNegotiateStage2: boolean;
  autoNegotiateStage3: boolean;
  autoDealConfirmation: boolean;
  stage1Percent: number;
  stage2Percent: number;
  stage1MinPrice: number;
  stage2Increment: number;
  maxNegotiationBudgetPercent: number;
  bounceRateThresholdPercent: number;
  outreachPaused: boolean;
  pauseReason: string;
  respectBusinessHours: boolean;
  gmailDraftName: string;
  englishSubject: string;
  englishBody: string;
  spanishSubject?: string;
  spanishBody?: string;
  stage1Subject: string;
  stage1Body: string;
  stage2Subject: string;
  stage2Body: string;
  stage3Subject: string;
  stage3Body: string;
  dealConfirmationSubject: string;
  dealConfirmationBody: string;
  geminiModel?: GeminiModelId;
}

export interface FinalReportData {
  generatedAtPKT: string;
  research: {
    totalOriginalRows: number;
    uniqueSites: number;
    researched: number;
    accessible: number;
    inaccessible: number;
    failed: number;
    pending: number;
  };
  collection: {
    countriesIdentifiedCount: number;
    uniqueCountries: string[];
    categoriesIdentifiedCount: number;
    uniqueCategories: string[];
    emailsFound: number;
    emailsNotFound: number;
  };
  outreach: {
    sent: number;
    failed: number;
    skipped: number;
    skippedNoEmail: number;
    skippedInvalidEmail: number;
    gmailAccountsUsed: string[];
    repliesReceived: number;
    bounced: number;
    bounceRatePercent: number;
    averageQuotedPrice: number | null;
    quotedPricesCount: number;
  };
  pending: {
    manualResearchNeeded: number;
    missingEmails: number;
    invalidUrls: number;
    failedSends: number;
    otherIssues: number;
  };
}

export const SHEET_MASTER_HEADERS = [
  'Domain Name',
  'DA',
  'PA',
  'Traffic',
  'Country',
  'Research Status',
  'Contact Email',
  'Email Status',
  'Sent Date',
  'Reply Status',
  'Quoted Price',
  'Stage 1 (20%)',
  'Stage 2 (35%)',
  'Stage 3 / Counter',
  'Negotiation',
  'Final Price',
  'Deal Terms',
  'Remarks',
  'Categories',
] as const;

export const FINAL_RESULTS_HEADERS = [
  'Website URL',
  'Domain Name',
  'Country',
  'DA',
  'PA',
  'Traffic',
  'Final Price',
  'Quoted Price',
  'Category',
] as const;
