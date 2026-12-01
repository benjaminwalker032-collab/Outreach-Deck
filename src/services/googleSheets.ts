import {
  SHEET_MASTER_HEADERS,
  type ActivityLogEntry,
  type FinalReportData,
  type OriginalDataRow,
  type WebsiteRow,
} from '../shared/types.ts';
import { normalizeWebsiteUrl } from '../shared/urlUtils.ts';
import { formatPKTDateTime } from '../shared/timezone.ts';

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
        { properties: { title: 'Final Report' } },
        { properties: { title: 'Activity Log' } },
      ],
    }),
  });

  // Initialize headers on Outreach Master and Original Data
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
  const range = `'${tabName.replace(/'/g, "''")}'!A:A`;
  const data = await sheetsFetch<{ values?: string[][] }>(
    token,
    `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}`
  );

  const values = data.values || [];
  const urls: string[] = [];
  for (let i = 0; i < values.length; i++) {
    const cell = (values[i]?.[0] || '').trim();
    if (!cell) continue;
    // Skip common header row strings
    if (
      i === 0 &&
      ['url', 'website', 'website url', 'domain', 'site', 'sitio web'].includes(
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

export async function readMasterRows(
  token: string,
  spreadsheetId: string,
  workingTabName: string
): Promise<WebsiteRow[]> {
  await ensureTabExists(token, spreadsheetId, workingTabName);
  const quotedTab = `'${workingTabName.replace(/'/g, "''")}'`;
  const data = await sheetsFetch<{ values?: string[][] }>(
    token,
    `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${quotedTab}!A:T`)}`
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
      country: r[colIdx(['country'], 3)] || 'Unknown',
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

  await sheetsFetch(
    token,
    `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${quotedTab}!A:T`)}:clear`,
    { method: 'POST', body: JSON.stringify({}) }
  );

  const values = [
    Array.from(SHEET_MASTER_HEADERS),
    ...rows.map((row, idx) => [
      idx + 1,
      row.websiteUrl,
      row.domainName,
      row.country || 'Unknown',
      row.category || 'Unknown',
      row.contactEmail || '',
      row.researchStatus,
      row.emailSentDate || '',
      row.emailStatus,
      row.remarks || '',
      row.replyStatus,
      row.quotedPrice || '',
      row.termsOffered || '',
      row.nextFollowUpDate || '',
      row.fitScore,
      row.secondaryEmails || '',
      row.language,
      row.gmailThreadId || '',
      row.followUpCount || 0,
      row.senderAccount || '',
    ]),
  ];

  await sheetsFetch(
    token,
    `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${quotedTab}!A1`)}?valueInputOption=USER_ENTERED`,
    {
      method: 'PUT',
      body: JSON.stringify({ values }),
    }
  );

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
