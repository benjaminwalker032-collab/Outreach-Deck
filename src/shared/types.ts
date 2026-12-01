export type ResearchStatus =
  | 'Pending'
  | 'Researched'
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

export type SiteLanguage = 'es' | 'en' | 'other';

export interface WebsiteRow {
  id: string;
  no: number;
  websiteUrl: string;
  domainName: string;
  country: string;
  category: string;
  contactEmail: string;
  secondaryEmails: string;
  researchStatus: ResearchStatus;
  emailSentDate: string;
  emailStatus: EmailStatus;
  remarks: string;
  replyStatus: ReplyStatus;
  quotedPrice: string;
  termsOffered: string;
  nextFollowUpDate: string;
  fitScore: FitScore;
  language: SiteLanguage;
  gmailThreadId: string;
  gmailMessageId: string;
  senderAccount: string;
  followUpCount: number;
  lastReplyDate: string;
  optedOut: boolean;
  researchedAtPKT?: string;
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
  language: SiteLanguage;
  subject: string;
  body: string;
  isFollowUp: boolean;
  followUpNumber: number;
  threadId?: string;
  approvalStatus: 'Pending Approval' | 'Approved' | 'Skipped' | 'Sent' | 'Failed';
  scheduledForPKT?: string;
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
    | 'Mode Changed'
    | 'Report Written'
    | 'Compliance Pause';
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
}

export interface SheetConfig {
  spreadsheetId: string;
  spreadsheetTitle: string;
  sourceTabName: string;
  workingTabName: string;
  originalDataTabName: string;
  finalReportTabName: string;
  activityLogTabName: string;
  lastSyncedPKT: string;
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
  supervisedTestMode: boolean;
  supervisedBatchSize: number;
  requireFollowUpApproval: boolean;
  bounceRateThresholdPercent: number;
  outreachPaused: boolean;
  pauseReason: string;
  respectBusinessHours: boolean;
  gmailDraftName: string;
  englishSubject: string;
  englishBody: string;
  spanishSubject: string;
  spanishBody: string;
}

export interface FinalReportData {
  generatedAtPKT: string;
  research: {
    totalOriginalRows: number;
    uniqueSites: number;
    researched: number;
    accessible: number;
    inaccessible: number;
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
  'No.',
  'Website URL',
  'Domain Name',
  'Country',
  'Category',
  'Contact Email',
  'Research Status',
  'Email Sent Date',
  'Email Status',
  'Remarks',
  'Reply Status',
  'Quoted Price',
  'Terms Offered',
  'Next Follow-Up Date',
  'Fit Score',
  'Secondary Emails',
  'Language',
  'Gmail Thread ID',
  'Follow-Up Count',
  'Sender Account',
] as const;
