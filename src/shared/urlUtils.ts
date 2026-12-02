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
    const normalizedUrl = `${parsed.protocol}//${hostname}`;

    return {
      valid: true,
      websiteUrl: normalizedUrl,
      domainName,
    };
  } catch {
    return { valid: false, websiteUrl: '', domainName: '', reason: 'Malformed URL' };
  }
}

export function extractRootDomain(rawInput: string, fallbackDomain = ''): string {
  const cleaned = (rawInput || '')
    .trim()
    .replace(/^[`"'*[\s]+|[`"'*\].,;:\s]+$/g, '');
  if (!cleaned) return fallbackDomain;
  const norm = normalizeWebsiteUrl(cleaned);
  if (norm.valid && norm.domainName) {
    return norm.domainName;
  }
  return fallbackDomain;
}

const EMAIL_SYNTAX_REGEX = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;

const INVALID_EMAIL_EXTENSIONS = [
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.svg',
  '.webp',
  '.avif',
  '.ico',
  '.css',
  '.js',
  '.mjs',
  '.map',
  '.json',
  '.xml',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.eot',
  '.pdf',
  '.mp4',
  '.mp3',
];

const IGNORED_EMAIL_DOMAINS = [
  'example.com',
  'example.org',
  'example.net',
  'domain.com',
  'yourdomain.com',
  'email.com',
  'test.com',
  'sentry.io',
  'sentry.wixpress.com',
  'sentry-next.wixpress.com',
  'wixpress.com',
  'wordpress.org',
  'elementor.com',
  'yoast.com',
  'w3.org',
  'schema.org',
  'gravatar.com',
  'cloudflare.com',
  'jquery.com',
  'fontawesome.com',
  'typekit.net',
  'googleapis.com',
  'gstatic.com',
  'iubenda.com',
  'complianz.io',
  'cookiebot.com',
  'cookieyes.com',
  'onetrust.com',
];

export function isValidOutreachEmail(email: string): { valid: boolean; reason?: string } {
  const cleaned = (email || '').trim().toLowerCase();
  if (!cleaned || cleaned === 'not found' || cleaned === 'unknown') {
    return { valid: false, reason: 'Missing email' };
  }
  if (!EMAIL_SYNTAX_REGEX.test(cleaned)) {
    return { valid: false, reason: 'Invalid email syntax' };
  }
  const [localPart, domain] = cleaned.split('@');
  if (!localPart || !domain || domain.length < 4 || !domain.includes('.')) {
    return { valid: false, reason: 'Invalid email domain' };
  }
  if (localPart.startsWith('u00') || domain.includes('..') || /\d{4,}$/.test(domain)) {
    return { valid: false, reason: 'Escaped or malformed artifact matched as email' };
  }
  if (/^\d+x\.[a-z]+$/i.test(domain) || /@\d+x\./i.test(cleaned)) {
    return { valid: false, reason: 'Retina image filename matched as email' };
  }
  const tld = domain.split('.').pop() || '';
  if (!/^[a-z]{2,12}$/.test(tld)) {
    return { valid: false, reason: 'Invalid email TLD' };
  }
  if (INVALID_EMAIL_EXTENSIONS.some((ext) => cleaned.endsWith(ext) || domain.endsWith(ext))) {
    return { valid: false, reason: 'Asset filename matched as email' };
  }
  if (
    IGNORED_EMAIL_DOMAINS.some(
      (ignored) => domain === ignored || domain.endsWith(`.${ignored}`)
    )
  ) {
    return { valid: false, reason: 'System/placeholder email domain' };
  }
  return { valid: true };
}

const EMAIL_PRIORITY_PREFIXES: Array<{ prefix: string; score: number }> = [
  { prefix: 'publicidad@', score: 100 },
  { prefix: 'pubblicita@', score: 100 },
  { prefix: 'publicite@', score: 100 },
  { prefix: 'werbung@', score: 100 },
  { prefix: 'anuncie@', score: 99 },
  { prefix: 'redaccion@', score: 98 },
  { prefix: 'redazione@', score: 98 },
  { prefix: 'redaction@', score: 98 },
  { prefix: 'redaktion@', score: 98 },
  { prefix: 'editorial@', score: 96 },
  { prefix: 'colaboraciones@', score: 95 },
  { prefix: 'colabora@', score: 94 },
  { prefix: 'collaborazioni@', score: 94 },
  { prefix: 'partenariats@', score: 94 },
  { prefix: 'partenariat@', score: 93 },
  { prefix: 'marketing@', score: 92 },
  { prefix: 'prensa@', score: 90 },
  { prefix: 'presse@', score: 90 },
  { prefix: 'press@', score: 88 },
  { prefix: 'media@', score: 87 },
  { prefix: 'advertising@', score: 86 },
  { prefix: 'advertise@', score: 85 },
  { prefix: 'ads@', score: 84 },
  { prefix: 'sponsored@', score: 83 },
  { prefix: 'partnerships@', score: 82 },
  { prefix: 'partner@', score: 80 },
  { prefix: 'editor@', score: 78 },
  { prefix: 'news@', score: 77 },
  { prefix: 'desk@', score: 77 },
  { prefix: 'commercial@', score: 76 },
  { prefix: 'comercial@', score: 75 },
  { prefix: 'negocios@', score: 74 },
  { prefix: 'business@', score: 72 },
  { prefix: 'director@', score: 70 },
  { prefix: 'office@', score: 55 },
  { prefix: 'admin@', score: 50 },
  { prefix: 'contacto@', score: 45 },
  { prefix: 'contatti@', score: 45 },
  { prefix: 'contato@', score: 45 },
  { prefix: 'kontakt@', score: 45 },
  { prefix: 'contact@', score: 44 },
  { prefix: 'hola@', score: 42 },
  { prefix: 'ciao@', score: 42 },
  { prefix: 'bonjour@', score: 42 },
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
  { prefix: 'gdpr@', score: 5 },
];

const IGNORED_EMAIL_LOCAL_PARTS = new Set([
  'noreply',
  'no-reply',
  'donotreply',
  'do-not-reply',
  'mailer-daemon',
  'postmaster',
  'bounce',
  'bounces',
  'example',
  'test',
  'yourname',
  'youremail',
  'name',
  'email',
  'correo',
  'tuemail',
  'tucorreo',
  'nombre',
  'usuario',
  'user',
  'placeholder',
  'abuse',
]);

export function rankAndFilterEmails(
  rawEmails: string[],
  siteDomain?: string
): {
  primaryEmail: string;
  secondaryEmails: string[];
} {
  const unique = new Map<string, number>();
  const cleanSiteDomain = (siteDomain || '').toLowerCase().replace(/^www\./, '');

  for (const raw of rawEmails) {
    let cleaned = raw
      .trim()
      .toLowerCase()
      .replace(/^mailto:/, '')
      .split('?')[0]
      .replace(/^[<('"[\s]+|[>)'"\].,;:\s]+$/g, '')
      .trim();
    if (cleaned.includes('%40')) {
      try {
        cleaned = decodeURIComponent(cleaned).trim().toLowerCase();
      } catch {
        // Keep cleaned as-is
      }
    }
    const validation = isValidOutreachEmail(cleaned);
    if (!validation.valid) continue;
    const [localPart, emailDomain] = cleaned.split('@');
    if (!localPart || !emailDomain) continue;
    if (IGNORED_EMAIL_LOCAL_PARTS.has(localPart)) continue;
    if (localPart.length > 48 || /^[a-f0-9]{24,}$/i.test(localPart)) continue;

    let score = 30;
    for (const rule of EMAIL_PRIORITY_PREFIXES) {
      if (cleaned.startsWith(rule.prefix)) {
        score = rule.score;
        break;
      }
    }

    // Strongly prefer emails belonging to the publisher's own domain over 3rd-party footer links
    if (
      cleanSiteDomain &&
      (emailDomain === cleanSiteDomain || emailDomain.endsWith(`.${cleanSiteDomain}`))
    ) {
      score += 40;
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
  const match = priceText.match(/\d[\d.,]*/);
  if (!match) return null;
  let numStr = match[0];
  const hasDot = numStr.includes('.');
  const hasComma = numStr.includes(',');
  if (hasDot && hasComma) {
    if (numStr.lastIndexOf(',') > numStr.lastIndexOf('.')) {
      numStr = numStr.replace(/\./g, '').replace(',', '.');
    } else {
      numStr = numStr.replace(/,/g, '');
    }
  } else if (hasComma) {
    if (/^\d{1,3}(?:,\d{3})+$/.test(numStr)) {
      numStr = numStr.replace(/,/g, '');
    } else {
      numStr = numStr.replace(',', '.');
    }
  }
  const val = Number(numStr);
  return Number.isFinite(val) ? val : null;
}
