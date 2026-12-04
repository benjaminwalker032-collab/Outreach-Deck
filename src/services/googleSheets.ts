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
        { properties: { title: 'Original Data' } },
        { properties: { title: 'Final Results' } },
        { properties: { title: 'Final Report' } },
        { properties: { title: 'Activity Log' } },
      ],
    }),
  });

  // Initialize headers on Outreach Master, Original Data, and Final Results
  await sheetsFetch(
    token,
    `/${encodeURIComponent(data.spreadsheetId)}/values/${encodeURIComponent("'Outreach Master'!A1")}?valueInputOption=USER_ENTERED`,
    {
      method: 'PUT',
      body: JSON.stringify({ values: [Array.from(SHEET_MASTER_HEADERS)] }),
    }
  );

  await sheetsFetch(
    token,
    `/${encodeURIComponent(data.spreadsheetId)}/values/${encodeURIComponent("'Original Data'!A1")}?valueInputOption=USER_ENTERED`,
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

  await sheetsFetch(
    token,
    `/${encodeURIComponent(data.spreadsheetId)}/values/${encodeURIComponent("'Final Results'!A1")}?valueInputOption=USER_ENTERED`,
    {
      method: 'PUT',
      body: JSON.stringify({ values: [Array.from(FINAL_RESULTS_HEADERS)] }),
    }
  );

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
    (t) => t.title.toLowerCase() === tabTitle.toLowerCase()
  );
  if (exists) return;

  await sheetsFetch(token, `/${encodeURIComponent(spreadsheetId)}:batchUpdate`, {
    method: 'POST',
    body: JSON.stringify({
      requests: [{ addSheet: { properties: { title: tabTitle } } }],
    }),
  });
}

export async function readSheetColumnA(
  token: string,
  spreadsheetId: string,
  tabName: string
): Promise<string[]> {
  const range = `'${tabName.replace(/'/g, "''")}'!A:B`;
  const data = await sheetsFetch<{ values?: string[][] }>(
    token,
    `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}`
  );

  const values = data.values || [];
  if (values.length === 0) return [];

  // If this tab is formatted like Outreach Master (Col A = No., Col B = Website URL), read Col B
  const firstColA = (values[0]?.[0] || '').trim().toLowerCase();
  const firstColB = (values[0]?.[1] || '').trim().toLowerCase();
  const isMasterLayout =
    (firstColA === 'no.' || firstColA === 'no') &&
    ['website url', 'url', 'website', 'original input'].includes(firstColB);

  const colIndex = isMasterLayout ? 1 : 0;
  const urls: string[] = [];
  for (let i = 0; i < values.length; i++) {
    const cell = (values[i]?.[colIndex] || '').trim();
    if (!cell) continue;
    // Skip common header row strings
    if (
      i === 0 &&
      ['url', 'website', 'website url', 'domain', 'site', 'sitio web', 'original input'].includes(
        cell.toLowerCase()
      )
    ) {
      continue;
    }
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
  const range = `'${tabName.replace(/'/g, "''")}'!A:Z`;
  const data = await sheetsFetch<{ values?: string[][] }>(
    token,
    `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}`
  );

  const values = data.values || [];
  if (values.length === 0) return [];

  const headerCells = (values[0] || []).map((c) => (c || '').trim().toLowerCase());
  const findCol = (names: string[]): number =>
    headerCells.findIndex((h) => names.includes(h));

  const urlHeaderIdx = findCol([
    'website url',
    'url',
    'website',
    'domain',
    'domain name',
    'site',
    'sitio web',
    'original input',
  ]);
  const isMasterNoCol =
    (headerCells[0] === 'no.' || headerCells[0] === 'no') && urlHeaderIdx === 1;
  const hasHeader =
    urlHeaderIdx !== -1 ||
    isMasterNoCol ||
    headerCells.some((h) => ['category', 'categories', 'country', 'da'].includes(h));

  const urlCol = urlHeaderIdx !== -1 ? urlHeaderIdx : isMasterNoCol ? 1 : 0;
  const catCol = findCol(['categories', 'category', 'niche', 'niches']);
  const countryCol = findCol(['country', 'country name']);
  const daCol = findCol(['da', 'domain authority']);
  const trafficCol = findCol(['monthly traffic', 'traffic', 'organic traffic']);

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
    const monthlyTraffic =
      trafficCol !== -1 ? parseSheetOptionalNumber(r[trafficCol]) : undefined;

    items.push({
      url: cell,
      ...(countryRaw ? { country: normalizeCountryName(countryRaw) } : {}),
      ...(categories && categories.length > 0 ? { categories } : {}),
      ...(da !== undefined ? { da } : {}),
      ...(monthlyTraffic !== undefined ? { monthlyTraffic } : {}),
    });
  }

  return items;
}

export async function appendOriginalDataRows(
  token: string,
  spreadsheetId: string,
  originalTabName: string,
  rows: OriginalDataRow[]
): Promise<void> {
  if (rows.length === 0) return;
  await ensureTabExists(token, spreadsheetId, originalTabName);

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

export async function ensureFinalResultsTab(
  token: string,
  spreadsheetId: string,
  finalResultsTabName = 'Final Results'
): Promise<void> {
  await ensureTabExists(token, spreadsheetId, finalResultsTabName);
  const quotedTab = `'${finalResultsTabName.replace(/'/g, "''")}'`;
  const existing = await sheetsFetch<{ values?: string[][] }>(
    token,
    `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${quotedTab}!A1:F1`)}`
  );

  const firstRow = existing.values?.[0] || [];
  const hasHeaders = firstRow.some((cell) => Boolean((cell || '').trim()));
  if (!hasHeaders) {
    await sheetsFetch(
      token,
      `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${quotedTab}!A1`)}?valueInputOption=USER_ENTERED`,
      {
        method: 'PUT',
        body: JSON.stringify({ values: [Array.from(FINAL_RESULTS_HEADERS)] }),
      }
    );
  }
}

export async function upsertFinalResultsToSheet(
  token: string,
  spreadsheetId: string,
  finalResultsTabName: string,
  rows: WebsiteRow[]
): Promise<{ updatedCount: number; appendedCount: number }> {
  const tabName = (finalResultsTabName || 'Final Results').trim() || 'Final Results';
  await ensureFinalResultsTab(token, spreadsheetId, tabName);
  const quotedTab = `'${tabName.replace(/'/g, "''")}'`;

  const existing = await sheetsFetch<{ values?: string[][] }>(
    token,
    `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${quotedTab}!A:F`)}`
  );

  const existingValues = existing.values || [];
  const domainRowMap = new Map<string, number>();

  for (let i = 1; i < existingValues.length; i++) {
    const domain = (existingValues[i]?.[1] || '').trim().toLowerCase();
    if (domain && !domainRowMap.has(domain)) {
      domainRowMap.set(domain, i + 1); // 1-based sheet row index
    }
  }

  const updates: Array<{ range: string; values: Array<Array<string>> }> = [];
  const appends: Array<Array<string>> = [];

  for (const row of rows) {
    const domainKey = (row.domainName || '').trim().toLowerCase();
    if (!domainKey) continue;

    const rowValues: Array<string> = [
      row.websiteUrl || '',
      row.domainName,
      normalizeCountryName(row.country),
      row.quotedPrice || '',
      row.finalPrice || '',
      formatCategoriesString(getSiteCategories(row)),
    ];

    const existingRowNum = domainRowMap.get(domainKey);
    if (existingRowNum && existingRowNum > 1) {
      updates.push({
        range: `${quotedTab}!A${existingRowNum}:F${existingRowNum}`,
        values: [rowValues],
      });
    } else if (!domainRowMap.has(domainKey)) {
      domainRowMap.set(domainKey, -1);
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
      `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${quotedTab}!A:F`)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
      {
        method: 'POST',
        body: JSON.stringify({ values: appends }),
      }
    );
  }

  return {
    updatedCount: updates.length,
    appendedCount: appends.length,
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
    `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${quotedTab}!A:AD`)}`
  );

  const values = data.values || [];
  if (values.length <= 1) {
    // Check if single-column sheet with URLs only (no header)
    if (values.length === 1 && values[0]?.[0] && values[0][0].includes('.')) {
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
    return [];
  }

  const headerRow = values[0].map((h) => h.trim().toLowerCase());
  const colIdx = (names: string[], fallback: number): number => {
    for (const name of names) {
      const idx = headerRow.indexOf(name);
      if (idx !== -1) return idx;
    }
    return fallback;
  };
  const colIdxPrefix = (prefixes: string[], names: string[], fallback: number): number => {
    const exact = colIdx(names, -1);
    if (exact !== -1) return exact;
    for (const prefix of prefixes) {
      const idx = headerRow.findIndex((h) => h.startsWith(prefix));
      if (idx !== -1) return idx;
    }
    return fallback;
  };

  const rows: WebsiteRow[] = [];
  for (let i = 1; i < values.length; i++) {
    const r = values[i] || [];
    const rawUrl = r[colIdx(['website url', 'url', 'website'], 1)] || r[0] || '';
    const norm = normalizeWebsiteUrl(rawUrl);
    const domain =
      r[colIdx(['domain name', 'domain'], 2)] || (norm.valid ? norm.domainName : rawUrl);
    if (!domain) continue;

    const rawCat = r[colIdx(['categories', 'category'], 4)] || '';
    const parsedCats = parseCategories(rawCat, { canonicalOnly: false });

    rows.push({
      id: `site-${domain.toLowerCase()}-${i}`,
      no: Number(r[colIdx(['no.', 'no'], 0)]) || rows.length + 1,
      websiteUrl: norm.valid ? norm.websiteUrl : rawUrl,
      domainName: domain,
      country: normalizeCountryName(r[colIdx(['country'], 3)]),
      category: formatCategoriesString(parsedCats),
      categories: parsedCats,
      contactEmail: r[colIdx(['contact email', 'email'], 5)] || '',
      researchStatus:
        (r[colIdx(['research status'], 6)] as WebsiteRow['researchStatus']) ||
        'Pending',
      emailSentDate: r[colIdx(['email sent date'], 7)] || '',
      emailStatus:
        (r[colIdx(['email status'], 8)] as WebsiteRow['emailStatus']) ||
        'Not Started',
      remarks: r[colIdx(['remarks'], 9)] || '',
      replyStatus:
        (r[colIdx(['reply status'], 10)] as WebsiteRow['replyStatus']) ||
        'No Reply',
      quotedPrice: r[colIdx(['quoted price'], 11)] || '',
      finalPrice: r[colIdx(['final price'], 19)] || '',
      negotiationStage:
        (r[colIdx(['negotiation stage'], 20)] as WebsiteRow['negotiationStage']) ||
        'None',
      negotiationOffer:
        r[colIdxPrefix(['stage 1 offer', 'initial offer'], ['stage 1 offer', 'stage 1 offer (20%)', 'initial offer (20%)', 'negotiation offer'], 21)] ||
        '',
      negotiationStage2Offer:
        r[colIdxPrefix(['stage 2 offer'], ['stage 2 offer', 'stage 2 offer (35%)'], 22)] ||
        '',
      publisherCounteroffer: r[colIdx(['publisher counteroffer'], 23)] || '',
      negotiationResponse: r[colIdx(['negotiation response'], 24)] || '',
      negotiationOutcome:
        (r[colIdx(['negotiation status'], 25)] as WebsiteRow['negotiationOutcome']) ||
        'In Progress',
      negotiationStage3Rate: r[colIdx(['stage 3 quoted rate'], 26)] || '',
      paymentMethod: r[colIdx(['payment & backlink terms'], 27)] || '',
      dealConfirmedAtPKT: r[colIdx(['deal confirmed date'], 28)] || '',
      termsOffered: r[colIdx(['terms offered'], 12)] || '',
      nextFollowUpDate: r[colIdx(['next follow-up date'], 13)] || '',
      fitScore: 'Unscored',
      secondaryEmails: r[colIdx(['secondary emails'], 14)] || '',
      language: 'en',
      gmailThreadId: r[colIdx(['gmail thread id'], 16)] || '',
      gmailMessageId: '',
      followUpCount: Number(r[colIdx(['follow-up count'], 17)]) || 0,
      senderAccount: r[colIdx(['sender account'], 18)] || '',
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
  await ensureTabExists(token, spreadsheetId, workingTabName);
  const quotedTab = `'${workingTabName.replace(/'/g, "''")}'`;

  const existing = await sheetsFetch<{ values?: string[][] }>(
    token,
    `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${quotedTab}!A:AD`)}`
  );

  let existingValues = existing.values || [];
  const firstRow = existingValues[0] || [];
  const fitColIdx = firstRow.findIndex((cell) => {
    const lower = (cell || '').trim().toLowerCase();
    return lower === 'fit score' || lower === 'fit';
  });

  if (fitColIdx !== -1) {
    const meta = await fetchSpreadsheetMetadata(token, spreadsheetId);
    const targetSheet = meta.tabs.find(
      (t) => t.title.toLowerCase() === workingTabName.toLowerCase()
    );
    if (targetSheet) {
      await sheetsFetch(token, `/${encodeURIComponent(spreadsheetId)}:batchUpdate`, {
        method: 'POST',
        body: JSON.stringify({
          requests: [
            {
              deleteDimension: {
                range: {
                  sheetId: targetSheet.sheetId,
                  dimension: 'COLUMNS',
                  startIndex: fitColIdx,
                  endIndex: fitColIdx + 1,
                },
              },
            },
          ],
        }),
      });
      existingValues = existingValues.map((r) =>
        r.filter((_, idx) => idx !== fitColIdx)
      );
    }
  }

  const updatedFirstRow = existingValues[0] || [];
  const hasHeaders = updatedFirstRow.some((cell) => Boolean((cell || '').trim()));
  if (!hasHeaders) {
    await sheetsFetch(
      token,
      `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${quotedTab}!A1`)}?valueInputOption=USER_ENTERED`,
      {
        method: 'PUT',
        body: JSON.stringify({ values: [Array.from(SHEET_MASTER_HEADERS)] }),
      }
    );
  } else {
    // Ensure latest headers in row 1 without deleting any data rows
    await sheetsFetch(
      token,
      `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${quotedTab}!A1:AC1`)}?valueInputOption=USER_ENTERED`,
      {
        method: 'PUT',
        body: JSON.stringify({ values: [Array.from(SHEET_MASTER_HEADERS)] }),
      }
    );
  }

  // Non-destructive upsert by Domain Name (Col C / index 2) so completed/archived records are NEVER deleted
  const domainRowMap = new Map<string, { rowNum: number; existingRow: string[] }>();
  for (let i = 1; i < existingValues.length; i++) {
    const r = existingValues[i] || [];
    const domain = (r[2] || '').trim().toLowerCase();
    if (domain && !domainRowMap.has(domain)) {
      domainRowMap.set(domain, { rowNum: i + 1, existingRow: r });
    }
  }

  let nextNo = Math.max(1, existingValues.length);
  const updates: Array<{ range: string; values: Array<Array<string | number>> }> = [];
  const appends: Array<Array<string | number>> = [];

  for (const row of rows) {
    const domainKey = (row.domainName || '').trim().toLowerCase();
    if (!domainKey) continue;

    const matched = domainRowMap.get(domainKey);
    const prev = matched?.existingRow || [];
    const pick = (val: string | number | undefined, colIdx: number, fallback: string | number = '') => {
      const s = val !== undefined && val !== null ? String(val) : '';
      if (s.trim()) return val!;
      return prev[colIdx] || fallback;
    };

    const siteCats = getSiteCategories(row);
    const categoriesValue =
      siteCats.length > 0
        ? formatCategoriesString(siteCats)
        : prev[4] || 'Unknown';

    const rowValues: Array<string | number> = [
      matched ? matched.rowNum - 1 : nextNo++,
      pick(row.websiteUrl, 1),
      row.domainName,
      normalizeCountryName(String(pick(row.country, 3, 'Unknown'))),
      categoriesValue,
      pick(row.contactEmail, 5),
      row.researchStatus,
      pick(row.emailSentDate, 7),
      row.emailStatus,
      pick(row.remarks, 9),
      row.replyStatus,
      pick(row.quotedPrice, 11),
      pick(row.termsOffered, 12),
      pick(row.nextFollowUpDate, 13),
      pick(row.secondaryEmails, 14),
      'en',
      pick(row.gmailThreadId, 16),
      Math.max(row.followUpCount || 0, Number(prev[17]) || 0),
      pick(row.senderAccount, 18),
      pick(row.finalPrice, 19),
      row.negotiationStage || (prev[20] as WebsiteRow['negotiationStage']) || 'None',
      pick(row.negotiationOffer, 21),
      pick(row.negotiationStage2Offer, 22),
      pick(row.publisherCounteroffer, 23),
      pick(row.negotiationResponse, 24),
      row.negotiationOutcome || (prev[25] as WebsiteRow['negotiationOutcome']) || 'In Progress',
      pick(row.negotiationStage3Rate, 26),
      pick([row.paymentMethod, row.backlinkTerms].filter(Boolean).join(' · '), 27),
      pick(row.dealConfirmedAtPKT, 28),
    ];

    if (matched) {
      updates.push({
        range: `${quotedTab}!A${matched.rowNum}:AC${matched.rowNum}`,
        values: [rowValues],
      });
    } else {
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
      `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${quotedTab}!A:AC`)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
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

    // 2. Read back Final Results and Outreach Master to verify agreed price & deal record exist
    const quotedResultsTab = `'${finalResultsTab.replace(/'/g, "''")}'`;
    const quotedWorkingTab = `'${workingTab.replace(/'/g, "''")}'`;

    const [resultsRead, masterRead] = await Promise.all([
      sheetsFetch<{ values?: string[][] }>(
        token,
        `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${quotedResultsTab}!A:F`)}`
      ),
      sheetsFetch<{ values?: string[][] }>(
        token,
        `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${quotedWorkingTab}!A:AC`)}`
      ),
    ]);

    const domainKey = site.domainName.trim().toLowerCase();

    const resRows = resultsRead.values || [];
    const resMatch = resRows
      .slice(1)
      .find((r) => (r[1] || '').trim().toLowerCase() === domainKey);
    if (!resMatch || !(resMatch[4] || '').trim()) {
      return {
        verified: false,
        error: `Verification failed: Final Price missing in "${finalResultsTab}" for ${site.domainName}.`,
      };
    }

    const masterRows = masterRead.values || [];
    const masterHeaderRow = (masterRows[0] || []).map((h) => h.trim().toLowerCase());
    const finalPriceHeaderIdx = masterHeaderRow.indexOf('final price');
    const finalPriceColIdx =
      finalPriceHeaderIdx !== -1
        ? finalPriceHeaderIdx
        : SHEET_MASTER_HEADERS.indexOf('Final Price');
    const masterMatch = masterRows
      .slice(1)
      .find((r) => (r[2] || '').trim().toLowerCase() === domainKey);
    if (!masterMatch || !(masterMatch[finalPriceColIdx] || '').trim()) {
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
    .map((site) => {
      const normDomainInput = site.domainName
        ? normalizeWebsiteUrl(site.domainName)
        : null;
      const normUrlInput = site.websiteUrl
        ? normalizeWebsiteUrl(site.websiteUrl)
        : null;
      const targetDomain = (
        (normDomainInput && normDomainInput.valid
          ? normDomainInput.domainName
          : site.domainName) ||
        (normUrlInput && normUrlInput.valid ? normUrlInput.domainName : '') ||
        ''
      )
        .trim()
        .toLowerCase();
      const targetUrl = (
        (normUrlInput && normUrlInput.valid
          ? normUrlInput.websiteUrl
          : site.websiteUrl) || ''
      )
        .trim()
        .toLowerCase()
        .replace(/\/+$/, '');
      return { targetDomain, targetUrl };
    })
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

  const candidateTabNames: Array<{
    name: string;
    defaultDomainCol: number;
    defaultUrlCol: number;
    range: string;
    renumberNoCol: boolean;
  }> = [
    {
      name: workingTab,
      defaultDomainCol: 2,
      defaultUrlCol: 1,
      range: 'A:AD',
      renumberNoCol: true,
    },
  ];
  if (
    finalResultsTab &&
    finalResultsTab.toLowerCase() !== workingTab.toLowerCase()
  ) {
    candidateTabNames.push({
      name: finalResultsTab,
      defaultDomainCol: 1,
      defaultUrlCol: 0,
      range: 'A:F',
      renumberNoCol: false,
    });
  }

  let deletedCount = 0;
  const tabsUpdated: string[] = [];

  for (const target of candidateTabNames) {
    const sheetMeta = meta.tabs.find(
      (t) => t.title.toLowerCase() === target.name.toLowerCase()
    );
    if (!sheetMeta) continue;

    const quotedTab = `'${sheetMeta.title.replace(/'/g, "''")}'`;
    const data = await sheetsFetch<{ values?: string[][] }>(
      token,
      `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${quotedTab}!${target.range}`)}`
    );
    const values = data.values || [];
    if (values.length === 0) continue;

    const firstRowCells = (values[0] || []).map((h) =>
      (h || '').trim().toLowerCase()
    );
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

    const findHeaderIdx = (names: string[], fallback: number): number => {
      if (!hasHeader) return fallback;
      for (const name of names) {
        const idx = firstRowCells.indexOf(name);
        if (idx !== -1) return idx;
      }
      return fallback;
    };

    const domainColIdx = findHeaderIdx(
      ['domain name', 'domain'],
      hasHeader ? target.defaultDomainCol : 0
    );
    const urlColIdx = findHeaderIdx(
      ['website url', 'url', 'website', 'site'],
      hasHeader ? target.defaultUrlCol : 0
    );

    const startRowIdx = hasHeader ? 1 : 0;
    const rowIndicesToDelete: number[] = [];
    for (let i = startRowIdx; i < values.length; i++) {
      const row = values[i] || [];
      const rawDomainCell = (row[domainColIdx] || '').trim().toLowerCase();
      const domainNorm = rawDomainCell ? normalizeWebsiteUrl(rawDomainCell) : null;
      const normalizedDomainCell =
        domainNorm && domainNorm.valid
          ? domainNorm.domainName.toLowerCase()
          : rawDomainCell;

      const rawUrlCell = (row[urlColIdx] || '').trim().toLowerCase();
      const rowUrlNorm = rawUrlCell ? normalizeWebsiteUrl(rawUrlCell) : null;
      const rowUrlDomain =
        rowUrlNorm && rowUrlNorm.valid ? rowUrlNorm.domainName.toLowerCase() : '';
      const rowNormalizedUrl =
        rowUrlNorm && rowUrlNorm.valid
          ? rowUrlNorm.websiteUrl.toLowerCase().replace(/\/+$/, '')
          : rawUrlCell.replace(/\/+$/, '');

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

    // Delete in descending row order so earlier indices never shift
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

    if (target.renumberNoCol && hasHeader) {
      const noColIdx = findHeaderIdx(['no.', 'no'], 0);
      if (noColIdx >= 0 && noColIdx < 26) {
        const deletedSet = new Set(rowIndicesToDelete);
        const remainingRows = values
          .slice(1)
          .filter((_, idx) => !deletedSet.has(idx + 1));
        if (remainingRows.length > 0) {
          let seq = 1;
          const noValues = remainingRows.map((row) => {
            const hasContent = row.some((cell) => Boolean((cell || '').trim()));
            return [hasContent ? seq++ : ''];
          });
          const colLetter = String.fromCharCode(65 + noColIdx);
          await sheetsFetch(
            token,
            `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${quotedTab}!${colLetter}2:${colLetter}${remainingRows.length + 1}`)}?valueInputOption=USER_ENTERED`,
            {
              method: 'PUT',
              body: JSON.stringify({ values: noValues }),
            }
          );
        }
      }
    }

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
