import {
  FINAL_RESULTS_HEADERS,
  SHEET_MASTER_HEADERS,
  type ActivityLogEntry,
  type FinalReportData,
  type OriginalDataRow,
  type SheetConfig,
  type WebsiteRow,
} from '../shared/types.ts';
import { normalizeCountryName } from '../shared/countryUtils.ts';
import {
  formatCategoriesString,
  getSiteCategories,
  parseCategories,
} from '../shared/researchCategories.ts';
import { formatPKTDateTime } from '../shared/timezone.ts';
import { normalizeWebsiteUrl } from '../shared/urlUtils.ts';
import type { ImportedSiteInput } from './outreachUtils.ts';
import { isHtmlPayload, parseJsonResponse } from './apiJson.ts';

const SHEETS_BASE = 'https://sheets.googleapis.com/v4/spreadsheets';

export function extractSpreadsheetId(input: string): string {
  const trimmed = (input || '').trim();
  const urlMatch = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (urlMatch) return urlMatch[1];
  return trimmed;
}

export function colIndexToLetter(idx: number): string {
  let n = idx + 1;
  let result = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    result = String.fromCharCode(65 + rem) + result;
    n = Math.floor((n - 1) / 26);
  }
  return result || 'A';
}

function normalizeHeaderName(raw: string): string {
  return (raw || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function normalizeDomainKey(rawUrlOrDomain: string): string {
  const trimmed = (rawUrlOrDomain || '').trim();
  if (!trimmed) return '';
  const norm = normalizeWebsiteUrl(trimmed);
  if (norm.valid) return norm.domainName.toLowerCase();
  return trimmed
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .split('/')[0]
    .trim();
}

function normalizeUrlKey(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';
  const norm = normalizeWebsiteUrl(trimmed);
  if (norm.valid) return norm.websiteUrl.toLowerCase().replace(/\/+$/, '');
  return trimmed.toLowerCase().replace(/\/+$/, '');
}

const OUTREACH_MASTER_HEADER_ALIASES: Record<string, string[]> = {
  'Domain Name': ['domain name', 'domain', 'website domain'],
  DA: ['da', 'domain authority'],
  PA: ['pa', 'page authority'],
  Traffic: ['traffic', 'monthly traffic', 'organic traffic'],
  Country: ['country', 'country name'],
  'Research Status': ['research status'],
  'Contact Email': ['contact email', 'email', 'primary contact email', 'primary email'],
  'Email Status': ['email status'],
  'Sent Date': ['sent date', 'email sent date', 'sent date (pkt)', 'email sent date (pkt)'],
  'Reply Status': ['reply status'],
  'Quoted Price': ['quoted price'],
  'Stage 1 (20%)': [
    'stage 1 (20%)',
    'stage 1 offer',
    'stage 1 offer (20%)',
    'initial offer (20%)',
    'negotiation offer',
    'stage 1',
  ],
  'Stage 2 (35%)': [
    'stage 2 (35%)',
    'stage 2 offer',
    'stage 2 offer (35%)',
    'stage 2',
  ],
  'Stage 3 / Counter': [
    'stage 3 / counter',
    'stage 3 / counteroffer',
    'stage 3 quoted rate',
    'publisher counteroffer',
    'counteroffer',
    'stage 3',
  ],
  Negotiation: [
    'negotiation',
    'negotiation stage',
    'negotiation status',
    'deal status',
  ],
  'Final Price': ['final price', 'agreed price', 'deal price'],
  'Deal Terms': ['deal terms', 'payment & backlink terms', 'terms offered'],
  Remarks: ['remarks', 'notes'],
  Categories: ['categories', 'category', 'niche', 'niches'],
};

const OUTREACH_MASTER_PATTERN_MATCHERS: Record<string, RegExp> = {
  'Stage 1 (20%)': /^stage\s*1(?:\s*\(|$|\s+offer)/i,
  'Stage 2 (35%)': /^stage\s*2(?:\s*\(|$|\s+offer)/i,
  'Stage 3 / Counter': /^stage\s*3(?:\s*\/|\s+quoted|\s+rate|$)/i,
};

const FINAL_RESULTS_HEADER_ALIASES: Record<string, string[]> = {
  'Website URL': ['website url', 'url', 'website', 'site url'],
  'Domain Name': ['domain name', 'domain'],
  Country: ['country', 'country name'],
  DA: ['da', 'domain authority'],
  PA: ['pa', 'page authority'],
  Traffic: ['traffic', 'monthly traffic', 'organic traffic'],
  'Final Price': ['final price', 'agreed price', 'deal price'],
  'Quoted Price': ['quoted price'],
  Category: ['category', 'categories', 'niche', 'niches'],
};

export interface HeaderColumnMapResult {
  headerRow: string[];
  columnIndexByHeader: Record<string, number>;
  headersChanged: boolean;
  wasEmptySheet: boolean;
}

export function buildHeaderColumnMap(
  existingHeaderRow: string[],
  requiredHeaders: readonly string[],
  aliases: Record<string, string[]>,
  patternMatchers?: Record<string, RegExp>
): HeaderColumnMapResult {
  const cleanedExisting = existingHeaderRow.map((cell) => (cell ?? '').trim());
  const hasAnyHeader = cleanedExisting.some((cell) => Boolean(cell));

  if (!hasAnyHeader) {
    const headerRow = Array.from(requiredHeaders);
    const columnIndexByHeader: Record<string, number> = {};
    headerRow.forEach((h, idx) => {
      columnIndexByHeader[h] = idx;
    });
    return {
      headerRow,
      columnIndexByHeader,
      headersChanged: true,
      wasEmptySheet: true,
    };
  }

  const normalizedExisting = cleanedExisting.map(normalizeHeaderName);
  const headerRow = [...cleanedExisting];
  const columnIndexByHeader: Record<string, number> = {};
  const usedIndices = new Set<number>();
  let headersChanged = false;

  // Pass 1: exact canonical match
  for (const canonical of requiredHeaders) {
    const normCanonical = normalizeHeaderName(canonical);
    const idx = normalizedExisting.findIndex(
      (h, colIdx) => !usedIndices.has(colIdx) && h === normCanonical
    );
    if (idx !== -1) {
      columnIndexByHeader[canonical] = idx;
      usedIndices.add(idx);
    }
  }

  // Pass 2: alias or regex pattern match (preserve existing sheet column positions)
  for (const canonical of requiredHeaders) {
    if (columnIndexByHeader[canonical] !== undefined) continue;
    const candidateAliases = (aliases[canonical] || []).map(normalizeHeaderName);
    let idx = normalizedExisting.findIndex(
      (h, colIdx) => !usedIndices.has(colIdx) && candidateAliases.includes(h)
    );
    if (idx === -1 && patternMatchers?.[canonical]) {
      const rx = patternMatchers[canonical];
      idx = normalizedExisting.findIndex(
        (h, colIdx) => !usedIndices.has(colIdx) && rx.test(h)
      );
    }
    if (idx !== -1) {
      columnIndexByHeader[canonical] = idx;
      usedIndices.add(idx);
    }
  }

  // Pass 3: append any missing required columns at the end without shifting existing columns
  for (const canonical of requiredHeaders) {
    if (columnIndexByHeader[canonical] !== undefined) continue;
    const newIdx = headerRow.length;
    headerRow.push(canonical);
    columnIndexByHeader[canonical] = newIdx;
    usedIndices.add(newIdx);
    headersChanged = true;
  }

  return {
    headerRow,
    columnIndexByHeader,
    headersChanged,
    wasEmptySheet: false,
  };
}

export function isBlankOrUnavailableValue(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  const s = String(value).trim();
  if (!s) return true;
  const lower = s.toLowerCase();
  return (
    lower === 'unknown' ||
    lower === 'not found' ||
    lower === 'unscored' ||
    lower === 'n/a' ||
    lower === 'none' ||
    lower === '—' ||
    lower === '-'
  );
}

export function pickPreservingExisting(
  incomingValue: string | number | null | undefined,
  existingCell: string | undefined,
  fallback = ''
): string | number {
  const existingTrimmed = (existingCell || '').trim();
  if (typeof incomingValue === 'number') {
    if (Number.isFinite(incomingValue)) return incomingValue;
    return existingTrimmed || fallback;
  }
  const incomingStr =
    incomingValue !== undefined && incomingValue !== null
      ? String(incomingValue).trim()
      : '';
  if (!isBlankOrUnavailableValue(incomingStr)) {
    return incomingStr;
  }
  if (!isBlankOrUnavailableValue(existingTrimmed)) {
    return existingTrimmed;
  }
  return incomingStr || existingTrimmed || fallback;
}

function pickStatusPreservingProgress(
  incomingStatus: string | undefined,
  existingCell: string | undefined,
  initialStatuses: string[],
  defaultStatus: string
): string {
  const incoming = (incomingStatus || '').trim();
  const existing = (existingCell || '').trim();
  const initialSet = new Set(initialStatuses.map((s) => s.toLowerCase()));

  if (incoming && !initialSet.has(incoming.toLowerCase())) {
    return incoming;
  }
  if (existing && !initialSet.has(existing.toLowerCase())) {
    return existing;
  }
  return incoming || existing || defaultStatus;
}

export function isFinalizedDealSite(site: WebsiteRow): boolean {
  const stage = (site.negotiationStage || '').trim();
  const outcome = (site.negotiationOutcome || '').trim();
  const dealStatus = (site.dealStatus || '').trim();
  if (
    stage === 'Negotiation Rejected' ||
    outcome === 'Negotiation Rejected' ||
    dealStatus === 'Negotiation Rejected' ||
    site.optedOut
  ) {
    return false;
  }
  return (
    stage === 'Deal Confirmed' ||
    stage === 'Spreadsheet Archived' ||
    stage === 'Finalized' ||
    outcome === 'Deal Confirmed' ||
    outcome === 'Spreadsheet Archived' ||
    dealStatus === 'Deal Confirmed' ||
    dealStatus === 'Spreadsheet Archived' ||
    Boolean((site.dealConfirmedAtPKT || '').trim()) ||
    Boolean((site.spreadsheetVerifiedAtPKT || '').trim())
  );
}

function formatMasterNegotiationValue(row: WebsiteRow): string {
  const stage = (row.negotiationStage || '').trim();
  const outcome = (row.negotiationOutcome || '').trim();
  const status = (row.dealStatus || '').trim();
  if (stage === 'Spreadsheet Archived' || row.spreadsheetVerifiedAtPKT) {
    return 'Spreadsheet Archived';
  }
  if (stage === 'Deal Confirmed' || row.dealConfirmedAtPKT) {
    return 'Deal Confirmed';
  }
  if (stage === 'Negotiation Rejected' || outcome === 'Negotiation Rejected' || row.optedOut) {
    return 'Negotiation Rejected';
  }
  if (stage === 'Manual Review Required') return 'Manual Review Required';
  if (stage === 'Deal Confirmation Queued') return 'Deal Confirmation Queued';
  if (stage === 'Accepted' || outcome === 'Accepted') return 'Accepted';
  if (stage === 'Awaiting Final Approval') return 'Accepted — Pending Confirmation';
  if (stage === 'Counteroffer Received') return 'Counteroffer Received';
  if (stage.startsWith('Stage 3') || stage === 'Stage 3 Sent') return 'Stage 3 Sent';
  if (stage.startsWith('Stage 2') || stage === 'Stage 2 Sent') return 'Stage 2 Sent';
  if (stage.startsWith('Stage 1') || stage === 'Stage 1 Sent') return 'Stage 1 Sent';
  if (stage && stage !== 'None') return stage;
  if (status && status !== 'Not Started') return status;
  if (row.emailStatus === 'Sent') return 'Initial Contact Sent';
  return 'Not Started';
}

function parseNegotiationFromSheetCell(rawNegotiation: string): {
  negotiationStage: WebsiteRow['negotiationStage'];
  negotiationOutcome: WebsiteRow['negotiationOutcome'];
  dealStatus: string;
} {
  const val = (rawNegotiation || '').trim();
  const lower = val.toLowerCase();
  if (!val || lower === 'not started' || lower === 'none') {
    return {
      negotiationStage: 'None',
      negotiationOutcome: 'In Progress',
      dealStatus: '',
    };
  }
  if (lower.includes('spreadsheet archived')) {
    return {
      negotiationStage: 'Spreadsheet Archived',
      negotiationOutcome: 'Spreadsheet Archived',
      dealStatus: 'Spreadsheet Archived',
    };
  }
  if (lower.includes('deal confirmed')) {
    return {
      negotiationStage: 'Deal Confirmed',
      negotiationOutcome: 'Deal Confirmed',
      dealStatus: 'Deal Confirmed',
    };
  }
  if (lower.includes('rejected')) {
    return {
      negotiationStage: 'Negotiation Rejected',
      negotiationOutcome: 'Negotiation Rejected',
      dealStatus: 'Negotiation Rejected',
    };
  }
  if (lower.includes('manual review')) {
    return {
      negotiationStage: 'Manual Review Required',
      negotiationOutcome: 'Manual Review Required',
      dealStatus: 'Manual Review Required',
    };
  }
  if (lower.includes('deal confirmation queued')) {
    return {
      negotiationStage: 'Deal Confirmation Queued',
      negotiationOutcome: 'Accepted',
      dealStatus: 'Deal Confirmation Queued',
    };
  }
  if (lower.includes('accepted')) {
    return {
      negotiationStage: 'Accepted',
      negotiationOutcome: 'Accepted',
      dealStatus: val,
    };
  }
  if (lower.includes('counteroffer')) {
    return {
      negotiationStage: 'Counteroffer Received',
      negotiationOutcome: 'Counteroffer Received',
      dealStatus: 'Counteroffer Received',
    };
  }
  if (lower.includes('stage 3')) {
    return {
      negotiationStage: 'Stage 3 Sent',
      negotiationOutcome: 'Stage 3 Sent',
      dealStatus: 'Stage 3 Sent',
    };
  }
  if (lower.includes('stage 2')) {
    return {
      negotiationStage: 'Stage 2 Sent',
      negotiationOutcome: 'Stage 2 Sent',
      dealStatus: 'Stage 2 Sent',
    };
  }
  if (lower.includes('stage 1')) {
    return {
      negotiationStage: 'Stage 1 Sent',
      negotiationOutcome: 'Stage 1 Sent',
      dealStatus: 'Stage 1 Sent',
    };
  }
  return {
    negotiationStage: (val as WebsiteRow['negotiationStage']) || 'None',
    negotiationOutcome: 'In Progress',
    dealStatus: val,
  };
}

function buildStage3CounterCell(row: WebsiteRow): string {
  const s3 = (row.negotiationStage3Rate || '').trim();
  const counter = (row.publisherCounteroffer || '').trim();
  if (s3 && counter) {
    return s3.toLowerCase() === counter.toLowerCase()
      ? counter
      : `${s3} / ${counter}`;
  }
  return counter || s3 || '';
}

function buildDealTermsCell(row: WebsiteRow): string {
  const parts = [row.backlinkTerms, row.paymentMethod, row.termsOffered]
    .map((p) => (p || '').trim())
    .filter(Boolean);
  const deduped: string[] = [];
  for (const part of parts) {
    if (!deduped.some((existing) => existing.toLowerCase() === part.toLowerCase())) {
      deduped.push(part);
    }
  }
  return deduped.join(' · ');
}

async function sheetsFetch<T>(
  token: string,
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const res = await fetch(`${SHEETS_BASE}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });

  if (!res.ok) {
    const errText = await res.text();
    const contentType = res.headers.get('content-type') || '';
    let msg = `Google Sheets API error (${res.status})`;
    if (isHtmlPayload(contentType, errText)) {
      msg = `Google Sheets API returned an HTML error page (${res.status}). Please retry in a moment.`;
    } else {
      try {
        const parsed = JSON.parse(errText) as { error?: { message?: string } };
        if (parsed.error?.message) msg = parsed.error.message;
      } catch {
        if (errText) msg = errText;
      }
    }
    if (res.status === 401) {
      msg = 'Google session expired or unauthorized. Click "Sign in with Google" to reconnect.';
    } else if (res.status === 403 && msg.toLowerCase().includes('permission')) {
      msg = 'Permission denied for this Google Sheet. Make sure your signed-in Google account has edit access and Sheets permission was granted.';
    }
    throw new Error(msg);
  }

  return parseJsonResponse<T>(res, 'Google Sheets API');
}

export interface SpreadsheetMetadata {
  spreadsheetId: string;
  title: string;
  tabs: Array<{ sheetId: number; title: string; rowCount: number }>;
}

export async function fetchSpreadsheetMetadata(
  token: string,
  rawIdOrUrl: string
): Promise<SpreadsheetMetadata> {
  const spreadsheetId = extractSpreadsheetId(rawIdOrUrl);
  if (!spreadsheetId) throw new Error('Enter a valid Google Sheet URL or ID.');

  const data = await sheetsFetch<{
    spreadsheetId: string;
    properties: { title: string };
    sheets: Array<{
      properties: {
        sheetId: number;
        title: string;
        gridProperties?: { rowCount?: number };
      };
    }>;
  }>(
    token,
    `/${encodeURIComponent(spreadsheetId)}?fields=spreadsheetId,properties.title,sheets.properties`
  );

  return {
    spreadsheetId: data.spreadsheetId,
    title: data.properties.title,
    tabs: (data.sheets || []).map((s) => ({
      sheetId: s.properties.sheetId,
      title: s.properties.title,
      rowCount: s.properties.gridProperties?.rowCount ?? 1000,
    })),
  };
}

export async function hasSpreadsheetTab(
  token: string,
  spreadsheetId: string,
  tabTitle: string
): Promise<boolean> {
  const meta = await fetchSpreadsheetMetadata(token, spreadsheetId);
  return meta.tabs.some(
    (t) => t.title.toLowerCase() === tabTitle.trim().toLowerCase()
  );
}

export async function createOutreachSpreadsheet(
  token: string,
  title: string
): Promise<SpreadsheetMetadata> {
  const data = await sheetsFetch<{
    spreadsheetId: string;
    properties: { title: string };
    sheets: Array<{
      properties: { sheetId: number; title: string };
    }>;
  }>(token, '', {
    method: 'POST',
    body: JSON.stringify({
      properties: {
        title: title || 'Guest Post Outreach Master',
        timeZone: 'Asia/Karachi',
      },
      sheets: [
        { properties: { title: 'Outreach Master' } },
        { properties: { title: 'Final Results' } },
      ],
    }),
  });

  await Promise.all([
    sheetsFetch(
      token,
      `/${encodeURIComponent(data.spreadsheetId)}/values/${encodeURIComponent("'Outreach Master'!A1")}?valueInputOption=USER_ENTERED`,
      {
        method: 'PUT',
        body: JSON.stringify({ values: [Array.from(SHEET_MASTER_HEADERS)] }),
      }
    ),
    sheetsFetch(
      token,
      `/${encodeURIComponent(data.spreadsheetId)}/values/${encodeURIComponent("'Final Results'!A1")}?valueInputOption=USER_ENTERED`,
      {
        method: 'PUT',
        body: JSON.stringify({ values: [Array.from(FINAL_RESULTS_HEADERS)] }),
      }
    ),
  ]);

  return {
    spreadsheetId: data.spreadsheetId,
    title: data.properties.title,
    tabs: data.sheets.map((s) => ({
      sheetId: s.properties.sheetId,
      title: s.properties.title,
      rowCount: 1000,
    })),
  };
}

export async function ensureTabExists(
  token: string,
  spreadsheetId: string,
  tabTitle: string
): Promise<void> {
  const meta = await fetchSpreadsheetMetadata(token, spreadsheetId);
  const exists = meta.tabs.some(
    (t) => t.title.toLowerCase() === tabTitle.trim().toLowerCase()
  );
  if (exists) return;

  await sheetsFetch(token, `/${encodeURIComponent(spreadsheetId)}:batchUpdate`, {
    method: 'POST',
    body: JSON.stringify({
      requests: [{ addSheet: { properties: { title: tabTitle.trim() } } }],
    }),
  });
}

const LEGACY_MASTER_REPLACED_HEADERS = new Set([
  'no.',
  'no',
  'website url',
  'url',
  'website',
  'terms offered',
  'next follow-up date',
  'secondary emails',
  'language',
  'gmail thread id',
  'follow-up count',
  'sender account',
  'negotiation stage',
  'negotiation response',
  'negotiation status',
  'stage 3 quoted rate',
  'publisher counteroffer',
  'payment & backlink terms',
  'deal confirmed date',
  'fit score',
  'fit',
]);

async function alignTabColumnsToSequence(
  token: string,
  spreadsheetId: string,
  tabName: string,
  requiredHeaders: readonly string[],
  aliases: Record<string, string[]>,
  patternMatchers?: Record<string, RegExp>,
  isMasterSheet = false
): Promise<HeaderColumnMapResult> {
  await ensureTabExists(token, spreadsheetId, tabName);
  const quotedTab = `'${tabName.replace(/'/g, "''")}'`;

  const headerRes = await sheetsFetch<{ values?: string[][] }>(
    token,
    `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${quotedTab}!A1:ZZ1`)}`
  );

  const firstRow = headerRes.values?.[0] || [];
  const hasAnyHeader = firstRow.some((cell) => Boolean((cell ?? '').trim()));

  if (!hasAnyHeader) {
    const freshHeaders = Array.from(requiredHeaders);
    const endCol = colIndexToLetter(Math.max(0, freshHeaders.length - 1));
    await sheetsFetch(
      token,
      `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${quotedTab}!A1:${endCol}1`)}?valueInputOption=USER_ENTERED`,
      {
        method: 'PUT',
        body: JSON.stringify({ values: [freshHeaders] }),
      }
    );
    const columnIndexByHeader: Record<string, number> = {};
    freshHeaders.forEach((h, idx) => {
      columnIndexByHeader[h] = idx;
    });
    return {
      headerRow: freshHeaders,
      columnIndexByHeader,
      headersChanged: true,
      wasEmptySheet: true,
    };
  }

  const alreadyAligned = requiredHeaders.every(
    (h, idx) => normalizeHeaderName(firstRow[idx] || '') === normalizeHeaderName(h)
  );
  if (alreadyAligned) {
    return buildHeaderColumnMap(firstRow, requiredHeaders, aliases, patternMatchers);
  }

  // Existing sheet has legacy or out-of-order columns — migrate data cleanly into exact required sequence
  const fullData = await sheetsFetch<{ values?: string[][] }>(
    token,
    `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${quotedTab}!A:ZZ`)}`
  );
  const existingValues = fullData.values || [firstRow];
  const rawHeaders = existingValues[0] || firstRow;
  const oldMap = buildHeaderColumnMap(
    rawHeaders,
    requiredHeaders,
    aliases,
    patternMatchers
  );

  const usedOldIndices = new Set<number>();
  for (const canonical of requiredHeaders) {
    const oldIdx = oldMap.columnIndexByHeader[canonical];
    if (oldIdx !== undefined && oldIdx < rawHeaders.length) {
      usedOldIndices.add(oldIdx);
    }
  }

  const normalizedRawHeaders = rawHeaders.map(normalizeHeaderName);
  const legacyUrlCol = normalizedRawHeaders.findIndex((h) =>
    ['website url', 'url', 'website'].includes(h)
  );
  const legacyStage3Col = normalizedRawHeaders.findIndex(
    (h) => h === 'stage 3 quoted rate'
  );
  const legacyCounterCol = normalizedRawHeaders.findIndex(
    (h) => h === 'publisher counteroffer' || h === 'counteroffer'
  );
  const legacyPayTermsCol = normalizedRawHeaders.findIndex(
    (h) => h === 'payment & backlink terms'
  );
  const legacyTermsCol = normalizedRawHeaders.findIndex((h) => h === 'terms offered');

  const customExtraCols: Array<{ oldIdx: number; header: string }> = [];
  rawHeaders.forEach((h, idx) => {
    const clean = (h ?? '').trim();
    if (!clean || usedOldIndices.has(idx)) return;
    if (isMasterSheet && LEGACY_MASTER_REPLACED_HEADERS.has(normalizeHeaderName(clean))) {
      return;
    }
    customExtraCols.push({ oldIdx: idx, header: clean });
  });

  const newHeaderRow = [
    ...Array.from(requiredHeaders),
    ...customExtraCols.map((c) => c.header),
  ];

  const migratedRows: string[][] = [newHeaderRow];
  for (let rIdx = 1; rIdx < existingValues.length; rIdx++) {
    const oldRow = existingValues[rIdx] || [];
    const newRow: string[] = [];

    for (const canonical of requiredHeaders) {
      const oldIdx = oldMap.columnIndexByHeader[canonical];
      let cellVal =
        oldIdx !== undefined && oldIdx < rawHeaders.length
          ? (oldRow[oldIdx] ?? '').trim()
          : '';

      if (isMasterSheet && canonical === 'Domain Name' && !cellVal && legacyUrlCol !== -1) {
        const fallbackUrl = (oldRow[legacyUrlCol] ?? '').trim();
        if (fallbackUrl) {
          cellVal = normalizeDomainKey(fallbackUrl) || fallbackUrl;
        }
      }

      if (isMasterSheet && canonical === 'Stage 3 / Counter') {
        const s3 = legacyStage3Col !== -1 ? (oldRow[legacyStage3Col] ?? '').trim() : '';
        const counter =
          legacyCounterCol !== -1 ? (oldRow[legacyCounterCol] ?? '').trim() : '';
        if (s3 && counter) {
          cellVal =
            s3.toLowerCase() === counter.toLowerCase() ? counter : `${s3} / ${counter}`;
        } else if (s3 || counter) {
          cellVal = counter || s3;
        }
      }

      if (isMasterSheet && canonical === 'Deal Terms') {
        const pay = legacyPayTermsCol !== -1 ? (oldRow[legacyPayTermsCol] ?? '').trim() : '';
        const terms = legacyTermsCol !== -1 ? (oldRow[legacyTermsCol] ?? '').trim() : '';
        if (pay || terms) {
          const combined = [pay, terms].filter(Boolean);
          const deduped: string[] = [];
          for (const part of combined) {
            if (!deduped.some((x) => x.toLowerCase() === part.toLowerCase())) {
              deduped.push(part);
            }
          }
          if (deduped.length > 0) cellVal = deduped.join(' · ');
        }
      }

      newRow.push(cellVal);
    }

    for (const extra of customExtraCols) {
      newRow.push(oldRow[extra.oldIdx] ?? '');
    }

    migratedRows.push(newRow);
  }

  await sheetsFetch(
    token,
    `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${quotedTab}!A:ZZ`)}:clear`,
    { method: 'POST', body: JSON.stringify({}) }
  );

  await sheetsFetch(
    token,
    `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${quotedTab}!A1`)}?valueInputOption=USER_ENTERED`,
    {
      method: 'PUT',
      body: JSON.stringify({ values: migratedRows }),
    }
  );

  const columnIndexByHeader: Record<string, number> = {};
  requiredHeaders.forEach((h, idx) => {
    columnIndexByHeader[h] = idx;
  });

  return {
    headerRow: newHeaderRow,
    columnIndexByHeader,
    headersChanged: true,
    wasEmptySheet: false,
  };
}

export async function ensureOutreachMasterTab(
  token: string,
  spreadsheetId: string,
  workingTabName = 'Outreach Master'
): Promise<HeaderColumnMapResult> {
  const tabName = (workingTabName || 'Outreach Master').trim() || 'Outreach Master';
  return alignTabColumnsToSequence(
    token,
    spreadsheetId,
    tabName,
    SHEET_MASTER_HEADERS,
    OUTREACH_MASTER_HEADER_ALIASES,
    OUTREACH_MASTER_PATTERN_MATCHERS,
    true
  );
}

export async function ensureFinalResultsTab(
  token: string,
  spreadsheetId: string,
  finalResultsTabName = 'Final Results'
): Promise<HeaderColumnMapResult> {
  const tabName = (finalResultsTabName || 'Final Results').trim() || 'Final Results';
  return alignTabColumnsToSequence(
    token,
    spreadsheetId,
    tabName,
    FINAL_RESULTS_HEADERS,
    FINAL_RESULTS_HEADER_ALIASES,
    undefined,
    false
  );
}

export async function readSheetColumnA(
  token: string,
  spreadsheetId: string,
  tabName: string
): Promise<string[]> {
  const range = `'${tabName.replace(/'/g, "''")}'!A:Z`;
  const data = await sheetsFetch<{ values?: string[][] }>(
    token,
    `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}`
  );

  const values = data.values || [];
  if (values.length === 0) return [];

  const headerCells = (values[0] || []).map(normalizeHeaderName);
  const urlColIdx = headerCells.findIndex((h) =>
    ['website url', 'url', 'website', 'domain name', 'domain', 'site', 'sitio web', 'original input'].includes(h)
  );
  const hasHeader = urlColIdx !== -1;
  const targetCol = urlColIdx !== -1 ? urlColIdx : 0;

  const urls: string[] = [];
  for (let i = hasHeader ? 1 : 0; i < values.length; i++) {
    const cell = (values[i]?.[targetCol] || '').trim();
    if (!cell) continue;
    urls.push(cell);
  }
  return urls;
}

function parseSheetOptionalNumber(raw?: string): number | null | undefined {
  const s = (raw || '').trim();
  if (!s) return undefined;
  const cleaned = s.replace(/,/g, '').replace(/\s+/g, '');
  const kMatch = cleaned.match(/^(\d+(?:\.\d+)?)k$/i);
  if (kMatch) return Math.round(Number(kMatch[1]) * 1000);
  const mMatch = cleaned.match(/^(\d+(?:\.\d+)?)m$/i);
  if (mMatch) return Math.round(Number(mMatch[1]) * 1000000);
  const n = Number(cleaned.replace(/[^\d.]/g, ''));
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

export async function readSheetImportRows(
  token: string,
  spreadsheetId: string,
  tabName: string
): Promise<ImportedSiteInput[]> {
  const range = `'${tabName.replace(/'/g, "''")}'!A:ZZ`;
  const data = await sheetsFetch<{ values?: string[][] }>(
    token,
    `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}`
  );

  const values = data.values || [];
  if (values.length === 0) return [];

  const headerCells = (values[0] || []).map(normalizeHeaderName);
  const findCol = (names: string[]): number =>
    headerCells.findIndex((h) => names.includes(h));

  const urlHeaderIdx = findCol([
    'website url',
    'url',
    'website',
    'domain name',
    'domain',
    'site',
    'sitio web',
    'original input',
  ]);
  const isMasterNoCol =
    (headerCells[0] === 'no.' || headerCells[0] === 'no') && urlHeaderIdx === 1;
  const hasHeader =
    urlHeaderIdx !== -1 ||
    isMasterNoCol ||
    headerCells.some((h) => ['category', 'categories', 'country', 'da', 'pa', 'traffic'].includes(h));

  const urlCol = urlHeaderIdx !== -1 ? urlHeaderIdx : isMasterNoCol ? 1 : 0;
  const catCol = findCol(['categories', 'category', 'niche', 'niches']);
  const countryCol = findCol(['country', 'country name']);
  const daCol = findCol(['da', 'domain authority']);
  const paCol = findCol(['pa', 'page authority']);
  const trafficCol = findCol(['traffic', 'monthly traffic', 'organic traffic']);

  const startRow = hasHeader ? 1 : 0;
  const items: ImportedSiteInput[] = [];

  for (let i = startRow; i < values.length; i++) {
    const r = values[i] || [];
    const cell = (r[urlCol] || '').trim();
    if (!cell) continue;
    const categories =
      catCol !== -1 ? parseCategories(r[catCol] || '', { canonicalOnly: false }) : undefined;
    const countryRaw = countryCol !== -1 ? (r[countryCol] || '').trim() : '';
    const da = daCol !== -1 ? parseSheetOptionalNumber(r[daCol]) : undefined;
    const pa = paCol !== -1 ? parseSheetOptionalNumber(r[paCol]) : undefined;
    const monthlyTraffic =
      trafficCol !== -1 ? parseSheetOptionalNumber(r[trafficCol]) : undefined;

    items.push({
      url: cell,
      ...(countryRaw ? { country: normalizeCountryName(countryRaw) } : {}),
      ...(categories && categories.length > 0 ? { categories } : {}),
      ...(da !== undefined ? { da } : {}),
      ...(pa !== undefined ? { pa } : {}),
      ...(monthlyTraffic !== undefined ? { monthlyTraffic } : {}),
    });
  }

  return items;
}

export async function appendOriginalDataRows(
  token: string,
  spreadsheetId: string,
  originalTabName: string,
  rows: OriginalDataRow[],
  options: { onlyIfExists?: boolean } = {}
): Promise<void> {
  if (rows.length === 0) return;
  if (options.onlyIfExists) {
    const exists = await hasSpreadsheetTab(token, spreadsheetId, originalTabName);
    if (!exists) return;
  } else {
    await ensureTabExists(token, spreadsheetId, originalTabName);
  }

  const quotedTab = `'${originalTabName.replace(/'/g, "''")}'`;
  const existing = await sheetsFetch<{ values?: string[][] }>(
    token,
    `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${quotedTab}!A1:G2`)}`
  );

  if (!existing.values || existing.values.length === 0) {
    await sheetsFetch(
      token,
      `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${quotedTab}!A1`)}?valueInputOption=USER_ENTERED`,
      {
        method: 'PUT',
        body: JSON.stringify({
          values: [
            [
              'No.',
              'Original Input',
              'Normalized URL',
              'Domain Name',
              'Duplicate Status',
              'Imported At (PKT)',
              'Source',
            ],
          ],
        }),
      }
    );
  }

  const payloadRows = rows.map((r) => [
    r.rowNumber,
    r.rawInput,
    r.normalizedUrl,
    r.domainName,
    r.duplicateStatus,
    r.importedAtPKT,
    r.source,
  ]);

  await sheetsFetch(
    token,
    `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${quotedTab}!A:G`)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
    {
      method: 'POST',
      body: JSON.stringify({ values: payloadRows }),
    }
  );
}

export async function upsertFinalResultsToSheet(
  token: string,
  spreadsheetId: string,
  finalResultsTabName: string,
  rows: WebsiteRow[]
): Promise<{ updatedCount: number; appendedCount: number; eligibleCount: number }> {
  const tabName = (finalResultsTabName || 'Final Results').trim() || 'Final Results';
  const headerMeta = await ensureFinalResultsTab(token, spreadsheetId, tabName);
  const quotedTab = `'${tabName.replace(/'/g, "''")}'`;
  const colMap = headerMeta.columnIndexByHeader;
  const totalCols = Math.max(headerMeta.headerRow.length, FINAL_RESULTS_HEADERS.length);
  const lastColLetter = colIndexToLetter(totalCols - 1);

  const finalizedRows = rows.filter(isFinalizedDealSite);
  if (finalizedRows.length === 0) {
    return { updatedCount: 0, appendedCount: 0, eligibleCount: 0 };
  }

  const existing = await sheetsFetch<{ values?: string[][] }>(
    token,
    `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${quotedTab}!A:ZZ`)}`
  );

  const existingValues = existing.values || [];
  const domainCol = colMap['Domain Name'];
  const urlCol = colMap['Website URL'];
  const countryCol = colMap['Country'];
  const daCol = colMap['DA'];
  const paCol = colMap['PA'];
  const trafficCol = colMap['Traffic'];
  const finalPriceCol = colMap['Final Price'];
  const quotedPriceCol = colMap['Quoted Price'];
  const categoryCol = colMap['Category'];

  const domainRowMap = new Map<string, { rowNum: number; existingRow: string[] }>();
  const urlRowMap = new Map<string, { rowNum: number; existingRow: string[] }>();

  for (let i = 1; i < existingValues.length; i++) {
    const existingRow = existingValues[i] || [];
    const domainKey = normalizeDomainKey(existingRow[domainCol] || '');
    const urlKey = normalizeUrlKey(existingRow[urlCol] || '');
    const urlDomainKey = normalizeDomainKey(existingRow[urlCol] || '');
    const resolvedDomain = domainKey || urlDomainKey;

    if (resolvedDomain && !domainRowMap.has(resolvedDomain)) {
      domainRowMap.set(resolvedDomain, { rowNum: i + 1, existingRow });
    }
    if (urlKey && !urlRowMap.has(urlKey)) {
      urlRowMap.set(urlKey, { rowNum: i + 1, existingRow });
    }
  }

  const updates: Array<{ range: string; values: Array<Array<string | number>> }> = [];
  const appends: Array<Array<string | number>> = [];

  for (const row of finalizedRows) {
    const domainKey = normalizeDomainKey(row.domainName || row.websiteUrl);
    const urlKey = normalizeUrlKey(row.websiteUrl || row.domainName);
    if (!domainKey && !urlKey) continue;

    const matched =
      (domainKey ? domainRowMap.get(domainKey) : undefined) ||
      (urlKey ? urlRowMap.get(urlKey) : undefined);

    const prev = matched?.existingRow || [];
    const rowWidth = Math.max(totalCols, prev.length);
    const rowValues: Array<string | number> = Array.from({ length: rowWidth }, (_, idx) =>
      prev[idx] !== undefined ? prev[idx] : ''
    );

    const siteCats = getSiteCategories(row);
    const categoriesValue =
      siteCats.length > 0
        ? formatCategoriesString(siteCats)
        : !isBlankOrUnavailableValue(prev[categoryCol])
          ? prev[categoryCol]
          : 'Unknown';

    rowValues[urlCol] = pickPreservingExisting(row.websiteUrl, prev[urlCol]);
    rowValues[domainCol] = pickPreservingExisting(row.domainName, prev[domainCol]);
    rowValues[countryCol] = normalizeCountryName(
      String(pickPreservingExisting(row.country, prev[countryCol], 'Unknown'))
    );
    rowValues[daCol] =
      row.da !== undefined && row.da !== null
        ? row.da
        : prev[daCol] ?? '';
    rowValues[paCol] =
      row.pa !== undefined && row.pa !== null
        ? row.pa
        : prev[paCol] ?? '';
    rowValues[trafficCol] =
      row.monthlyTraffic !== undefined && row.monthlyTraffic !== null
        ? row.monthlyTraffic
        : prev[trafficCol] ?? '';
    rowValues[finalPriceCol] = pickPreservingExisting(row.finalPrice, prev[finalPriceCol]);
    rowValues[quotedPriceCol] = pickPreservingExisting(row.quotedPrice, prev[quotedPriceCol]);
    rowValues[categoryCol] = categoriesValue;

    if (matched && matched.rowNum > 1) {
      const endLetter = colIndexToLetter(rowValues.length - 1);
      updates.push({
        range: `${quotedTab}!A${matched.rowNum}:${endLetter}${matched.rowNum}`,
        values: [rowValues],
      });
    } else if (!matched) {
      if (domainKey) domainRowMap.set(domainKey, { rowNum: -1, existingRow: [] });
      if (urlKey) urlRowMap.set(urlKey, { rowNum: -1, existingRow: [] });
      appends.push(rowValues);
    }
  }

  if (updates.length > 0) {
    await sheetsFetch(
      token,
      `/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`,
      {
        method: 'POST',
        body: JSON.stringify({
          valueInputOption: 'USER_ENTERED',
          data: updates,
        }),
      }
    );
  }

  if (appends.length > 0) {
    await sheetsFetch(
      token,
      `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${quotedTab}!A:${lastColLetter}`)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
      {
        method: 'POST',
        body: JSON.stringify({ values: appends }),
      }
    );
  }

  return {
    updatedCount: updates.length,
    appendedCount: appends.length,
    eligibleCount: finalizedRows.length,
  };
}

export async function readMasterRows(
  token: string,
  spreadsheetId: string,
  workingTabName: string
): Promise<WebsiteRow[]> {
  await ensureTabExists(token, spreadsheetId, workingTabName);
  const quotedTab = `'${workingTabName.replace(/'/g, "''")}'`;
  const data = await sheetsFetch<{ values?: string[][] }>(
    token,
    `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${quotedTab}!A:ZZ`)}`
  );

  const values = data.values || [];
  if (values.length === 0) return [];

  if (values.length === 1 && values[0]?.[0] && values[0][0].includes('.')) {
    const firstHeader = normalizeHeaderName(values[0][0]);
    if (firstHeader !== 'domain name' && firstHeader !== 'website url') {
      const norm = normalizeWebsiteUrl(values[0][0]);
      if (norm.valid) {
        return [
          {
            id: `site-${norm.domainName}`,
            no: 1,
            websiteUrl: norm.websiteUrl,
            domainName: norm.domainName,
            country: 'Unknown',
            category: 'Unknown',
            da: null,
            pa: null,
            monthlyTraffic: null,
            contactEmail: '',
            secondaryEmails: '',
            researchStatus: 'Pending',
            emailSentDate: '',
            emailStatus: 'Not Started',
            remarks: 'Imported from Google Sheet',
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
          },
        ];
      }
    }
  }

  if (values.length <= 1) return [];

  const headerMeta = buildHeaderColumnMap(
    values[0] || [],
    SHEET_MASTER_HEADERS,
    OUTREACH_MASTER_HEADER_ALIASES,
    OUTREACH_MASTER_PATTERN_MATCHERS
  );
  const colMap = headerMeta.columnIndexByHeader;
  const normalizedRawHeaders = (values[0] || []).map(normalizeHeaderName);
  const findExtraCol = (names: string[]): number =>
    normalizedRawHeaders.findIndex((h) => names.includes(h));

  const legacyUrlCol = findExtraCol(['website url', 'url', 'website']);
  const legacySecondaryEmailsCol = findExtraCol(['secondary emails']);
  const legacyThreadIdCol = findExtraCol(['gmail thread id']);
  const legacyFollowUpCountCol = findExtraCol(['follow-up count']);
  const legacySenderAccountCol = findExtraCol(['sender account']);
  const legacyNextFollowUpCol = findExtraCol(['next follow-up date']);
  const legacyDealConfirmedDateCol = findExtraCol(['deal confirmed date']);
  const legacyNoCol = findExtraCol(['no.', 'no']);

  const rows: WebsiteRow[] = [];
  for (let i = 1; i < values.length; i++) {
    const r = values[i] || [];
    const domainCell = (r[colMap['Domain Name']] || '').trim();
    const rawUrlCell = legacyUrlCol !== -1 ? (r[legacyUrlCol] || '').trim() : '';
    const norm = normalizeWebsiteUrl(rawUrlCell || domainCell);
    const domain =
      domainCell || (norm.valid ? norm.domainName : rawUrlCell);
    if (!domain) continue;

    const rawCat = (r[colMap['Categories']] || '').trim();
    const parsedCats = parseCategories(rawCat, { canonicalOnly: false });
    const parsedNeg = parseNegotiationFromSheetCell(r[colMap['Negotiation']] || '');
    const stage3CounterRaw = (r[colMap['Stage 3 / Counter']] || '').trim();
    let stage3Rate = '';
    let counteroffer = '';
    if (stage3CounterRaw.includes('/')) {
      const parts = stage3CounterRaw.split('/').map((p) => p.trim()).filter(Boolean);
      stage3Rate = parts[0] || '';
      counteroffer = parts.slice(1).join(' / ') || parts[0] || '';
    } else if (stage3CounterRaw) {
      counteroffer = stage3CounterRaw;
    }

    const daVal = parseSheetOptionalNumber(r[colMap['DA']]);
    const paVal = parseSheetOptionalNumber(r[colMap['PA']]);
    const trafficVal = parseSheetOptionalNumber(r[colMap['Traffic']]);
    const dealTermsRaw = (r[colMap['Deal Terms']] || '').trim();
    const rawResearchStatus = (r[colMap['Research Status']] || '').trim();
    const normalizedResearchStatus: WebsiteRow['researchStatus'] =
      rawResearchStatus === 'Researched'
        ? 'Completed'
        : (rawResearchStatus as WebsiteRow['researchStatus']) || 'Pending';

    rows.push({
      id: `site-${normalizeDomainKey(domain) || domain.toLowerCase()}-${i}`,
      no:
        (legacyNoCol !== -1 ? Number(r[legacyNoCol]) : 0) || rows.length + 1,
      websiteUrl: norm.valid ? norm.websiteUrl : rawUrlCell || `https://${domain}`,
      domainName: norm.valid && !domain.includes('.') ? norm.domainName : domain,
      da: daVal ?? null,
      pa: paVal ?? null,
      monthlyTraffic: trafficVal ?? null,
      country: normalizeCountryName(r[colMap['Country']] || ''),
      category: formatCategoriesString(parsedCats),
      categories: parsedCats,
      contactEmail: (r[colMap['Contact Email']] || '').trim(),
      researchStatus: normalizedResearchStatus,
      emailSentDate: (r[colMap['Sent Date']] || '').trim(),
      emailStatus:
        ((r[colMap['Email Status']] || '').trim() as WebsiteRow['emailStatus']) ||
        'Not Started',
      remarks: (r[colMap['Remarks']] || '').trim(),
      replyStatus:
        ((r[colMap['Reply Status']] || '').trim() as WebsiteRow['replyStatus']) ||
        'No Reply',
      quotedPrice: (r[colMap['Quoted Price']] || '').trim(),
      finalPrice: (r[colMap['Final Price']] || '').trim(),
      negotiationStage: parsedNeg.negotiationStage,
      negotiationOffer: (r[colMap['Stage 1 (20%)']] || '').trim(),
      negotiationStage2Offer: (r[colMap['Stage 2 (35%)']] || '').trim(),
      negotiationStage3Rate: stage3Rate,
      publisherCounteroffer: counteroffer,
      negotiationResponse: '',
      negotiationOutcome: parsedNeg.negotiationOutcome,
      dealStatus: parsedNeg.dealStatus,
      dealConfirmedAtPKT:
        legacyDealConfirmedDateCol !== -1
          ? (r[legacyDealConfirmedDateCol] || '').trim()
          : '',
      termsOffered: dealTermsRaw,
      nextFollowUpDate:
        legacyNextFollowUpCol !== -1 ? (r[legacyNextFollowUpCol] || '').trim() : '',
      fitScore: 'Unscored',
      secondaryEmails:
        legacySecondaryEmailsCol !== -1
          ? (r[legacySecondaryEmailsCol] || '').trim()
          : '',
      language: 'en',
      gmailThreadId:
        legacyThreadIdCol !== -1 ? (r[legacyThreadIdCol] || '').trim() : '',
      gmailMessageId: '',
      followUpCount:
        legacyFollowUpCountCol !== -1
          ? Number(r[legacyFollowUpCountCol]) || 0
          : 0,
      senderAccount:
        legacySenderAccountCol !== -1
          ? (r[legacySenderAccountCol] || '').trim()
          : '',
      lastReplyDate: '',
      optedOut: false,
    });
  }

  return rows;
}

export async function syncMasterRowsToSheet(
  token: string,
  spreadsheetId: string,
  workingTabName: string,
  rows: WebsiteRow[]
): Promise<string> {
  const tabName = (workingTabName || 'Outreach Master').trim() || 'Outreach Master';
  const headerMeta = await ensureOutreachMasterTab(token, spreadsheetId, tabName);
  const quotedTab = `'${tabName.replace(/'/g, "''")}'`;
  const colMap = headerMeta.columnIndexByHeader;
  const totalCols = Math.max(headerMeta.headerRow.length, SHEET_MASTER_HEADERS.length);
  const lastColLetter = colIndexToLetter(totalCols - 1);

  const existing = await sheetsFetch<{ values?: string[][] }>(
    token,
    `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${quotedTab}!A:ZZ`)}`
  );

  const existingValues = existing.values || [];
  const normalizedRawHeaders = (existingValues[0] || headerMeta.headerRow).map(
    normalizeHeaderName
  );
  const optionalUrlCol = normalizedRawHeaders.findIndex((h) =>
    ['website url', 'url', 'website'].includes(h)
  );
  const domainCol = colMap['Domain Name'];

  const domainRowMap = new Map<string, { rowNum: number; existingRow: string[] }>();
  for (let i = 1; i < existingValues.length; i++) {
    const r = existingValues[i] || [];
    const domainFromCol = normalizeDomainKey(r[domainCol] || '');
    const domainFromUrl =
      optionalUrlCol !== -1 ? normalizeDomainKey(r[optionalUrlCol] || '') : '';
    const key = domainFromCol || domainFromUrl;
    if (key && !domainRowMap.has(key)) {
      domainRowMap.set(key, { rowNum: i + 1, existingRow: r });
    }
  }

  const updates: Array<{ range: string; values: Array<Array<string | number>> }> = [];
  const appends: Array<Array<string | number>> = [];

  for (const row of rows) {
    const domainKey = normalizeDomainKey(row.domainName || row.websiteUrl);
    if (!domainKey) continue;

    const matched = domainRowMap.get(domainKey);
    const prev = matched?.existingRow || [];
    const rowWidth = Math.max(totalCols, prev.length);
    const rowValues: Array<string | number> = Array.from({ length: rowWidth }, (_, idx) =>
      prev[idx] !== undefined ? prev[idx] : ''
    );

    const siteCats = getSiteCategories(row);
    const categoriesValue =
      siteCats.length > 0
        ? formatCategoriesString(siteCats)
        : !isBlankOrUnavailableValue(prev[colMap['Categories']])
          ? prev[colMap['Categories']]
          : 'Unknown';

    const resolvedResearchStatus =
      row.researchStatus === 'Researched' ? 'Completed' : row.researchStatus;

    rowValues[domainCol] = pickPreservingExisting(row.domainName, prev[domainCol]);
    rowValues[colMap['DA']] =
      row.da !== undefined && row.da !== null
        ? row.da
        : prev[colMap['DA']] ?? '';
    rowValues[colMap['PA']] =
      row.pa !== undefined && row.pa !== null
        ? row.pa
        : prev[colMap['PA']] ?? '';
    rowValues[colMap['Traffic']] =
      row.monthlyTraffic !== undefined && row.monthlyTraffic !== null
        ? row.monthlyTraffic
        : prev[colMap['Traffic']] ?? '';
    rowValues[colMap['Country']] = normalizeCountryName(
      String(pickPreservingExisting(row.country, prev[colMap['Country']], 'Unknown'))
    );
    rowValues[colMap['Research Status']] = pickStatusPreservingProgress(
      resolvedResearchStatus,
      prev[colMap['Research Status']],
      ['Pending', 'In Progress'],
      'Pending'
    );
    rowValues[colMap['Contact Email']] = pickPreservingExisting(
      row.contactEmail,
      prev[colMap['Contact Email']]
    );
    rowValues[colMap['Email Status']] = pickStatusPreservingProgress(
      row.emailStatus,
      prev[colMap['Email Status']],
      ['Not Started'],
      'Not Started'
    );
    rowValues[colMap['Sent Date']] = pickPreservingExisting(
      row.emailSentDate,
      prev[colMap['Sent Date']]
    );
    rowValues[colMap['Reply Status']] = pickStatusPreservingProgress(
      row.replyStatus,
      prev[colMap['Reply Status']],
      ['No Reply'],
      'No Reply'
    );
    rowValues[colMap['Quoted Price']] = pickPreservingExisting(
      row.quotedPrice,
      prev[colMap['Quoted Price']]
    );
    rowValues[colMap['Stage 1 (20%)']] = pickPreservingExisting(
      row.negotiationOffer,
      prev[colMap['Stage 1 (20%)']]
    );
    rowValues[colMap['Stage 2 (35%)']] = pickPreservingExisting(
      row.negotiationStage2Offer,
      prev[colMap['Stage 2 (35%)']]
    );
    rowValues[colMap['Stage 3 / Counter']] = pickPreservingExisting(
      buildStage3CounterCell(row),
      prev[colMap['Stage 3 / Counter']]
    );
    rowValues[colMap['Negotiation']] = pickStatusPreservingProgress(
      formatMasterNegotiationValue(row),
      prev[colMap['Negotiation']],
      ['Not Started', 'None'],
      'Not Started'
    );
    rowValues[colMap['Final Price']] = pickPreservingExisting(
      row.finalPrice,
      prev[colMap['Final Price']]
    );
    rowValues[colMap['Deal Terms']] = pickPreservingExisting(
      buildDealTermsCell(row),
      prev[colMap['Deal Terms']]
    );
    rowValues[colMap['Remarks']] = pickPreservingExisting(
      row.remarks,
      prev[colMap['Remarks']]
    );
    rowValues[colMap['Categories']] = categoriesValue;

    if (optionalUrlCol !== -1) {
      rowValues[optionalUrlCol] = pickPreservingExisting(
        row.websiteUrl,
        prev[optionalUrlCol]
      );
    }

    if (matched && matched.rowNum > 1) {
      const endLetter = colIndexToLetter(rowValues.length - 1);
      updates.push({
        range: `${quotedTab}!A${matched.rowNum}:${endLetter}${matched.rowNum}`,
        values: [rowValues],
      });
    } else if (!matched) {
      domainRowMap.set(domainKey, { rowNum: -1, existingRow: [] });
      appends.push(rowValues);
    }
  }

  if (updates.length > 0) {
    await sheetsFetch(
      token,
      `/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`,
      {
        method: 'POST',
        body: JSON.stringify({
          valueInputOption: 'USER_ENTERED',
          data: updates,
        }),
      }
    );
  }

  if (appends.length > 0) {
    await sheetsFetch(
      token,
      `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${quotedTab}!A:${lastColLetter}`)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
      {
        method: 'POST',
        body: JSON.stringify({ values: appends }),
      }
    );
  }

  return formatPKTDateTime(new Date());
}

export async function writeFinalReportTab(
  token: string,
  spreadsheetId: string,
  finalReportTabName: string,
  report: FinalReportData
): Promise<void> {
  await ensureTabExists(token, spreadsheetId, finalReportTabName);
  const quotedTab = `'${finalReportTabName.replace(/'/g, "''")}'`;

  await sheetsFetch(
    token,
    `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${quotedTab}!A:C`)}:clear`,
    { method: 'POST', body: JSON.stringify({}) }
  );

  const rows: Array<Array<string | number>> = [
    ['Guest Post Outreach — Final Report', '', ''],
    ['Generated At (Asia/Karachi PKT)', report.generatedAtPKT, ''],
    ['', '', ''],
    ['SECTION', 'METRIC', 'VALUE'],
    ['Research', 'Total Rows (Original Data)', report.research.totalOriginalRows],
    ['Research', 'Unique Sites', report.research.uniqueSites],
    ['Research', 'Researched', report.research.researched],
    ['Research', 'Accessible Sites', report.research.accessible],
    ['Research', 'Inaccessible Sites', report.research.inaccessible],
    ['Research', 'Failed Research', report.research.failed],
    ['Research', 'Pending Research', report.research.pending],
    ['', '', ''],
    ['Collection', 'Sites with Confirmed Country', report.collection.countriesIdentifiedCount],
    ['Collection', 'Unique Countries', report.collection.uniqueCountries.join(', ') || 'None'],
    ['Collection', 'Sites with Identified Category', report.collection.categoriesIdentifiedCount],
    ['Collection', 'Unique Categories', report.collection.uniqueCategories.join(', ') || 'None'],
    ['Collection', 'Emails Found', report.collection.emailsFound],
    ['Collection', 'Emails Not Found', report.collection.emailsNotFound],
    ['', '', ''],
    ['Outreach', 'Emails Sent (Gmail Confirmed)', report.outreach.sent],
    ['Outreach', 'Emails Failed', report.outreach.failed],
    ['Outreach', 'Emails Skipped (Total)', report.outreach.skipped],
    ['Outreach', 'Skipped — No Email', report.outreach.skippedNoEmail],
    ['Outreach', 'Skipped — Invalid Email', report.outreach.skippedInvalidEmail],
    ['Outreach', 'Gmail Accounts Used', report.outreach.gmailAccountsUsed.join(', ') || 'None'],
    ['Outreach', 'Replies Received', report.outreach.repliesReceived],
    ['Outreach', 'Bounced', report.outreach.bounced],
    ['Outreach', 'Bounce Rate (%)', `${report.outreach.bounceRatePercent.toFixed(1)}%`],
    [
      'Outreach',
      'Average Quoted Price',
      report.outreach.averageQuotedPrice !== null
        ? report.outreach.averageQuotedPrice.toFixed(2)
        : 'N/A',
    ],
    ['', '', ''],
    ['Pending', 'Manual Research Needed', report.pending.manualResearchNeeded],
    ['Pending', 'Missing Emails', report.pending.missingEmails],
    ['Pending', 'Invalid URLs', report.pending.invalidUrls],
    ['Pending', 'Failed Sends', report.pending.failedSends],
    ['Pending', 'Other Issues', report.pending.otherIssues],
  ];

  await sheetsFetch(
    token,
    `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${quotedTab}!A1`)}?valueInputOption=USER_ENTERED`,
    {
      method: 'PUT',
      body: JSON.stringify({ values: rows }),
    }
  );
}

export async function appendActivityLogToSheet(
  token: string,
  spreadsheetId: string,
  activityTabName: string,
  entries: ActivityLogEntry[]
): Promise<void> {
  if (entries.length === 0) return;
  await ensureTabExists(token, spreadsheetId, activityTabName);
  const quotedTab = `'${activityTabName.replace(/'/g, "''")}'`;

  const existing = await sheetsFetch<{ values?: string[][] }>(
    token,
    `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${quotedTab}!A1:E2`)}`
  );

  if (!existing.values || existing.values.length === 0) {
    await sheetsFetch(
      token,
      `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${quotedTab}!A1`)}?valueInputOption=USER_ENTERED`,
      {
        method: 'PUT',
        body: JSON.stringify({
          values: [['Timestamp (Asia/Karachi)', 'Action', 'Domain', 'Account', 'Details']],
        }),
      }
    );
  }

  await sheetsFetch(
    token,
    `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${quotedTab}!A:E`)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
    {
      method: 'POST',
      body: JSON.stringify({
        values: entries.map((e) => [
          e.timestampPKT,
          e.action,
          e.domainName,
          e.actor,
          e.details,
        ]),
      }),
    }
  );
}

export async function verifyAndArchiveDealInSpreadsheet(
  token: string,
  spreadsheetId: string,
  sheetConfig: SheetConfig,
  site: WebsiteRow,
  allActiveSites: WebsiteRow[]
): Promise<{ verified: boolean; error?: string }> {
  try {
    const finalResultsTab = sheetConfig.finalResultsTabName || 'Final Results';
    const workingTab = sheetConfig.workingTabName || 'Outreach Master';

    const archivedSite: WebsiteRow = {
      ...site,
      negotiationStage: 'Spreadsheet Archived',
      negotiationOutcome: 'Spreadsheet Archived',
      dealStatus: 'Spreadsheet Archived',
    };

    // 1. Save confirmed deal into Final Results and Outreach Master
    await upsertFinalResultsToSheet(token, spreadsheetId, finalResultsTab, [
      archivedSite,
    ]);
    await syncMasterRowsToSheet(
      token,
      spreadsheetId,
      workingTab,
      allActiveSites.map((s) => (s.id === site.id ? archivedSite : s))
    );

    // 2. Read back Final Results and Outreach Master using column-name mapping
    const quotedResultsTab = `'${finalResultsTab.replace(/'/g, "''")}'`;
    const quotedWorkingTab = `'${workingTab.replace(/'/g, "''")}'`;

    const [resultsRead, masterRead] = await Promise.all([
      sheetsFetch<{ values?: string[][] }>(
        token,
        `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${quotedResultsTab}!A:ZZ`)}`
      ),
      sheetsFetch<{ values?: string[][] }>(
        token,
        `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${quotedWorkingTab}!A:ZZ`)}`
      ),
    ]);

    const domainKey = normalizeDomainKey(site.domainName || site.websiteUrl);
    const urlKey = normalizeUrlKey(site.websiteUrl || site.domainName);

    const resRows = resultsRead.values || [];
    const resMap = buildHeaderColumnMap(
      resRows[0] || [],
      FINAL_RESULTS_HEADERS,
      FINAL_RESULTS_HEADER_ALIASES
    ).columnIndexByHeader;
    const resDomainCol = resMap['Domain Name'];
    const resUrlCol = resMap['Website URL'];
    const resFinalPriceCol = resMap['Final Price'];

    const resMatch = resRows.slice(1).find((r) => {
      const rowDomain = normalizeDomainKey(r[resDomainCol] || r[resUrlCol] || '');
      const rowUrl = normalizeUrlKey(r[resUrlCol] || '');
      return (domainKey && rowDomain === domainKey) || (urlKey && rowUrl === urlKey);
    });
    if (!resMatch || !(resMatch[resFinalPriceCol] || '').trim()) {
      return {
        verified: false,
        error: `Verification failed: Final Price missing in "${finalResultsTab}" for ${site.domainName}.`,
      };
    }

    const masterRows = masterRead.values || [];
    const masterMap = buildHeaderColumnMap(
      masterRows[0] || [],
      SHEET_MASTER_HEADERS,
      OUTREACH_MASTER_HEADER_ALIASES,
      OUTREACH_MASTER_PATTERN_MATCHERS
    ).columnIndexByHeader;
    const masterDomainCol = masterMap['Domain Name'];
    const masterFinalPriceCol = masterMap['Final Price'];

    const masterMatch = masterRows.slice(1).find((r) => {
      const rowDomain = normalizeDomainKey(r[masterDomainCol] || '');
      return Boolean(domainKey && rowDomain === domainKey);
    });
    if (!masterMatch || !(masterMatch[masterFinalPriceCol] || '').trim()) {
      return {
        verified: false,
        error: `Verification failed: Final Price missing in "${workingTab}" for ${site.domainName}.`,
      };
    }

    return { verified: true };
  } catch (err) {
    return {
      verified: false,
      error:
        err instanceof Error
          ? err.message
          : 'Spreadsheet verification error while archiving deal.',
    };
  }
}

export async function deleteSitesFromSpreadsheet(
  token: string,
  spreadsheetId: string,
  sheetConfig: SheetConfig,
  sitesToDelete: Array<Pick<WebsiteRow, 'domainName' | 'websiteUrl'>>
): Promise<{ deletedCount: number; tabsUpdated: string[] }> {
  const targets = sitesToDelete
    .map((site) => ({
      targetDomain: normalizeDomainKey(site.domainName || site.websiteUrl),
      targetUrl: normalizeUrlKey(site.websiteUrl || site.domainName),
    }))
    .filter((t) => Boolean(t.targetDomain || t.targetUrl));

  if (targets.length === 0) {
    return { deletedCount: 0, tabsUpdated: [] };
  }

  const targetDomains = new Set(
    targets.map((t) => t.targetDomain).filter(Boolean)
  );
  const targetUrls = new Set(targets.map((t) => t.targetUrl).filter(Boolean));

  const meta = await fetchSpreadsheetMetadata(token, spreadsheetId);
  const workingTab = (sheetConfig.workingTabName || 'Outreach Master').trim();
  const finalResultsTab = (sheetConfig.finalResultsTabName || 'Final Results').trim();

  const candidateTabNames: string[] = [workingTab];
  if (
    finalResultsTab &&
    finalResultsTab.toLowerCase() !== workingTab.toLowerCase()
  ) {
    candidateTabNames.push(finalResultsTab);
  }

  let deletedCount = 0;
  const tabsUpdated: string[] = [];

  for (const tabName of candidateTabNames) {
    const sheetMeta = meta.tabs.find(
      (t) => t.title.toLowerCase() === tabName.toLowerCase()
    );
    if (!sheetMeta) continue;

    const quotedTab = `'${sheetMeta.title.replace(/'/g, "''")}'`;
    const data = await sheetsFetch<{ values?: string[][] }>(
      token,
      `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${quotedTab}!A:ZZ`)}`
    );
    const values = data.values || [];
    if (values.length === 0) continue;

    const firstRowCells = (values[0] || []).map(normalizeHeaderName);
    const hasHeader = firstRowCells.some((h) =>
      [
        'no.',
        'no',
        'domain name',
        'domain',
        'website url',
        'url',
        'website',
        'site',
      ].includes(h)
    );
    if (hasHeader && values.length <= 1) continue;

    const domainColIdx = hasHeader
      ? firstRowCells.findIndex((h) => ['domain name', 'domain'].includes(h))
      : 0;
    const urlColIdx = hasHeader
      ? firstRowCells.findIndex((h) => ['website url', 'url', 'website', 'site'].includes(h))
      : 0;

    const startRowIdx = hasHeader ? 1 : 0;
    const rowIndicesToDelete: number[] = [];
    for (let i = startRowIdx; i < values.length; i++) {
      const row = values[i] || [];
      const normalizedDomainCell =
        domainColIdx !== -1 ? normalizeDomainKey(row[domainColIdx] || '') : '';
      const rowUrlDomain =
        urlColIdx !== -1 ? normalizeDomainKey(row[urlColIdx] || '') : '';
      const rowNormalizedUrl =
        urlColIdx !== -1 ? normalizeUrlKey(row[urlColIdx] || '') : '';

      const domainMatches =
        (Boolean(normalizedDomainCell) && targetDomains.has(normalizedDomainCell)) ||
        (Boolean(rowUrlDomain) && targetDomains.has(rowUrlDomain));
      const urlMatches =
        Boolean(rowNormalizedUrl) && targetUrls.has(rowNormalizedUrl);

      if (domainMatches || urlMatches) {
        rowIndicesToDelete.push(i);
      }
    }

    if (rowIndicesToDelete.length === 0) continue;

    const requests = rowIndicesToDelete
      .sort((a, b) => b - a)
      .map((rowIndex) => ({
        deleteDimension: {
          range: {
            sheetId: sheetMeta.sheetId,
            dimension: 'ROWS',
            startIndex: rowIndex,
            endIndex: rowIndex + 1,
          },
        },
      }));

    await sheetsFetch(token, `/${encodeURIComponent(spreadsheetId)}:batchUpdate`, {
      method: 'POST',
      body: JSON.stringify({ requests }),
    });

    deletedCount += rowIndicesToDelete.length;
    tabsUpdated.push(sheetMeta.title);
  }

  return { deletedCount, tabsUpdated };
}

export async function deleteSiteFromSpreadsheet(
  token: string,
  spreadsheetId: string,
  sheetConfig: SheetConfig,
  site: Pick<WebsiteRow, 'domainName' | 'websiteUrl'>
): Promise<{ deletedCount: number; tabsUpdated: string[] }> {
  return deleteSitesFromSpreadsheet(token, spreadsheetId, sheetConfig, [site]);
}
