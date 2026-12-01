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
    let msg = `Gmail send error (${res.status})`;
    try {
      const parsed = JSON.parse(errText) as { error?: { message?: string } };
      if (parsed.error?.message) msg = parsed.error.message;
    } catch {
      if (errText) msg = errText;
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

export interface ThreadHistoryMessage {
  messageId: string;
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
  allMessages: ThreadHistoryMessage[];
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
    const allMessages: ThreadHistoryMessage[] = messages.map((msg) => {
      const from = getHeader(msg.payload?.headers, 'From');
      const to = getHeader(msg.payload?.headers, 'To');
      const subject = getHeader(msg.payload?.headers, 'Subject');
      const bodyText = extractPlainBody(msg.payload) || msg.snippet || '';
      const ts = msg.internalDate ? Number(msg.internalDate) : Date.now();
      const isOutgoing = !from || from.toLowerCase().includes(lowerSender);
      return {
        messageId: msg.id,
        direction: isOutgoing ? 'Outgoing' : 'Incoming',
        fromEmail: from,
        toEmail: to,
        subject,
        bodyText,
        receivedAtPKT: formatPKTDateTime(ts),
        timestampMs: ts,
      };
    });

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
      allMessages,
    });
  }

  return results;
}

function extractEmailAddress(headerVal: string): string {
  const match = (headerVal || '').match(/<([^>\s]+@[^>\s]+)>/);
  if (match) return match[1].trim();
  const bare = (headerVal || '').match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
  return bare ? bare[0].trim() : '';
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
  senderEmail: string
): Promise<ThreadReplyInspection> {
  const cleanThreadId = (threadId || '').trim();
  if (!cleanThreadId) {
    return {
      found: false,
      error: 'Original Gmail thread ID is missing. Manual review required.',
    };
  }

  let res: Response;
  try {
    res = await fetch(
      `${GMAIL_BASE}/threads/${encodeURIComponent(cleanThreadId)}?format=full`,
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
      error: `Original Gmail thread (${cleanThreadId}) could not be verified (${res.status}). Manual review required.`,
    };
  }

  const threadData = (await res.json()) as {
    id: string;
    messages?: GmailMessage[];
  };
  const messages = threadData.messages || [];
  if (messages.length === 0) {
    return {
      found: false,
      error: `Original Gmail thread (${cleanThreadId}) has no messages. Manual review required.`,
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

