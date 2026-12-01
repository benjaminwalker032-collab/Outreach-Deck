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
import type {
  ActivityLogEntry,
  FinalReportData,
  OriginalDataRow,
  OutreachSettings,
  WebsiteRow,
} from '../shared/types.ts';

export const DEFAULT_SETTINGS: OutreachSettings = {
  senderName: 'Benjamin Walker',
  senderCompany: 'Editorial Outreach Desk',
  senderWebsite: '',
  timeZone: 'Asia/Karachi',
  dailyResearchLimit: 100,
  dailyEmailLimit: 30,
  minDelayMinutes: 2,
  maxDelayMinutes: 6,
  supervisedTestMode: true,
  supervisedBatchSize: 5,
  requireFollowUpApproval: true,
  bounceRateThresholdPercent: 5,
  outreachPaused: false,
  pauseReason: '',
  respectBusinessHours: true,
  gmailDraftName: 'Guest Post Collaboration Opportunity',
  englishSubject: 'Guest Post Collaboration Opportunity — {{domain}}',
  englishBody: `Hello {{domain}} Editorial Team,

I hope you are doing well. My name is {{senderName}}, and I manage editorial placements for clients in the {{category}} space.

I would love to explore a guest post or sponsored article collaboration on {{domain}}. Could you please share your pricing and editorial guidelines?

For clarity, our standard publishing terms are:
- Do-follow backlinks included within natural editorial context
- Content indexed in Google
- Article remains published live for at least 12 months
- Payment processed promptly via PayPal or Payoneer

Thank you for your time, and I look forward to hearing from you.

Best regards,
{{senderName}}
{{senderCompany}} | {{senderEmail}}
If you prefer not to receive future collaboration inquiries from us, please reply with "Opt out" and we will remove {{domain}} immediately.`,
  spanishSubject: 'Propuesta de colaboración — Artículo invitado en {{domain}}',
  spanishBody: `Hola, equipo editorial de {{domain}}:

Espero que se encuentren muy bien. Me llamo {{senderName}} y gestiono colaboraciones editoriales para clientes del sector {{category}}.

Nos gustaría consultar sus tarifas y requisitos editoriales para publicar un artículo invitado o contenido patrocinado en {{domain}}.

Nuestras condiciones habituales de publicación son:
- Enlaces do-follow integrados de forma natural en el contenido
- Artículo indexado en Google
- Permanencia mínima de la publicación de al menos 12 meses
- Pago rápido mediante PayPal o Payoneer

Muchas gracias por su atención. Quedo atento a su respuesta.

Un cordial saludo,
{{senderName}}
{{senderCompany}} | {{senderEmail}}
De conformidad con la normativa aplicable sobre comunicaciones comerciales B2B, si no desea recibir futuras propuestas, responda con "Baja" y retiraremos {{domain}} de inmediato.`,
};

export function personalizeTemplate(
  template: string,
  site: WebsiteRow,
  settings: OutreachSettings,
  senderEmail: string
): string {
  const cleanCategory =
    site.category && site.category !== 'Unknown' ? site.category : 'editorial';
  return template
    .replace(/\{\{domain\}\}/g, site.domainName)
    .replace(/\{\{websiteUrl\}\}/g, site.websiteUrl)
    .replace(/\{\{category\}\}/g, cleanCategory)
    .replace(/\{\{senderName\}\}/g, settings.senderName || 'Benjamin Walker')
    .replace(/\{\{senderCompany\}\}/g, settings.senderCompany || 'Editorial Outreach Desk')
    .replace(/\{\{senderEmail\}\}/g, senderEmail || '');
}

export function buildFollowUpDraftText(
  site: WebsiteRow,
  followUpNumber: number,
  settings: OutreachSettings,
  senderEmail: string
): { subject: string; body: string } {
  const isSpanish = site.language === 'es';
  if (isSpanish) {
    return {
      subject: `Re: Propuesta de colaboración — Artículo invitado en ${site.domainName}`,
      body:
        followUpNumber === 1
          ? `Hola de nuevo, equipo de ${site.domainName}:\n\nLes escribo brevemente para dar seguimiento a mi correo anterior sobre la publicación de un artículo patrocinado o invitado en ${site.domainName}.\n\n¿Podrían confirmarnos sus tarifas y condiciones (enlace do-follow, indexación en Google, mínimo 12 meses online, pago por PayPal o Payoneer)?\n\nGracias de antemano.\n\nUn saludo,\n${settings.senderName}\n${senderEmail}\nResponda "Baja" para no recibir más mensajes.`
          : `Hola, equipo de ${site.domainName}:\n\nÚltimo recordatorio cordial por si nuestro correo sobre una colaboración editorial en ${site.domainName} quedó traspapelado.\n\nSi aceptan artículos invitados o patrocinados, estaremos encantados de revisar sus tarifas.\n\nSaludos cordiales,\n${settings.senderName}\n${senderEmail}\nResponda "Baja" para cancelar futuros avisos.`,
    };
  }

  return {
    subject: `Re: Guest Post Collaboration Opportunity — ${site.domainName}`,
    body:
      followUpNumber === 1
        ? `Hello ${site.domainName} Team,\n\nI wanted to follow up briefly on my earlier message regarding a guest post or sponsored article collaboration on ${site.domainName}.\n\nCould you let me know your rates and guidelines (do-follow link, Google-indexed, minimum 12 months live, PayPal or Payoneer)?\n\nThank you,\n${settings.senderName}\n${senderEmail}\nReply "Opt out" if you prefer not to receive future emails.`
        : `Hello ${site.domainName} Team,\n\nJust a final quick follow-up in case my previous inquiry about contributing a guest post on ${site.domainName} was missed.\n\nIf you are open to sponsored collaborations, please share your rates whenever convenient.\n\nBest regards,\n${settings.senderName}\n${senderEmail}\nReply "Opt out" if you prefer not to receive future emails.`,
  };
}

export function deduplicateAndBuildRows(
  rawUrls: string[],
  existingSites: WebsiteRow[],
  existingOriginalCount: number,
  sourceLabel: string
): {
  newSites: WebsiteRow[];
  originalRows: OriginalDataRow[];
  duplicatesCount: number;
  invalidCount: number;
} {
  const nowPKT = formatPKTDateTime(new Date());
  const seenDomains = new Set(existingSites.map((s) => s.domainName.toLowerCase()));
  const newSites: WebsiteRow[] = [];
  const originalRows: OriginalDataRow[] = [];
  let duplicatesCount = 0;
  let invalidCount = 0;

  for (let i = 0; i < rawUrls.length; i++) {
    const raw = (rawUrls[i] || '').trim();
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
    if (seenDomains.has(domainKey)) {
      duplicatesCount++;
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

    seenDomains.add(domainKey);
    originalRows.push({
      rowNumber: rowNum,
      rawInput: raw,
      normalizedUrl: norm.websiteUrl,
      domainName: norm.domainName,
      duplicateStatus: 'Unique',
      importedAtPKT: nowPKT,
      source: sourceLabel,
    });

    newSites.push({
      id: `site-${domainKey}-${Date.now()}-${i}`,
      no: existingSites.length + newSites.length + 1,
      websiteUrl: norm.websiteUrl,
      domainName: norm.domainName,
      country: 'Unknown',
      category: 'Unknown',
      contactEmail: '',
      secondaryEmails: '',
      researchStatus: 'Pending',
      emailSentDate: '',
      emailStatus: 'Not Started',
      remarks: `Imported from ${sourceLabel} on ${nowPKT}`,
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
    });
  }

  return { newSites, originalRows, duplicatesCount, invalidCount };
}

export async function parseUploadedSpreadsheet(file: File): Promise<string[]> {
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: 'array' });
  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) return [];

  const worksheet = workbook.Sheets[firstSheetName];
  const rows = XLSX.utils.sheet_to_json<unknown[]>(worksheet, { header: 1 });
  const urls: string[] = [];

  for (let i = 0; i < rows.length; i++) {
    const firstCell = String(rows[i]?.[0] ?? '').trim();
    if (!firstCell) continue;
    if (
      i === 0 &&
      ['url', 'website', 'website url', 'domain', 'site', 'sitio web'].includes(
        firstCell.toLowerCase()
      )
    ) {
      continue;
    }
    urls.push(firstCell);
  }
  return urls;
}

export function computeFinalReport(
  sites: WebsiteRow[],
  originalRows: OriginalDataRow[]
): FinalReportData {
  const researched = sites.filter((s) => s.researchStatus === 'Researched').length;
  const inaccessible = sites.filter(
    (s) => s.researchStatus === 'Website Inaccessible'
  ).length;
  const manualNeeded = sites.filter(
    (s) => s.researchStatus === 'Needs Manual Research'
  ).length;
  const pendingResearch = sites.filter((s) => s.researchStatus === 'Pending').length;
  const accessible = sites.length - inaccessible - pendingResearch;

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
    if (s.category && s.category !== 'Unknown') {
      categoriesIdentifiedCount++;
      confirmedCategories.add(s.category);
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

  const masterRows = sites.map((s, idx) => ({
    'No.': idx + 1,
    'Website URL': s.websiteUrl,
    'Domain Name': s.domainName,
    Country: s.country,
    Category: s.category,
    'Contact Email': s.contactEmail,
    'Secondary Emails': s.secondaryEmails,
    'Research Status': s.researchStatus,
    'Fit Score': s.fitScore,
    Language: s.language,
    'Email Sent Date (PKT)': s.emailSentDate,
    'Email Status': s.emailStatus,
    Remarks: s.remarks,
    'Reply Status': s.replyStatus,
    'Quoted Price': s.quotedPrice,
    'Terms Offered': s.termsOffered,
    'Next Follow-Up Date (PKT)': s.nextFollowUpDate,
    'Follow-Up Count': s.followUpCount,
    'Sender Account': s.senderAccount,
  }));
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(masterRows),
    'Outreach Master'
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
  const rows = sites.map((s, idx) => ({
    'No.': idx + 1,
    'Website URL': s.websiteUrl,
    'Domain Name': s.domainName,
    Country: s.country,
    Category: s.category,
    'Contact Email': s.contactEmail,
    'Research Status': s.researchStatus,
    'Email Sent Date': s.emailSentDate,
    'Email Status': s.emailStatus,
    Remarks: s.remarks,
    'Reply Status': s.replyStatus,
    'Quoted Price': s.quotedPrice,
    'Terms Offered': s.termsOffered,
    'Next Follow-Up Date': s.nextFollowUpDate,
  }));
  const ws = XLSX.utils.json_to_sheet(rows);
  const csv = XLSX.utils.sheet_to_csv(ws);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `outreach-sites-${getPKTToday()}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}
