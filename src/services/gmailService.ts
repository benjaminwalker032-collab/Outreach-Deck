import { formatPKTDateTime } from '../shared/timezone.ts';
import type { WebsiteRow } from '../shared/types.ts';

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
  const data = (await res.json()) as {
    emailAddress: string;
    messagesTotal?: number;
  };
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

  const listData = (await listRes.json()) as {
    drafts?: Array<{ id: string }>;
  };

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
    const detail = (await detailRes.json()) as {
      id: string;
      message?: GmailMessage;
    };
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
  }
): Promise<{ ok: boolean; messageId?: string; threadId?: string; error?: string }> {
  if (!params.fromEmail) {
    return { ok: false, error: 'Connected Gmail sender address is missing.' };
  }

  const headers = [
    `From: "${params.fromName.replace(/"/g, '')}" <${params.fromEmail}>`,
    `To: ${params.toEmail}`,
    `Subject: ${encodeMimeSubject(params.subject)}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: 8bit',
  ];

  const rawMime = `${headers.join('\r\n')}\r\n\r\n${params.body}`;
  const raw = toBase64Url(rawMime);

  const payload: { raw: string; threadId?: string } = { raw };
  if (params.threadId) {
    payload.threadId = params.threadId;
  }

  const res = await fetch(`${GMAIL_BASE}/messages/send`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const errText = await res.text();
    let msg = `Gmail send error (${res.status})`;
    try {
      const parsed = JSON.parse(errText) as { error?: { message?: string } };
      if (parsed.error?.message) msg = parsed.error.message;
    } catch {
      if (errText) msg = errText;
    }
    return { ok: false, error: msg };
  }

  const sent = (await res.json()) as { id: string; threadId: string };
  if (!sent.id) {
    return { ok: false, error: 'Gmail did not return a confirmed message ID.' };
  }

  return {
    ok: true,
    messageId: sent.id,
    threadId: sent.threadId,
  };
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
}

export async function fetchThreadReplies(
  token: string,
  senderEmail: string,
  sentSites: WebsiteRow[]
): Promise<RawThreadReply[]> {
  const results: RawThreadReply[] = [];
  const lowerSender = senderEmail.toLowerCase();

  for (const site of sentSites) {
    if (!site.gmailThreadId) continue;

    const res = await fetch(
      `${GMAIL_BASE}/threads/${encodeURIComponent(site.gmailThreadId)}?format=full`,
      {
        headers: { Authorization: `Bearer ${token}` },
      }
    );
    if (!res.ok) continue;

    const threadData = (await res.json()) as {
      id: string;
      messages?: GmailMessage[];
    };

    const messages = threadData.messages || [];
    // Find latest message NOT sent by our own account
    const incoming = [...messages].reverse().find((msg) => {
      const from = getHeader(msg.payload?.headers, 'From').toLowerCase();
      return from && !from.includes(lowerSender);
    });

    if (!incoming) continue;

    const from = getHeader(incoming.payload?.headers, 'From');
    const subject = getHeader(incoming.payload?.headers, 'Subject');
    const bodyText = extractPlainBody(incoming.payload) || incoming.snippet || '';
    const ts = incoming.internalDate ? Number(incoming.internalDate) : Date.now();

    results.push({
      siteId: site.id,
      domainName: site.domainName,
      fromEmail: from,
      subject,
      snippet: incoming.snippet || bodyText.slice(0, 140),
      bodyText,
      threadId: threadData.id,
      messageId: incoming.id,
      receivedAtPKT: formatPKTDateTime(ts),
    });
  }

  return results;
}
