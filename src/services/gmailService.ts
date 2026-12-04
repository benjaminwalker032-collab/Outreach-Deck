import { formatPKTDateTime, parsePKTDateTimeToMs } from '../shared/timezone.ts';
import type { WebsiteRow } from '../shared/types.ts';
import { isHtmlPayload, parseJsonResponse, tryParseJsonObject } from './apiJson.ts';

const GMAIL_BASE = 'https://gmail.googleapis.com/gmail/v1/users/me';

function toBase64Url(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(b64: string): string {
  if (!b64) return '';
  const padded = b64.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

function encodeMimeSubject(subject: string): string {
  // Encode non-ASCII subjects cleanly via RFC 2047 UTF-8 Base64
  if (/^[\x20-\x7E]*$/.test(subject)) return subject;
  const bytes = new TextEncoder().encode(subject);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return `=?UTF-8?B?${btoa(binary)}?=`;
}

interface GmailMessagePart {
  mimeType?: string;
  body?: { data?: string };
  parts?: GmailMessagePart[];
}

interface GmailMessage {
  id: string;
  threadId: string;
  snippet?: string;
  internalDate?: string;
  payload?: {
    mimeType?: string;
    headers?: Array<{ name: string; value: string }>;
    body?: { data?: string };
    parts?: GmailMessagePart[];
  };
}

function extractPlainBody(payload?: GmailMessage['payload']): string {
  if (!payload) return '';
  if (payload.mimeType === 'text/plain' && payload.body?.data) {
    return fromBase64Url(payload.body.data);
  }
  if (payload.parts) {
    for (const part of payload.parts) {
      if (part.mimeType === 'text/plain' && part.body?.data) {
        return fromBase64Url(part.body.data);
      }
      if (part.parts) {
        const nested = extractPlainBody(part);
        if (nested) return nested;
      }
    }
    for (const part of payload.parts) {
      if (part.mimeType === 'text/html' && part.body?.data) {
        const html = fromBase64Url(part.body.data);
        return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      }
    }
  }
  if (payload.body?.data) {
    return fromBase64Url(payload.body.data)
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
  return '';
}

function getHeader(
  headers: Array<{ name: string; value: string }> | undefined,
  key: string
): string {
  if (!headers) return '';
  const match = headers.find((h) => h.name.toLowerCase() === key.toLowerCase());
  return match?.value || '';
}

export async function getGmailProfile(
  token: string
): Promise<{ emailAddress: string; messagesTotal: number }> {
  const res = await fetch(`${GMAIL_BASE}/profile`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Gmail profile error (${res.status}): ${err}`);
  }
  const data = await parseJsonResponse<{
    emailAddress: string;
    messagesTotal?: number;
  }>(res, 'Gmail profile');
  return {
    emailAddress: data.emailAddress,
    messagesTotal: data.messagesTotal ?? 0,
  };
}

export async function findOutreachDraft(
  token: string,
  targetDraftTitle: string = 'Guest Post Collaboration Opportunity'
): Promise<{
  found: boolean;
  draftId?: string;
  subject?: string;
  body?: string;
  message: string;
}> {
  const listRes = await fetch(`${GMAIL_BASE}/drafts?maxResults=25`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!listRes.ok) {
    const errText = await listRes.text();
    return {
      found: false,
      message: `Unable to read Gmail drafts (${listRes.status}): ${errText}`,
    };
  }

  const listData = await parseJsonResponse<{
    drafts?: Array<{ id: string }>;
  }>(listRes, 'Gmail drafts list');

  const drafts = listData.drafts || [];
  if (drafts.length === 0) {
    return {
      found: false,
      message: `No drafts found in connected Gmail account. Using structured agency template instead.`,
    };
  }

  for (const d of drafts) {
    const detailRes = await fetch(`${GMAIL_BASE}/drafts/${d.id}?format=full`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!detailRes.ok) continue;
    const detailParsed = await tryParseJsonObject<{
      id: string;
      message?: GmailMessage;
    }>(detailRes);
    if (!detailParsed.data) continue;
    const detail = detailParsed.data;
    const subject = getHeader(detail.message?.payload?.headers, 'Subject');
    if (
      subject.toLowerCase().includes(targetDraftTitle.toLowerCase()) ||
      subject.toLowerCase().includes('guest post')
    ) {
      const body = extractPlainBody(detail.message?.payload);
      return {
        found: true,
        draftId: detail.id,
        subject,
        body,
        message: `Loaded Gmail draft "${subject}".`,
      };
    }
  }

  return {
    found: false,
    message: `Draft "${targetDraftTitle}" was not found among ${drafts.length} Gmail draft(s). Using compliant agency template.`,
  };
}

export async function sendGmailEmail(
  token: string,
  params: {
    fromEmail: string;
    fromName: string;
    toEmail: string;
    subject: string;
    body: string;
    threadId?: string;
    inReplyTo?: string;
    references?: string;
  }
): Promise<{
  ok: boolean;
  messageId?: string;
  threadId?: string;
  error?: string;
  authExpired?: boolean;
}> {
  const fromEmail = params.fromEmail.trim().replace(/[\r\n<>]/g, '');
  const toEmail = params.toEmail.trim().replace(/[\r\n<>]/g, '');
  const cleanSubject = params.subject.replace(/[\r\n]+/g, ' ').trim();
  const cleanFromName = (params.fromName || 'Outreach').replace(/[\r\n"]+/g, '').trim();

  if (!token) {
    return {
      ok: false,
      authExpired: true,
      error: 'Gmail authorization token is missing. Please sign in with Google again.',
    };
  }
  if (!fromEmail) {
    return { ok: false, error: 'Connected Gmail sender address is missing.' };
  }
  if (!toEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(toEmail)) {
    return { ok: false, error: `Invalid recipient email address: "${params.toEmail}".` };
  }
  if (!cleanSubject) {
    return { ok: false, error: 'Email subject cannot be empty.' };
  }
  if (!params.body.trim()) {
    return { ok: false, error: 'Email body cannot be empty.' };
  }

  const encodedFromName = /^[\x20-\x7E]*$/.test(cleanFromName)
    ? `"${cleanFromName}"`
    : encodeMimeSubject(cleanFromName);

  const normalizedBody = params.body.replace(/\r?\n/g, '\r\n');

  const headers = [
    `From: ${encodedFromName} <${fromEmail}>`,
    `To: ${toEmail}`,
    `Subject: ${encodeMimeSubject(cleanSubject)}`,
  ];

  const cleanInReplyTo = (params.inReplyTo || '').replace(/[\r\n]+/g, ' ').trim();
  const cleanReferences = (params.references || '').replace(/[\r\n]+/g, ' ').trim();
  if (cleanInReplyTo) {
    headers.push(`In-Reply-To: ${cleanInReplyTo}`);
  }
  if (cleanReferences) {
    headers.push(`References: ${cleanReferences}`);
  } else if (cleanInReplyTo) {
    headers.push(`References: ${cleanInReplyTo}`);
  }

  headers.push(
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: 8bit'
  );

  const rawMime = `${headers.join('\r\n')}\r\n\r\n${normalizedBody}`;
  const raw = toBase64Url(rawMime);

  const payload: { raw: string; threadId?: string } = { raw };
  if (params.threadId && params.threadId.trim()) {
    payload.threadId = params.threadId.trim();
  }

  let res: Response;
  try {
    res = await fetch(`${GMAIL_BASE}/messages/send`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? `Network error calling Gmail API: ${err.message}`
          : 'Network error calling Gmail API.',
    };
  }

  if (!res.ok) {
    const errText = await res.text();
    const contentType = res.headers.get('content-type') || '';
    let msg = `Gmail send error (${res.status})`;
    if (isHtmlPayload(contentType, errText)) {
      msg = `Gmail API returned an HTML error page (${res.status}). Please retry in a moment.`;
    } else {
      try {
        const parsed = JSON.parse(errText) as { error?: { message?: string } };
        if (parsed.error?.message) msg = parsed.error.message;
      } catch {
        if (errText) msg = errText;
      }
    }

    if (res.status === 401) {
      return {
        ok: false,
        authExpired: true,
        error: 'Gmail session expired (401). Please click "Sign in with Google" to reconnect.',
      };
    }

    if (
      res.status === 403 &&
      /insufficient|scope|permission/i.test(msg)
    ) {
      return {
        ok: false,
        authExpired: true,
        error:
          'Gmail send permission was not granted. Please sign in with Google again and allow Gmail Send access.',
      };
    }

    return { ok: false, error: msg };
  }

  const sentParsed = await tryParseJsonObject<{ id: string; threadId: string }>(res);
  if (!sentParsed.data?.id) {
    return {
      ok: false,
      error: sentParsed.isHtml
        ? 'Gmail API returned an HTML page instead of a JSON confirmation.'
        : 'Gmail did not return a confirmed message ID.',
    };
  }
  const sent = sentParsed.data;

  return {
    ok: true,
    messageId: sent.id,
    threadId: sent.threadId,
  };
}

export interface ThreadHistoryMessage {
  messageId: string;
  threadId?: string;
  direction: 'Outgoing' | 'Incoming';
  fromEmail: string;
  toEmail: string;
  subject: string;
  bodyText: string;
  receivedAtPKT: string;
  timestampMs: number;
}

export interface RawThreadReply {
  siteId: string;
  domainName: string;
  fromEmail: string;
  subject: string;
  snippet: string;
  bodyText: string;
  threadId: string;
  messageId: string;
  receivedAtPKT: string;
  matchType?: 'Thread Reply' | 'New Email (Matched)' | 'Domain Match';
  allMessages: ThreadHistoryMessage[];
}

export function extractEmailAddress(headerVal: string): string {
  const match = (headerVal || '').match(/<([^>\s]+@[^>\s]+)>/);
  if (match) return match[1].trim();
  const bare = (headerVal || '').match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
  return bare ? bare[0].trim() : '';
}

export function extractAllEmailAddresses(headerVal: string): string[] {
  const matches = (headerVal || '').match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || [];
  return Array.from(new Set(matches.map((m) => m.trim().toLowerCase())));
}

const FREE_WEBMAIL_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'yahoo.co.uk',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'msn.com',
  'icloud.com',
  'me.com',
  'proton.me',
  'protonmail.com',
  'aol.com',
  'zoho.com',
  'yandex.com',
  'yandex.ru',
  'gmx.com',
  'mail.com',
]);

const SUBJECT_STOPWORDS = new Set([
  're',
  'fwd',
  'fw',
  'hi',
  'hello',
  'hey',
  'the',
  'and',
  'for',
  'with',
  'your',
  'our',
  'you',
  'from',
  'about',
  'regarding',
  'inquiry',
  'question',
  'info',
]);

function isAutomatedSenderAddress(email: string): boolean {
  const lower = (email || '').toLowerCase();
  return (
    lower.startsWith('noreply@') ||
    lower.startsWith('no-reply@') ||
    lower.startsWith('donotreply@') ||
    lower.startsWith('do-not-reply@') ||
    lower.startsWith('notifications@') ||
    lower.startsWith('newsletter@') ||
    lower.startsWith('billing@') ||
    lower.startsWith('receipts@') ||
    lower.startsWith('alerts@') ||
    lower.startsWith('automated@')
  );
}

function isBounceMessage(fromHeader: string, subject: string, bodyText: string): boolean {
  const lowerFrom = (fromHeader || '').toLowerCase();
  const lowerSubj = (subject || '').toLowerCase();
  const lowerBody = (bodyText || '').toLowerCase();
  if (lowerFrom.includes('mailer-daemon') || lowerFrom.includes('postmaster')) {
    return true;
  }
  return (
    (lowerSubj.includes('delivery status notification') ||
      lowerSubj.includes('undeliverable') ||
      lowerSubj.includes('mail delivery failed') ||
      lowerSubj.includes('returned mail')) &&
    (lowerBody.includes('550 ') ||
      lowerBody.includes('address not found') ||
      lowerBody.includes('user unknown') ||
      lowerBody.includes('could not be delivered'))
  );
}

export function getSiteContactEmails(site: WebsiteRow): {
  primaryEmails: string[];
  secondaryEmails: string[];
  allEmails: string[];
  siteEmailDomains: string[];
} {
  const primarySet = new Set<string>();
  const secondarySet = new Set<string>();
  const domainSet = new Set<string>();

  const addEmail = (raw: string | undefined, targetSet: Set<string>) => {
    for (const addr of extractAllEmailAddresses(raw || '')) {
      if (addr) targetSet.add(addr);
    }
  };

  addEmail(site.contactEmail, primarySet);
  for (const entry of site.emailHistory || []) {
    if (entry.direction === 'Outgoing') {
      addEmail(entry.toEmail, primarySet);
    }
  }
  for (const part of (site.secondaryEmails || '').split(/[,;\n]+/)) {
    for (const addr of extractAllEmailAddresses(part)) {
      if (!primarySet.has(addr)) secondarySet.add(addr);
    }
  }

  const allEmails = Array.from(new Set([...primarySet, ...secondarySet]));
  const cleanSiteDomain = (site.domainName || '')
    .trim()
    .toLowerCase()
    .replace(/^www\./, '');
  if (cleanSiteDomain) {
    domainSet.add(cleanSiteDomain);
  }
  for (const addr of allEmails) {
    const emailDomain = addr.split('@')[1] || '';
    if (emailDomain && !FREE_WEBMAIL_DOMAINS.has(emailDomain)) {
      domainSet.add(emailDomain);
    }
  }

  return {
    primaryEmails: Array.from(primarySet),
    secondaryEmails: Array.from(secondarySet),
    allEmails,
    siteEmailDomains: Array.from(domainSet),
  };
}

function getSiteOutreachStartMs(site: WebsiteRow): number | null {
  const candidates: number[] = [];
  const sentMs = parsePKTDateTimeToMs(site.emailSentDate || '');
  if (sentMs !== null) candidates.push(sentMs);
  for (const entry of site.emailHistory || []) {
    if (entry.direction === 'Outgoing') {
      const ms = parsePKTDateTimeToMs(entry.timestampPKT || '');
      if (ms !== null) candidates.push(ms);
    }
  }
  if (candidates.length === 0) return null;
  return Math.min(...candidates);
}

function tokenizeSubject(subject: string): string[] {
  return (subject || '')
    .toLowerCase()
    .replace(/[^a-z0-9áéíóúüñ]+/gi, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !SUBJECT_STOPWORDS.has(w));
}

export interface IncomingMessageCandidate {
  messageId: string;
  threadId: string;
  fromHeader: string;
  replyToHeader?: string;
  toHeader?: string;
  deliveredToHeader?: string;
  subject: string;
  bodyText: string;
  timestampMs: number;
  inReplyTo?: string;
  references?: string;
}

export interface MessageSiteMatchScore {
  score: number;
  matchType: 'Thread Reply' | 'New Email (Matched)' | 'Domain Match';
  matchReason: string;
  isBounce: boolean;
  mentionsDomain: boolean;
  outreachDeltaMs: number;
}

export function scoreIncomingMessageForSite(
  msg: IncomingMessageCandidate,
  site: WebsiteRow,
  senderEmail: string
): MessageSiteMatchScore {
  const lowerSender = (senderEmail || '').trim().toLowerCase();
  const fromAddr = extractEmailAddress(msg.fromHeader).toLowerCase();
  const replyToAddr = extractEmailAddress(msg.replyToHeader || '').toLowerCase();
  const isBounce = isBounceMessage(msg.fromHeader, msg.subject, msg.bodyText);

  if (fromAddr && fromAddr === lowerSender && !isBounce) {
    return {
      score: 0,
      matchType: 'Thread Reply',
      matchReason: 'Outgoing sender message',
      isBounce: false,
      mentionsDomain: false,
      outreachDeltaMs: Number.MAX_SAFE_INTEGER,
    };
  }

  const sameThread =
    Boolean(msg.threadId) &&
    (msg.threadId === site.gmailThreadId ||
      (Boolean(site.replyThreadId) && msg.threadId === site.replyThreadId));

  const replyHeadersBlob = `${msg.inReplyTo || ''} ${msg.references || ''}`.toLowerCase();
  const replyHeaderMatch =
    Boolean(replyHeadersBlob.trim()) &&
    ((Boolean(site.gmailMessageId) &&
      replyHeadersBlob.includes(site.gmailMessageId.toLowerCase())) ||
      (site.emailHistory || []).some(
        (e) =>
          e.direction === 'Outgoing' &&
          Boolean(e.id) &&
          replyHeadersBlob.includes(e.id.toLowerCase())
      ));

  if (
    !sameThread &&
    !isBounce &&
    (isAutomatedSenderAddress(fromAddr) ||
      (replyToAddr && isAutomatedSenderAddress(replyToAddr)))
  ) {
    return {
      score: 0,
      matchType: 'New Email (Matched)',
      matchReason: 'Automated no-reply sender',
      isBounce: false,
      mentionsDomain: false,
      outreachDeltaMs: Number.MAX_SAFE_INTEGER,
    };
  }

  const outreachStartMs = getSiteOutreachStartMs(site);
  if (
    !sameThread &&
    !replyHeaderMatch &&
    outreachStartMs !== null &&
    msg.timestampMs < outreachStartMs - 10 * 60 * 1000
  ) {
    return {
      score: 0,
      matchType: 'New Email (Matched)',
      matchReason: 'Sent prior to outreach',
      isBounce,
      mentionsDomain: false,
      outreachDeltaMs: Number.MAX_SAFE_INTEGER,
    };
  }

  const { primaryEmails, secondaryEmails, allEmails, siteEmailDomains } =
    getSiteContactEmails(site);

  const senderCandidates = Array.from(
    new Set([fromAddr, replyToAddr].filter(Boolean))
  );
  const exactPrimaryMatch = senderCandidates.some((addr) =>
    primaryEmails.includes(addr)
  );
  const exactSecondaryMatch = senderCandidates.some((addr) =>
    secondaryEmails.includes(addr)
  );

  const senderDomains = senderCandidates
    .map((addr) => addr.split('@')[1] || '')
    .filter((d) => d && !FREE_WEBMAIL_DOMAINS.has(d));
  const sameSiteDomainMatch = senderDomains.some((sd) =>
    siteEmailDomains.some(
      (siteDom) =>
        sd === siteDom || sd.endsWith(`.${siteDom}`) || siteDom.endsWith(`.${sd}`)
    )
  );

  const combinedTextLower = `${msg.subject}\n${msg.bodyText}`.toLowerCase();
  const cleanSiteDomain = (site.domainName || '')
    .trim()
    .toLowerCase()
    .replace(/^www\./, '');
  const bounceForSite =
    isBounce &&
    (allEmails.some((e) => combinedTextLower.includes(e)) ||
      (Boolean(cleanSiteDomain) && combinedTextLower.includes(cleanSiteDomain)));

  if (
    !sameThread &&
    !replyHeaderMatch &&
    !exactPrimaryMatch &&
    !exactSecondaryMatch &&
    !sameSiteDomainMatch &&
    !bounceForSite
  ) {
    return {
      score: 0,
      matchType: 'New Email (Matched)',
      matchReason: 'No sender or thread match',
      isBounce,
      mentionsDomain: false,
      outreachDeltaMs: Number.MAX_SAFE_INTEGER,
    };
  }

  let score = 0;
  const reasons: string[] = [];

  if (sameThread) {
    score += 60;
    reasons.push('same thread');
  }
  if (replyHeaderMatch) {
    score += 35;
    reasons.push('reply header');
  }
  if (bounceForSite) {
    score += 95;
    reasons.push('bounce for contacted email');
  } else if (exactPrimaryMatch) {
    score += 100;
    reasons.push('contact email match');
  } else if (exactSecondaryMatch) {
    score += 85;
    reasons.push('secondary email match');
  } else if (sameSiteDomainMatch) {
    score += 55;
    reasons.push('website domain sender');
  }

  // Subject & content conversation signals
  const domainStem = cleanSiteDomain.split('.')[0] || '';
  const escapedDomain = cleanSiteDomain.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const mentionsExactDomain =
    Boolean(cleanSiteDomain) &&
    new RegExp(`(^|[^a-z0-9-])${escapedDomain}([^a-z0-9-]|$)`, 'i').test(
      combinedTextLower
    );
  const mentionsDomainStem =
    domainStem.length >= 5 &&
    new RegExp(`\\b${domainStem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(
      combinedTextLower
    );
  const mentionsDomain = mentionsExactDomain || mentionsDomainStem;

  if (mentionsExactDomain) {
    score += 45;
    reasons.push('mentions domain');
  } else if (mentionsDomainStem) {
    score += 25;
    reasons.push('mentions site name');
  }

  const incomingSubjTokens = new Set(tokenizeSubject(msg.subject));
  const outgoingSubjects = [
    site.originalEmailSubject || '',
    ...(site.emailHistory || [])
      .filter((e) => e.direction === 'Outgoing')
      .map((e) => e.subject || ''),
  ].filter(Boolean);
  const subjectOverlapCount = outgoingSubjects.reduce((best, subj) => {
    const tokens = tokenizeSubject(subj);
    const hits = tokens.filter((t) => incomingSubjTokens.has(t)).length;
    return Math.max(best, hits);
  }, 0);
  if (subjectOverlapCount >= 2) {
    score += 30;
    reasons.push('subject match');
  } else if (subjectOverlapCount === 1) {
    score += 15;
    reasons.push('partial subject match');
  }

  const outreachKeywords =
    /\b(guest post|sponsored|editorial|article|collaboration|publishing|rates?|pricing|price|fee|cost|budget|backlink|do-?follow|paypal|payoneer|link insertion|niche edit|artículo|colaboración|tarifa|precio|enlace)\b|[$€£]\s*\d+/i;
  const hasOutreachIntent = outreachKeywords.test(combinedTextLower);
  if (hasOutreachIntent) {
    score += 25;
    reasons.push('outreach/pricing content');
  }

  const toAddrs = extractAllEmailAddresses(
    `${msg.toHeader || ''} ${msg.deliveredToHeader || ''}`
  );
  const expectedSender = (site.senderAccount || senderEmail || '').toLowerCase();
  if (expectedSender && toAddrs.includes(expectedSender)) {
    score += 15;
    reasons.push('addressed to outreach sender');
  }

  // Domain-only matches (different mailbox on same website domain) require conversation relevance
  if (
    !sameThread &&
    !replyHeaderMatch &&
    !exactPrimaryMatch &&
    !exactSecondaryMatch &&
    !bounceForSite &&
    !(mentionsDomain || subjectOverlapCount > 0 || hasOutreachIntent)
  ) {
    return {
      score: 0,
      matchType: 'Domain Match',
      matchReason: 'Same domain without outreach context',
      isBounce,
      mentionsDomain,
      outreachDeltaMs: Number.MAX_SAFE_INTEGER,
    };
  }

  const matchType: MessageSiteMatchScore['matchType'] = sameThread
    ? 'Thread Reply'
    : exactPrimaryMatch || exactSecondaryMatch || bounceForSite || replyHeaderMatch
      ? 'New Email (Matched)'
      : 'Domain Match';

  const outreachDeltaMs =
    outreachStartMs !== null
      ? Math.abs(msg.timestampMs - outreachStartMs)
      : Number.MAX_SAFE_INTEGER;

  return {
    score,
    matchType,
    matchReason: reasons.join(', '),
    isBounce,
    mentionsDomain,
    outreachDeltaMs,
  };
}

function gmailMessageToHistoryItem(
  msg: GmailMessage,
  senderEmail: string
): ThreadHistoryMessage {
  const from = getHeader(msg.payload?.headers, 'From');
  const to = getHeader(msg.payload?.headers, 'To');
  const subject = getHeader(msg.payload?.headers, 'Subject');
  const bodyText = extractPlainBody(msg.payload) || msg.snippet || '';
  const ts = msg.internalDate ? Number(msg.internalDate) : Date.now();
  const fromAddr = extractEmailAddress(from).toLowerCase();
  const lowerSender = senderEmail.trim().toLowerCase();
  const bounce = isBounceMessage(from, subject, bodyText);
  const isOutgoing =
    !bounce &&
    (!from ||
      fromAddr === lowerSender ||
      from.toLowerCase().includes(lowerSender));
  return {
    messageId: msg.id,
    threadId: msg.threadId,
    direction: isOutgoing ? 'Outgoing' : 'Incoming',
    fromEmail: from,
    toEmail: to,
    subject,
    bodyText,
    receivedAtPKT: formatPKTDateTime(ts),
    timestampMs: ts,
  };
}

async function searchGmailMessageIds(
  token: string,
  query: string,
  maxResults: number = 50
): Promise<string[]> {
  try {
    const res = await fetch(
      `${GMAIL_BASE}/messages?q=${encodeURIComponent(query)}&maxResults=${maxResults}`,
      {
        headers: { Authorization: `Bearer ${token}` },
      }
    );
    if (!res.ok) return [];
    const data = await parseJsonResponse<{
      messages?: Array<{ id: string; threadId?: string }>;
    }>(res, 'Gmail message search');
    return (data.messages || []).map((m) => m.id).filter(Boolean);
  } catch {
    return [];
  }
}

export async function fetchThreadReplies(
  token: string,
  senderEmail: string,
  sentSites: WebsiteRow[]
): Promise<RawThreadReply[]> {
  if (sentSites.length === 0) return [];

  const lowerSender = senderEmail.trim().toLowerCase();
  const seenMessageIds = new Set<string>();
  const fetchedThreadIds = new Set<string>();
  const siteMessagesMap = new Map<string, Map<string, ThreadHistoryMessage>>();
  const siteMatchMeta = new Map<
    string,
    Map<string, MessageSiteMatchScore['matchType']>
  >();

  const addMessageToSite = (
    siteId: string,
    histItem: ThreadHistoryMessage,
    matchType: MessageSiteMatchScore['matchType']
  ) => {
    let msgMap = siteMessagesMap.get(siteId);
    if (!msgMap) {
      msgMap = new Map<string, ThreadHistoryMessage>();
      siteMessagesMap.set(siteId, msgMap);
    }
    msgMap.set(histItem.messageId, histItem);

    let metaMap = siteMatchMeta.get(siteId);
    if (!metaMap) {
      metaMap = new Map();
      siteMatchMeta.set(siteId, metaMap);
    }
    metaMap.set(histItem.messageId, matchType);
  };

  // Layer 1: Check known Gmail threads (original outreach thread + any prior matched replyThreadId)
  const threadIdsToSiteIds = new Map<string, string[]>();
  for (const site of sentSites) {
    for (const tid of [site.gmailThreadId, site.replyThreadId]) {
      const cleanTid = (tid || '').trim();
      if (!cleanTid) continue;
      const list = threadIdsToSiteIds.get(cleanTid) || [];
      if (!list.includes(site.id)) list.push(site.id);
      threadIdsToSiteIds.set(cleanTid, list);
    }
  }

  const threadEntries = Array.from(threadIdsToSiteIds.entries());
  for (let i = 0; i < threadEntries.length; i += 6) {
    const chunk = threadEntries.slice(i, i + 6);
    await Promise.all(
      chunk.map(async ([threadId, siteIds]) => {
        try {
          const res = await fetch(
            `${GMAIL_BASE}/threads/${encodeURIComponent(threadId)}?format=full`,
            {
              headers: { Authorization: `Bearer ${token}` },
            }
          );
          if (!res.ok) return;
          const threadData = await parseJsonResponse<{
            id: string;
            messages?: GmailMessage[];
          }>(res, 'Gmail thread fetch');
          fetchedThreadIds.add(threadId);
          for (const msg of threadData.messages || []) {
            seenMessageIds.add(msg.id);
            const histItem = gmailMessageToHistoryItem(msg, senderEmail);
            for (const sid of siteIds) {
              addMessageToSite(sid, histItem, 'Thread Reply');
            }
          }
        } catch {
          // Continue checking remaining threads
        }
      })
    );
  }

  // Layer 2: Search Gmail inbox for newly composed emails / separate threads from contacted webmasters
  const allContactedEmails = new Set<string>();
  const allNonFreeDomains = new Set<string>();

  for (const site of sentSites) {
    const contacts = getSiteContactEmails(site);
    for (const email of contacts.allEmails) {
      allContactedEmails.add(email);
    }
    for (const dom of contacts.siteEmailDomains) {
      if (!FREE_WEBMAIL_DOMAINS.has(dom)) {
        allNonFreeDomains.add(dom);
      }
    }
  }

  const searchQueries: string[] = [];
  const emailList = Array.from(allContactedEmails);
  for (let i = 0; i < emailList.length; i += 12) {
    const slice = emailList.slice(i, i + 12);
    const fromExpr = slice.map((e) => `from:${e}`).join(' OR ');
    searchQueries.push(`(${fromExpr}) -from:${lowerSender} -in:drafts`);
  }

  const domainList = Array.from(allNonFreeDomains);
  for (let i = 0; i < domainList.length; i += 12) {
    const slice = domainList.slice(i, i + 12);
    const fromDomExpr = slice.map((d) => `from:@${d}`).join(' OR ');
    searchQueries.push(
      `(${fromDomExpr}) -from:${lowerSender} -in:drafts newer_than:60d`
    );
  }

  searchQueries.push(`(from:mailer-daemon OR from:postmaster) newer_than:30d`);

  const candidateMsgIdsSet = new Set<string>();
  for (let i = 0; i < searchQueries.length; i += 4) {
    const batchQueries = searchQueries.slice(i, i + 4);
    const idLists = await Promise.all(
      batchQueries.map((q) => searchGmailMessageIds(token, q, 50))
    );
    for (const ids of idLists) {
      for (const id of ids) {
        if (!seenMessageIds.has(id)) {
          candidateMsgIdsSet.add(id);
        }
      }
    }
  }

  const candidateMsgIds = Array.from(candidateMsgIdsSet);
  const newlyMatchedThreads = new Map<string, string>(); // threadId -> siteId

  for (let i = 0; i < candidateMsgIds.length; i += 6) {
    const chunk = candidateMsgIds.slice(i, i + 6);
    await Promise.all(
      chunk.map(async (msgId) => {
        if (seenMessageIds.has(msgId)) return;
        try {
          const res = await fetch(
            `${GMAIL_BASE}/messages/${encodeURIComponent(msgId)}?format=full`,
            {
              headers: { Authorization: `Bearer ${token}` },
            }
          );
          if (!res.ok) return;
          const msg = await parseJsonResponse<GmailMessage>(res, 'Gmail message fetch');
          seenMessageIds.add(msg.id);

          const headers = msg.payload?.headers;
          const fromHeader = getHeader(headers, 'From');
          const replyToHeader = getHeader(headers, 'Reply-To');
          const toHeader = getHeader(headers, 'To');
          const deliveredToHeader = getHeader(headers, 'Delivered-To');
          const subject = getHeader(headers, 'Subject');
          const inReplyTo = getHeader(headers, 'In-Reply-To');
          const references = getHeader(headers, 'References');
          const bodyText = extractPlainBody(msg.payload) || msg.snippet || '';
          const ts = msg.internalDate ? Number(msg.internalDate) : Date.now();

          const candidate: IncomingMessageCandidate = {
            messageId: msg.id,
            threadId: msg.threadId,
            fromHeader,
            replyToHeader,
            toHeader,
            deliveredToHeader,
            subject,
            bodyText,
            timestampMs: ts,
            inReplyTo,
            references,
          };

          let bestSite: WebsiteRow | null = null;
          let bestEval: MessageSiteMatchScore | null = null;

          for (const site of sentSites) {
            const evalRes = scoreIncomingMessageForSite(
              candidate,
              site,
              senderEmail
            );
            if (evalRes.score <= 0) continue;
            if (
              !bestEval ||
              evalRes.score > bestEval.score ||
              (evalRes.score === bestEval.score &&
                evalRes.mentionsDomain &&
                !bestEval.mentionsDomain) ||
              (evalRes.score === bestEval.score &&
                evalRes.mentionsDomain === bestEval.mentionsDomain &&
                evalRes.outreachDeltaMs < bestEval.outreachDeltaMs)
            ) {
              bestSite = site;
              bestEval = evalRes;
            }
          }

          if (!bestSite || !bestEval) return;

          const histItem = gmailMessageToHistoryItem(msg, senderEmail);
          if (histItem.direction !== 'Incoming') return;

          addMessageToSite(bestSite.id, histItem, bestEval.matchType);
          if (msg.threadId && !fetchedThreadIds.has(msg.threadId)) {
            newlyMatchedThreads.set(msg.threadId, bestSite.id);
          }
        } catch {
          // Continue checking remaining candidate messages
        }
      })
    );
  }

  // Fetch full threads for any newly matched standalone emails so full sub-conversations are preserved
  const newThreadEntries = Array.from(newlyMatchedThreads.entries());
  for (let i = 0; i < newThreadEntries.length; i += 6) {
    const chunk = newThreadEntries.slice(i, i + 6);
    await Promise.all(
      chunk.map(async ([threadId, siteId]) => {
        if (fetchedThreadIds.has(threadId)) return;
        try {
          const res = await fetch(
            `${GMAIL_BASE}/threads/${encodeURIComponent(threadId)}?format=full`,
            {
              headers: { Authorization: `Bearer ${token}` },
            }
          );
          if (!res.ok) return;
          const threadData = await parseJsonResponse<{
            id: string;
            messages?: GmailMessage[];
          }>(res, 'Gmail thread fetch');
          fetchedThreadIds.add(threadId);
          for (const msg of threadData.messages || []) {
            seenMessageIds.add(msg.id);
            const histItem = gmailMessageToHistoryItem(msg, senderEmail);
            addMessageToSite(siteId, histItem, 'New Email (Matched)');
          }
        } catch {
          // Non-blocking
        }
      })
    );
  }

  // Layer 3: Consolidate one clean RawThreadReply per site with complete chronological history
  const results: RawThreadReply[] = [];
  for (const site of sentSites) {
    const msgMap = siteMessagesMap.get(site.id);
    if (!msgMap || msgMap.size === 0) continue;

    const allMessages = Array.from(msgMap.values()).sort(
      (a, b) => a.timestampMs - b.timestampMs
    );

    const incomingMessages = allMessages.filter(
      (m) => m.direction === 'Incoming'
    );
    if (incomingMessages.length === 0) continue;

    const nonBounceIncoming = incomingMessages.filter(
      (m) => !isBounceMessage(m.fromEmail, m.subject, m.bodyText)
    );
    const latestIncoming =
      nonBounceIncoming[nonBounceIncoming.length - 1] ||
      incomingMessages[incomingMessages.length - 1];

    const detectedType =
      latestIncoming.threadId && latestIncoming.threadId === site.gmailThreadId
        ? 'Thread Reply'
        : siteMatchMeta.get(site.id)?.get(latestIncoming.messageId) ||
          'New Email (Matched)';

    results.push({
      siteId: site.id,
      domainName: site.domainName,
      fromEmail: latestIncoming.fromEmail,
      subject: latestIncoming.subject,
      snippet: latestIncoming.bodyText.slice(0, 140),
      bodyText: latestIncoming.bodyText,
      threadId: latestIncoming.threadId || site.gmailThreadId,
      messageId: latestIncoming.messageId,
      receivedAtPKT: latestIncoming.receivedAtPKT,
      matchType: detectedType,
      allMessages,
    });
  }

  return results;
}

export interface ThreadReplyInspection {
  found: boolean;
  authExpired?: boolean;
  error?: string;
  threadId?: string;
  originalSubject?: string;
  replySubject?: string;
  recipientEmail?: string;
  inReplyTo?: string;
  references?: string;
  sentBodies?: string[];
}

export async function inspectGmailThreadForReply(
  token: string,
  threadId: string,
  senderEmail: string,
  fallbackThreadId?: string
): Promise<ThreadReplyInspection> {
  const cleanThreadId = (threadId || '').trim();
  const cleanFallbackId = (fallbackThreadId || '').trim();
  if (!cleanThreadId && !cleanFallbackId) {
    return {
      found: false,
      error: 'Original Gmail thread ID is missing. Manual review required.',
    };
  }

  const primaryThreadToInspect = cleanThreadId || cleanFallbackId;
  let res: Response;
  try {
    res = await fetch(
      `${GMAIL_BASE}/threads/${encodeURIComponent(primaryThreadToInspect)}?format=full`,
      {
        headers: { Authorization: `Bearer ${token}` },
      }
    );
  } catch (err) {
    return {
      found: false,
      error:
        err instanceof Error
          ? `Unable to inspect Gmail thread: ${err.message}`
          : 'Unable to inspect Gmail thread.',
    };
  }

  if (!res.ok) {
    if (res.status === 401) {
      return {
        found: false,
        authExpired: true,
        error: 'Gmail session expired while verifying original thread.',
      };
    }
    return {
      found: false,
      error: `Original Gmail thread (${primaryThreadToInspect}) could not be verified (${res.status}). Manual review required.`,
    };
  }

  const threadParsed = await tryParseJsonObject<{
    id: string;
    messages?: GmailMessage[];
  }>(res);
  if (!threadParsed.data) {
    return {
      found: false,
      error: threadParsed.isHtml
        ? 'Gmail returned an HTML page instead of thread details. Please retry in a moment.'
        : `Could not read original Gmail thread (${primaryThreadToInspect}). Manual review required.`,
    };
  }
  const threadData = threadParsed.data;
  const messages = threadData.messages || [];
  if (messages.length === 0) {
    return {
      found: false,
      error: `Original Gmail thread (${primaryThreadToInspect}) has no messages. Manual review required.`,
    };
  }

  const lowerSender = senderEmail.toLowerCase();
  const firstSubject = getHeader(messages[0]?.payload?.headers, 'Subject').trim();

  // Prefer the latest non-bounce incoming message from the publisher
  const incomingMessages = messages.filter((msg) => {
    const from = getHeader(msg.payload?.headers, 'From').toLowerCase();
    return (
      from &&
      !from.includes(lowerSender) &&
      !from.includes('mailer-daemon') &&
      !from.includes('postmaster')
    );
  });

  const targetMsg =
    incomingMessages[incomingMessages.length - 1] || messages[messages.length - 1];
  const targetHeaders = targetMsg.payload?.headers;

  const targetSubject = getHeader(targetHeaders, 'Subject').trim() || firstSubject;
  const originalSubject = firstSubject || targetSubject;
  const replySubject = originalSubject
    ? /^re:/i.test(originalSubject)
      ? originalSubject
      : `Re: ${originalSubject}`
    : '';

  const messageIdHeader =
    getHeader(targetHeaders, 'Message-ID') || getHeader(targetHeaders, 'Message-Id');
  const existingRefs = getHeader(targetHeaders, 'References');
  const references = [existingRefs, messageIdHeader]
    .filter(Boolean)
    .join(' ')
    .trim();

  const replyToHeader = getHeader(targetHeaders, 'Reply-To');
  const fromHeader = getHeader(targetHeaders, 'From');
  const toHeader = getHeader(messages[0]?.payload?.headers, 'To');

  let recipientEmail = '';
  if (incomingMessages.length > 0) {
    recipientEmail =
      extractEmailAddress(replyToHeader) || extractEmailAddress(fromHeader);
  }
  if (!recipientEmail) {
    recipientEmail = extractEmailAddress(toHeader);
  }

  const sentBodies = messages
    .filter((msg) => {
      const from = getHeader(msg.payload?.headers, 'From').toLowerCase();
      return !from || from.includes(lowerSender);
    })
    .map((msg) => extractPlainBody(msg.payload) || msg.snippet || '');

  // Also collect sentBodies from the original outreach thread if publisher replied via a new thread
  if (cleanFallbackId && cleanFallbackId !== primaryThreadToInspect) {
    try {
      const fbRes = await fetch(
        `${GMAIL_BASE}/threads/${encodeURIComponent(cleanFallbackId)}?format=full`,
        {
          headers: { Authorization: `Bearer ${token}` },
        }
      );
      if (fbRes.ok) {
        const fbParsed = await tryParseJsonObject<{ messages?: GmailMessage[] }>(fbRes);
        const fbData = fbParsed.data || {};
        for (const msg of fbData.messages || []) {
          const from = getHeader(msg.payload?.headers, 'From').toLowerCase();
          if (!from || from.includes(lowerSender)) {
            sentBodies.push(extractPlainBody(msg.payload) || msg.snippet || '');
          }
        }
      }
    } catch {
      // Non-blocking fallback check
    }
  }

  return {
    found: true,
    threadId: threadData.id,
    originalSubject,
    replySubject,
    recipientEmail,
    inReplyTo: messageIdHeader,
    references,
    sentBodies,
  };
}

