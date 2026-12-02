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
import type {
  ActivityLogEntry,
  EmailHistoryEntry,
  EmailHistoryStageLabel,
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
  requireFollowUpApproval: true,
  autoNegotiateStage1: true,
  autoNegotiateStage2: true,
  autoNegotiateStage3: true,
  autoDealConfirmation: true,
  maxNegotiationBudgetPercent: 60,
  bounceRateThresholdPercent: 5,
  outreachPaused: false,
  pauseReason: '',
  respectBusinessHours: true,
  gmailDraftName: 'Guest Post Collaboration Opportunity',
  englishSubject: 'Guest Post Inquiry — {{domain}}',
  englishBody: `Hi {{domain}},

I’m interested in publishing guest posts on your website and establishing a long-term working relationship.

Could you please share your current publishing rates and guest post guidelines? My key requirements are:

1. Do-follow backlinks
2. Google-indexed content
3. Articles remain published for at least one year
4. Payment via PayPal or Payoneer

I look forward to hearing from you and exploring potential collaboration opportunities.

Best regards,
{{senderName}}`,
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
  const primaryCat = getPrimaryCategory(site);
  const cleanCategory =
    primaryCat && primaryCat !== 'Unknown' ? primaryCat : 'editorial';
  return template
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
    stage === 'Stage 2 — Offer Sent (35%)' ||
    stage === 'Stage 2 — Second Offer Sent (35%)' ||
    stage === 'Stage 2 Sent'
  ) {
    return 'Stage 2 Sent';
  }
  if (
    stage === 'Stage 1 — Offer Sent (20%)' ||
    stage === 'Stage 1 — Offer Sent' ||
    stage === 'Stage 1 — Initial Offer Sent (20%)' ||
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

export function detectStageLabelFromEmail(
  direction: 'Outgoing' | 'Incoming',
  body: string,
  subject: string
): EmailHistoryStageLabel {
  if (direction === 'Incoming') return 'Publisher Reply';
  const lowerBody = (body || '').toLowerCase();
  const lowerSubj = (subject || '').toLowerCase();
  if (lowerBody.includes('we agree to the rate of')) return 'Deal Confirmation';
  if (lowerBody.includes('best discounted rate for long-term cooperation')) {
    return 'Stage 3 (Best Rate)';
  }
  if (lowerBody.includes('per post and look forward to building a lasting collaboration')) {
    return 'Stage 2 (35%)';
  }
  if (lowerBody.includes('would you be willing to offer this placement for')) {
    return 'Stage 1 (20%)';
  }
  if (lowerSubj.startsWith('re:') && lowerBody.includes('follow up')) {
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

export interface ImportedSiteInput {
  url: string;
  country?: string;
  categories?: string[];
  da?: number | null;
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
      language: 'other',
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
  const hasHeader = urlHeaderIdx !== -1 || headerCells.some((h) => ['category', 'categories', 'country', 'da'].includes(h));
  const urlCol = urlHeaderIdx !== -1 ? urlHeaderIdx : 0;
  const catCol = findCol(['categories', 'category', 'niche', 'niches']);
  const countryCol = findCol(['country', 'country name']);
  const daCol = findCol(['da', 'domain authority']);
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
    const monthlyTraffic =
      trafficCol !== -1 ? parseOptionalMetric(row[trafficCol]) : undefined;

    parsed.push({
      url: firstCell,
      ...(countryRaw ? { country: normalizeCountryName(countryRaw) } : {}),
      ...(categories && categories.length > 0 ? { categories } : {}),
      ...(da !== undefined ? { da } : {}),
      ...(monthlyTraffic !== undefined ? { monthlyTraffic } : {}),
    });
  }
  return parsed;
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

  const masterRows = sites.map((s, idx) => {
    const categoriesStr = formatCategoriesString(getSiteCategories(s));
    return {
      'No.': idx + 1,
      'Website URL': s.websiteUrl,
      'Domain Name': s.domainName,
      Country: s.country,
      Category: categoriesStr,
      DA: s.da ?? '',
      'Monthly Traffic': s.monthlyTraffic ?? '',
      'Contact Email': s.contactEmail,
      'Secondary Emails': s.secondaryEmails,
      'Research Status': s.researchStatus,
      Language: s.language,
      'Email Sent Date (PKT)': s.emailSentDate,
      'Email Status': s.emailStatus,
      Remarks: s.remarks,
      'Reply Status': s.replyStatus,
      'Quoted Price': s.quotedPrice,
      'Stage 1 Offer (20%)': s.negotiationOffer || '',
      'Stage 2 Offer (35%)': s.negotiationStage2Offer || '',
      'Stage 3 Quoted Rate': s.negotiationStage3Rate || '',
      'Publisher Counteroffer': s.publisherCounteroffer || '',
      'Negotiation Stage': s.negotiationStage || 'None',
      'Negotiation Response': s.negotiationResponse || '',
      'Negotiation Status': s.negotiationOutcome || 'In Progress',
      'Final Price': s.finalPrice || '',
      'Payment Method': s.paymentMethod || '',
      'Backlink Terms': s.backlinkTerms || '',
      'Deal Confirmed Date': s.dealConfirmedAtPKT || '',
      'Terms Offered': s.termsOffered,
      'Next Follow-Up Date (PKT)': s.nextFollowUpDate,
      'Follow-Up Count': s.followUpCount,
      'Sender Account': s.senderAccount,
    };
  });
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(masterRows),
    'Outreach Master'
  );

  const finalResultsRows = sites.map((s) => ({
    'Website URL': s.websiteUrl,
    'Domain Name': s.domainName,
    Country: s.country || 'Unknown',
    'Quoted Price': s.quotedPrice || '',
    'Final Price': s.finalPrice || '',
    Category: formatCategoriesString(getSiteCategories(s)),
  }));
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(finalResultsRows),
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
  const rows = sites.map((s, idx) => ({
    'No.': idx + 1,
    'Website URL': s.websiteUrl,
    'Domain Name': s.domainName,
    Country: s.country,
    Category: formatCategoriesString(getSiteCategories(s)),
    DA: s.da ?? '',
    'Monthly Traffic': s.monthlyTraffic ?? '',
    'Contact Email': s.contactEmail,
    'Research Status': s.researchStatus,
    'Email Sent Date': s.emailSentDate,
    'Email Status': s.emailStatus,
    Remarks: s.remarks,
    'Reply Status': s.replyStatus,
    'Quoted Price': s.quotedPrice,
    'Stage 1 Offer (20%)': s.negotiationOffer || '',
    'Stage 2 Offer (35%)': s.negotiationStage2Offer || '',
    'Stage 3 Quoted Rate': s.negotiationStage3Rate || '',
    'Publisher Counteroffer': s.publisherCounteroffer || '',
    'Negotiation Stage': s.negotiationStage || 'None',
    'Negotiation Response': s.negotiationResponse || '',
    'Negotiation Status': s.negotiationOutcome || 'In Progress',
    'Final Price': s.finalPrice || '',
    'Payment Method': s.paymentMethod || '',
    'Backlink Terms': s.backlinkTerms || '',
    'Deal Confirmed Date': s.dealConfirmedAtPKT || '',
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
