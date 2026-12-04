export function isHtmlPayload(contentType: string, rawText: string): boolean {
  const ct = (contentType || '').toLowerCase();
  if (ct.includes('text/html') || ct.includes('application/xhtml+xml')) {
    return true;
  }
  const trimmed = (rawText || '').trimStart().toLowerCase();
  return (
    trimmed.startsWith('<!doctype') ||
    trimmed.startsWith('<html') ||
    trimmed.startsWith('<head') ||
    trimmed.startsWith('<body') ||
    trimmed.startsWith('<script') ||
    trimmed.startsWith('<title')
  );
}

export interface ParsedJsonAttempt<T = Record<string, unknown>> {
  data: T | null;
  isHtml: boolean;
  rawText: string;
}

export async function tryParseJsonObject<T = Record<string, unknown>>(
  res: Response
): Promise<ParsedJsonAttempt<T>> {
  const rawText = await res.text();
  const contentType = res.headers.get('content-type') || '';
  const isHtml = isHtmlPayload(contentType, rawText);

  if (isHtml || !rawText.trim()) {
    return { data: null, isHtml, rawText };
  }

  try {
    return {
      data: JSON.parse(rawText) as T,
      isHtml: false,
      rawText,
    };
  } catch {
    return {
      data: null,
      isHtml: false,
      rawText,
    };
  }
}

export function buildHtmlResponseError(
  status: number,
  contextLabel: string
): Error & { status: number; code: string } {
  const msg =
    status >= 400
      ? `${contextLabel} received an HTML error page instead of JSON (HTTP ${status}). The server may be restarting or the endpoint is unavailable—please try again.`
      : `${contextLabel} received an HTML page instead of JSON (HTTP ${status}). Please reload the app and try again.`;
  const err = new Error(msg) as Error & { status: number; code: string };
  err.status = status >= 400 ? status : 502;
  err.code = 'HTML_RESPONSE_RECEIVED';
  return err;
}

export async function parseJsonResponse<T>(
  res: Response,
  contextLabel: string = 'Request'
): Promise<T> {
  const rawText = await res.text();
  const contentType = res.headers.get('content-type') || '';

  if (isHtmlPayload(contentType, rawText)) {
    throw buildHtmlResponseError(res.status, contextLabel);
  }

  if (!rawText.trim()) {
    if (!res.ok) {
      const err = new Error(
        `${contextLabel} failed with HTTP ${res.status} and an empty response.`
      ) as Error & { status?: number };
      err.status = res.status;
      throw err;
    }
    return {} as T;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    const err = new Error(
      `${contextLabel} returned invalid JSON (HTTP ${res.status}). Please retry in a moment.`
    ) as Error & { status?: number; code?: string };
    err.status = res.ok ? 502 : res.status;
    err.code = 'INVALID_JSON_RESPONSE';
    throw err;
  }

  if (!res.ok) {
    const errObj = parsed as {
      error?: string | { message?: string };
      message?: string;
      code?: string;
    };
    const msg =
      typeof errObj?.error === 'string' && errObj.error.trim()
        ? errObj.error.trim()
        : typeof errObj?.error === 'object' && errObj.error?.message
          ? errObj.error.message
          : typeof errObj?.message === 'string' && errObj.message.trim()
            ? errObj.message.trim()
            : `${contextLabel} failed (HTTP ${res.status}).`;
    const err = new Error(msg) as Error & { status?: number; code?: string };
    err.status = res.status;
    err.code = errObj?.code;
    throw err;
  }

  return parsed as T;
}
