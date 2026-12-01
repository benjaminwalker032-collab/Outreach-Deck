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
import { formatPKTDateTime } from '../shared/timezone.ts';
import { normalizeWebsiteUrl } from '../shared/urlUtils.ts';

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
    let msg = `Google Sheets API error (${res.status})`;
    try {
      const parsed = JSON.parse(errText) as { error?: { message?: string } };
      if (parsed.error?.message) msg = parsed.error.message;
    } catch {
      if (errText) msg = errText;
    }
    if (res.status === 401) {
      msg = 'Google session expired or unauthorized. Click "Sign in with Google" to reconnect.';
    } else if (res.status === 403 && msg.toLowerCase().includes('permission')) {
      msg = 'Permission denied for this Google Sheet. Make sure your signed-in Google account has edit access and Sheets permission was granted.';
    }
    throw new Error(msg);
  }

  return (await res.json()) as T;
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
      row.category || 'Unknown',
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
            language: 'other',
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

  const rows: WebsiteRow[] = [];
  for (let i = 1; i < values.length; i++) {
    const r = values[i] || [];
    const rawUrl = r[colIdx(['website url', 'url', 'website'], 1)] || r[0] || '';
    const norm = normalizeWebsiteUrl(rawUrl);
    const domain =
      r[colIdx(['domain name', 'domain'], 2)] || (norm.valid ? norm.domainName : rawUrl);
    if (!domain) continue;

    rows.push({
      id: `site-${domain.toLowerCase()}-${i}`,
      no: Number(r[colIdx(['no.', 'no'], 0)]) || rows.length + 1,
      websiteUrl: norm.valid ? norm.websiteUrl : rawUrl,
      domainName: domain,
      country: normalizeCountryName(r[colIdx(['country'], 3)]),
      category: r[colIdx(['category'], 4)] || 'Unknown',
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
      finalPrice: r[colIdx(['final price'], 20)] || '',
      negotiationStage:
        (r[colIdx(['negotiation stage'], 21)] as WebsiteRow['negotiationStage']) ||
        'None',
      negotiationOffer:
        r[colIdx(['stage 1 offer (20%)', 'initial offer (20%)', 'negotiation offer'], 22)] ||
        '',
      negotiationStage2Offer: r[colIdx(['stage 2 offer (35%)'], 23)] || '',
      publisherCounteroffer: r[colIdx(['publisher counteroffer'], 24)] || '',
      negotiationResponse: r[colIdx(['negotiation response'], 25)] || '',
      negotiationOutcome:
        (r[colIdx(['negotiation status'], 26)] as WebsiteRow['negotiationOutcome']) ||
        'In Progress',
      negotiationStage3Rate: r[colIdx(['stage 3 quoted rate'], 27)] || '',
      paymentMethod: r[colIdx(['payment & backlink terms'], 28)] || '',
      dealConfirmedAtPKT: r[colIdx(['deal confirmed date'], 29)] || '',
      termsOffered: r[colIdx(['terms offered'], 12)] || '',
      nextFollowUpDate: r[colIdx(['next follow-up date'], 13)] || '',
      fitScore:
        (r[colIdx(['fit score'], 14)] as WebsiteRow['fitScore']) || 'Unscored',
      secondaryEmails: r[colIdx(['secondary emails'], 15)] || '',
      language:
        (r[colIdx(['language'], 16)] as WebsiteRow['language']) || 'other',
      gmailThreadId: r[colIdx(['gmail thread id'], 17)] || '',
      gmailMessageId: '',
      followUpCount: Number(r[colIdx(['follow-up count'], 18)]) || 0,
      senderAccount: r[colIdx(['sender account'], 19)] || '',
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

  const existingValues = existing.values || [];
  const firstRow = existingValues[0] || [];
  const hasHeaders = firstRow.some((cell) => Boolean((cell || '').trim()));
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
      `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${quotedTab}!A1:AD1`)}?valueInputOption=USER_ENTERED`,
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

    const rowValues: Array<string | number> = [
      matched ? Number(prev[0]) || row.no : nextNo++,
      pick(row.websiteUrl, 1),
      row.domainName,
      normalizeCountryName(String(pick(row.country, 3, 'Unknown'))),
      pick(row.category, 4, 'Unknown'),
      pick(row.contactEmail, 5),
      row.researchStatus,
      pick(row.emailSentDate, 7),
      row.emailStatus,
      pick(row.remarks, 9),
      row.replyStatus,
      pick(row.quotedPrice, 11),
      pick(row.termsOffered, 12),
      pick(row.nextFollowUpDate, 13),
      row.fitScore,
      pick(row.secondaryEmails, 15),
      row.language,
      pick(row.gmailThreadId, 17),
      Math.max(row.followUpCount || 0, Number(prev[18]) || 0),
      pick(row.senderAccount, 19),
      pick(row.finalPrice, 20),
      row.negotiationStage || (prev[21] as WebsiteRow['negotiationStage']) || 'None',
      pick(row.negotiationOffer, 22),
      pick(row.negotiationStage2Offer, 23),
      pick(row.publisherCounteroffer, 24),
      pick(row.negotiationResponse, 25),
      row.negotiationOutcome || (prev[26] as WebsiteRow['negotiationOutcome']) || 'In Progress',
      pick(row.negotiationStage3Rate, 27),
      pick([row.paymentMethod, row.backlinkTerms].filter(Boolean).join(' · '), 28),
      pick(row.dealConfirmedAtPKT, 29),
    ];

    if (matched) {
      updates.push({
        range: `${quotedTab}!A${matched.rowNum}:AD${matched.rowNum}`,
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
      `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${quotedTab}!A:AD`)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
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
        `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${quotedWorkingTab}!A:AD`)}`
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
    const masterMatch = masterRows
      .slice(1)
      .find((r) => (r[2] || '').trim().toLowerCase() === domainKey);
    if (!masterMatch || !(masterMatch[20] || '').trim()) {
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
