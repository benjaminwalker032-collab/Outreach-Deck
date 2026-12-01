export function normalizeWebsiteUrl(rawInput: string): {
  valid: boolean;
  websiteUrl: string;
  domainName: string;
  reason?: string;
} {
  const trimmed = (rawInput || '').trim();
  if (!trimmed) {
    return { valid: false, websiteUrl: '', domainName: '', reason: 'Empty URL' };
  }

  // Reject obvious non-URLs or javascript:/data: schemes
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('javascript:') || lower.startsWith('data:') || lower.startsWith('mailto:')) {
    return { valid: false, websiteUrl: '', domainName: '', reason: 'Unsupported URI scheme' };
  }

  let candidate = trimmed;
  if (!/^https?:\/\//i.test(candidate)) {
    candidate = `https://${candidate}`;
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { valid: false, websiteUrl: '', domainName: '', reason: 'Only http/https allowed' };
    }

    const hostname = parsed.hostname.toLowerCase();
    if (!hostname || !hostname.includes('.') || hostname.endsWith('.')) {
      return { valid: false, websiteUrl: '', domainName: '', reason: 'Invalid hostname' };
    }

    // Block loopback / private hostnames
    if (
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === '0.0.0.0' ||
      hostname.startsWith('10.') ||
      hostname.startsWith('192.168.') ||
      hostname.startsWith('169.254.')
    ) {
      return { valid: false, websiteUrl: '', domainName: '', reason: 'Private or local address blocked' };
    }

    const domainName = hostname.replace(/^www\./, '');
    const normalizedUrl = `${parsed.protocol}//${hostname}${parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '')}`;

    return {
      valid: true,
      websiteUrl: normalizedUrl,
      domainName,
    };
  } catch {
    return { valid: false, websiteUrl: '', domainName: '', reason: 'Malformed URL' };
  }
}

const EMAIL_SYNTAX_REGEX = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;

const INVALID_EMAIL_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.css', '.js', '.woff', '.woff2'];
const IGNORED_EMAIL_DOMAINS = [
  'example.com',
  'example.org',
  'sentry.io',
  'wixpress.com',
  'wordpress.org',
  'w3.org',
  'schema.org',
  'gravatar.com',
  'cloudflare.com',
];

export function isValidOutreachEmail(email: string): { valid: boolean; reason?: string } {
  const cleaned = (email || '').trim().toLowerCase();
  if (!cleaned || cleaned === 'not found' || cleaned === 'unknown') {
    return { valid: false, reason: 'Missing email' };
  }
  if (!EMAIL_SYNTAX_REGEX.test(cleaned)) {
    return { valid: false, reason: 'Invalid email syntax' };
  }
  const [, domain] = cleaned.split('@');
  if (!domain || domain.length < 4 || !domain.includes('.')) {
    return { valid: false, reason: 'Invalid email domain' };
  }
  if (INVALID_EMAIL_EXTENSIONS.some((ext) => cleaned.endsWith(ext))) {
    return { valid: false, reason: 'Asset filename matched as email' };
  }
  if (IGNORED_EMAIL_DOMAINS.includes(domain)) {
    return { valid: false, reason: 'System/placeholder email domain' };
  }
  return { valid: true };
}

const EMAIL_PRIORITY_PREFIXES: Array<{ prefix: string; score: number }> = [
  { prefix: 'publicidad@', score: 100 },
  { prefix: 'redaccion@', score: 98 },
  { prefix: 'editorial@', score: 96 },
  { prefix: 'colaboraciones@', score: 95 },
  { prefix: 'colabora@', score: 94 },
  { prefix: 'marketing@', score: 92 },
  { prefix: 'prensa@', score: 90 },
  { prefix: 'press@', score: 88 },
  { prefix: 'advertising@', score: 86 },
  { prefix: 'advertise@', score: 85 },
  { prefix: 'ads@', score: 84 },
  { prefix: 'sponsored@', score: 83 },
  { prefix: 'partnerships@', score: 82 },
  { prefix: 'partner@', score: 80 },
  { prefix: 'editor@', score: 78 },
  { prefix: 'commercial@', score: 76 },
  { prefix: 'comercial@', score: 75 },
  { prefix: 'negocios@', score: 74 },
  { prefix: 'business@', score: 72 },
  { prefix: 'director@', score: 70 },
  { prefix: 'admin@', score: 50 },
  { prefix: 'contacto@', score: 45 },
  { prefix: 'contact@', score: 44 },
  { prefix: 'hola@', score: 42 },
  { prefix: 'hello@', score: 40 },
  { prefix: 'info@', score: 35 },
  { prefix: 'soporte@', score: 15 },
  { prefix: 'support@', score: 15 },
  { prefix: 'noreply@', score: -100 },
  { prefix: 'no-reply@', score: -100 },
  { prefix: 'privacy@', score: 10 },
  { prefix: 'privacidad@', score: 10 },
  { prefix: 'dpo@', score: 5 },
  { prefix: 'rgpd@', score: 5 },
];

export function rankAndFilterEmails(rawEmails: string[]): {
  primaryEmail: string;
  secondaryEmails: string[];
} {
  const unique = new Map<string, number>();

  for (const raw of rawEmails) {
    const cleaned = raw.trim().toLowerCase().replace(/^mailto:/, '').split('?')[0].trim();
    const validation = isValidOutreachEmail(cleaned);
    if (!validation.valid) continue;
    if (cleaned.startsWith('noreply@') || cleaned.startsWith('no-reply@')) continue;

    let score = 30;
    for (const rule of EMAIL_PRIORITY_PREFIXES) {
      if (cleaned.startsWith(rule.prefix)) {
        score = rule.score;
        break;
      }
    }
    const existing = unique.get(cleaned);
    if (existing === undefined || score > existing) {
      unique.set(cleaned, score);
    }
  }

  const sorted = Array.from(unique.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([email]) => email);

  if (sorted.length === 0) {
    return { primaryEmail: 'Not Found', secondaryEmails: [] };
  }

  return {
    primaryEmail: sorted[0],
    secondaryEmails: sorted.slice(1),
  };
}

export function extractNumericPrice(priceText: string): number | null {
  if (!priceText) return null;
  const cleaned = priceText.replace(/,/g, '.');
  const match = cleaned.match(/(\d+(?:\.\d{1,2})?)/);
  if (!match) return null;
  const val = Number(match[1]);
  return Number.isFinite(val) ? val : null;
}
