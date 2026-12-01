import dns from 'node:dns/promises';
import net from 'node:net';
import * as cheerio from 'cheerio';
import { analyzeSiteContentWithGemini, deterministicFallbackAnalysis } from './gemini.ts';
import { normalizeCountryName } from '../src/shared/countryUtils.ts';
import { normalizeWebsiteUrl, rankAndFilterEmails } from '../src/shared/urlUtils.ts';
import { formatPKTDateTime } from '../src/shared/timezone.ts';
import type { FitScore, ResearchStatus, SiteLanguage } from '../src/shared/types.ts';

function isPrivateOrReservedIp(ip: string): boolean {
  const clean = ip.replace(/^::ffff:/i, '');
  if (net.isIPv4(clean)) {
    const parts = clean.split('.').map(Number);
    if (parts.length !== 4) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(clean)) {
    const lower = clean.toLowerCase();
    if (lower === '::1' || lower === '::') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80')) {
      return true;
    }
    return false;
  }
  return true;
}

async function assertSafeExternalUrl(rawUrl: string): Promise<URL> {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http and https URLs are permitted.');
  }

  const hostname = parsed.hostname.toLowerCase();
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    throw new Error('Private or local hostnames are not permitted.');
  }

  if (net.isIP(hostname)) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new Error('Private or reserved IP addresses are not permitted.');
    }
    return parsed;
  }

  const records = await dns.lookup(hostname, { all: true });
  if (!records || records.length === 0) {
    throw new Error(`DNS lookup failed for ${hostname}`);
  }
  for (const record of records) {
    if (isPrivateOrReservedIp(record.address)) {
      throw new Error('Resolved IP belongs to a restricted private network.');
    }
  }
  return parsed;
}

async function safeFetchPage(
  targetUrl: string,
  timeoutMs: number = 10000
): Promise<{ ok: boolean; status: number; finalUrl: string; html: string; error?: string }> {
  let currentUrl = targetUrl;
  for (let hop = 0; hop < 5; hop++) {
    let parsed: URL;
    try {
      parsed = await assertSafeExternalUrl(currentUrl);
    } catch (err) {
      return {
        ok: false,
        status: 0,
        finalUrl: currentUrl,
        html: '',
        error: err instanceof Error ? err.message : 'URL validation failed',
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(parsed.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Accept:
            'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9,es-ES;q=0.8,es;q=0.7',
          'Cache-Control': 'no-cache',
          'Upgrade-Insecure-Requests': '1',
        },
      });

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) {
          return {
            ok: false,
            status: response.status,
            finalUrl: currentUrl,
            html: '',
            error: `HTTP ${response.status} redirect without Location`,
          };
        }
        currentUrl = new URL(location, parsed).toString();
        continue;
      }

      if (!response.ok) {
        return {
          ok: false,
          status: response.status,
          finalUrl: currentUrl,
          html: '',
          error: `HTTP ${response.status}`,
        };
      }

      const contentType = response.headers.get('content-type') || '';
      if (!contentType.includes('text/html') && !contentType.includes('application/xhtml')) {
        return {
          ok: false,
          status: response.status,
          finalUrl: currentUrl,
          html: '',
          error: `Non-HTML content (${contentType || 'unknown'})`,
        };
      }

      const html = await response.text();
      return {
        ok: true,
        status: response.status,
        finalUrl: currentUrl,
        html: html.slice(0, 450000),
      };
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.name === 'AbortError'
            ? 'Request timed out'
            : err.message
          : 'Network error';
      return {
        ok: false,
        status: 0,
        finalUrl: currentUrl,
        html: '',
        error: msg,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    ok: false,
    status: 0,
    finalUrl: currentUrl,
    html: '',
    error: 'Too many redirects',
  };
}

const EMAIL_TEXT_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const OBFUSCATED_EMAIL_REGEX =
  /([a-zA-Z0-9._%+-]+)\s*(?:\[at\]|\(at\)|\{at\}|\[@\]|\(a\)|\bat\b|\[arroba\]|\(arroba\)|\barroba\b|\[chiocciola\]|\(chiocciola\)|\[arobase\]|\(arobase\)|@)\s*([a-zA-Z0-9-]+(?:\s*(?:\[dot\]|\(dot\)|\{dot\}|\[punto\]|\(punto\)|\[point\]|\(point\)|\.)\s*[a-zA-Z0-9-]+)*)\s*(?:\[dot\]|\(dot\)|\{dot\}|\[punto\]|\(punto\)|\[point\]|\(point\)|\.)\s*([a-zA-Z]{2,10})/gi;

function decodeHtmlEmailEntities(input: string): string {
  return input
    .replace(/&#0*64;|&#x0*40;|&commat;/gi, '@')
    .replace(/&#0*46;|&#x0*2e;|&period;/gi, '.')
    .replace(/&#0*45;|&#x0*2d;/gi, '-')
    .replace(/&#0*95;|&#x0*5f;/gi, '_')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&');
}

function decodeCfEmail(encoded: string): string | null {
  try {
    const clean = encoded.trim();
    if (clean.length < 4) return null;
    const key = parseInt(clean.slice(0, 2), 16);
    if (Number.isNaN(key)) return null;
    let out = '';
    for (let i = 2; i < clean.length; i += 2) {
      const code = parseInt(clean.slice(i, i + 2), 16);
      if (Number.isNaN(code)) return null;
      out += String.fromCharCode(code ^ key);
    }
    return out.includes('@') ? out : null;
  } catch {
    return null;
  }
}

const PRIORITY_LINK_RULES: Array<{ keyword: string; weight: number }> = [
  { keyword: 'write-for-us', weight: 100 },
  { keyword: 'guest-post', weight: 98 },
  { keyword: 'escribe', weight: 96 },
  { keyword: 'colabora', weight: 95 },
  { keyword: 'colaboraciones', weight: 95 },
  { keyword: 'collabora', weight: 95 },
  { keyword: 'partenariat', weight: 95 },
  { keyword: 'publicidad', weight: 94 },
  { keyword: 'pubblicita', weight: 94 },
  { keyword: 'publicite', weight: 94 },
  { keyword: 'advertise', weight: 94 },
  { keyword: 'werbung', weight: 94 },
  { keyword: 'anuncie', weight: 93 },
  { keyword: 'anunciate', weight: 92 },
  { keyword: 'media-kit', weight: 90 },
  { keyword: 'sponsored', weight: 88 },
  { keyword: 'contacto', weight: 86 },
  { keyword: 'contatti', weight: 86 },
  { keyword: 'contatto', weight: 85 },
  { keyword: 'contactez', weight: 86 },
  { keyword: 'kontakt', weight: 86 },
  { keyword: 'contato', weight: 86 },
  { keyword: 'contact', weight: 85 },
  { keyword: 'contactar', weight: 82 },
  { keyword: 'scrivici', weight: 82 },
  { keyword: 'redaccion', weight: 80 },
  { keyword: 'redazione', weight: 80 },
  { keyword: 'redaction', weight: 80 },
  { keyword: 'redaktion', weight: 80 },
  { keyword: 'editorial', weight: 78 },
  { keyword: 'aviso-legal', weight: 78 },
  { keyword: 'mentions-legales', weight: 78 },
  { keyword: 'note-legali', weight: 78 },
  { keyword: 'legal-notice', weight: 77 },
  { keyword: 'imprint', weight: 76 },
  { keyword: 'impressum', weight: 76 },
  { keyword: 'quienes-somos', weight: 72 },
  { keyword: 'chi-siamo', weight: 72 },
  { keyword: 'qui-sommes-nous', weight: 72 },
  { keyword: 'sobre-nosotros', weight: 70 },
  { keyword: 'a-propos', weight: 70 },
  { keyword: 'ueber-uns', weight: 70 },
  { keyword: 'about', weight: 68 },
  { keyword: 'nosotros', weight: 65 },
  { keyword: 'team', weight: 62 },
  { keyword: 'equipo', weight: 62 },
  { keyword: 'legal', weight: 60 },
  { keyword: 'privacidad', weight: 45 },
  { keyword: 'privacy', weight: 45 },
];

const FALLBACK_CANDIDATE_PATHS = [
  '/contacto',
  '/contact',
  '/contact-us',
  '/contatti',
  '/contactez-nous',
  '/kontakt',
  '/publicidad',
  '/pubblicita',
  '/publicite',
  '/advertise',
  '/write-for-us',
  '/colabora',
  '/aviso-legal',
  '/mentions-legales',
  '/note-legali',
  '/impressum',
  '/quienes-somos',
  '/chi-siamo',
  '/qui-sommes-nous',
  '/about',
  '/about-us',
];

function extractJsonLdSignals($: cheerio.CheerioAPI): {
  emails: string[];
  hints: string[];
} {
  const emails: string[] = [];
  const hints: string[] = [];

  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).text().trim();
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as unknown;
      const stack: unknown[] = Array.isArray(parsed) ? [...parsed] : [parsed];
      while (stack.length > 0) {
        const node = stack.pop();
        if (!node || typeof node !== 'object') continue;
        const obj = node as Record<string, unknown>;
        if (Array.isArray(obj['@graph'])) {
          stack.push(...obj['@graph']);
        }
        if (typeof obj.email === 'string') {
          emails.push(obj.email);
        }
        if (typeof obj['@type'] === 'string' && obj['@type']) {
          hints.push(`type:${obj['@type']}`);
        }
        if (typeof obj.addressCountry === 'string' && obj.addressCountry) {
          hints.push(`addressCountry:${obj.addressCountry}`);
        } else if (
          obj.addressCountry &&
          typeof obj.addressCountry === 'object' &&
          typeof (obj.addressCountry as Record<string, unknown>).name === 'string'
        ) {
          hints.push(
            `addressCountry:${(obj.addressCountry as Record<string, unknown>).name as string}`
          );
        }
        if (typeof obj.addressLocality === 'string' && obj.addressLocality) {
          hints.push(`city:${obj.addressLocality}`);
        }
        for (const val of Object.values(obj)) {
          if (val && typeof val === 'object' && !Array.isArray(val)) {
            stack.push(val);
          } else if (Array.isArray(val)) {
            for (const item of val) {
              if (item && typeof item === 'object') stack.push(item);
            }
          }
        }
      }
    } catch {
      // Ignore malformed JSON-LD
    }
  });

  return { emails, hints: Array.from(new Set(hints)).slice(0, 10) };
}

function collectEmailsFromText(rawText: string, foundEmails: Set<string>): void {
  const decoded = decodeHtmlEmailEntities(rawText);
  const direct = decoded.match(EMAIL_TEXT_REGEX) || [];
  for (const e of direct) foundEmails.add(e);

  let obfMatch: RegExpExecArray | null;
  OBFUSCATED_EMAIL_REGEX.lastIndex = 0;
  while ((obfMatch = OBFUSCATED_EMAIL_REGEX.exec(decoded)) !== null) {
    const local = obfMatch[1].trim();
    const middle = obfMatch[2]
      .replace(/\s*(?:\[dot\]|\(dot\)|\{dot\}|\[punto\]|\(punto\)|\[point\]|\(point\))\s*/gi, '.')
      .replace(/\s+/g, '');
    const tld = obfMatch[3].trim();
    if (local && middle && tld) {
      foundEmails.add(`${local}@${middle}.${tld}`);
    }
  }
}

function extractPageSignals(html: string, pageUrl: string, baseHostname: string) {
  const $ = cheerio.load(html);
  const title = $('title').first().text().trim().slice(0, 180);
  const htmlLang = ($('html').attr('lang') || '').trim();
  const metaDescription = (
    $('meta[name="description"]').attr('content') ||
    $('meta[property="og:description"]').attr('content') ||
    ''
  )
    .trim()
    .slice(0, 360);
  const metaKeywords = ($('meta[name="keywords"]').attr('content') || '').trim().slice(0, 240);

  const countrySignals = new Set<string>();
  const ogLocale = ($('meta[property="og:locale"]').attr('content') || '').trim();
  if (ogLocale) countrySignals.add(`ogLocale:${ogLocale}`);
  const geoCountry = (
    $('meta[name="geo.country"]').attr('content') ||
    $('meta[name="country"]').attr('content') ||
    ''
  ).trim();
  if (geoCountry) countrySignals.add(`geoCountry:${geoCountry}`);
  const geoPlace = ($('meta[name="geo.placename"]').attr('content') || '').trim();
  if (geoPlace) countrySignals.add(`geoPlacename:${geoPlace}`);

  $('link[rel="alternate"][hreflang]').each((_, el) => {
    const hl = ($(el).attr('hreflang') || '').trim();
    if (hl && (hl.includes('-') || hl.includes('_'))) {
      countrySignals.add(`hreflang:${hl}`);
    }
  });

  $('a[href^="tel:"]').each((_, el) => {
    const tel = ($(el).attr('href') || '').replace(/^tel:/i, '').trim();
    if (tel.startsWith('+') || tel.startsWith('00')) {
      const normalizedTel = tel.startsWith('00') ? `+${tel.slice(2)}` : tel;
      countrySignals.add(`tel:${normalizedTel.slice(0, 16)}`);
    }
  });

  // Navigation items give strong editorial category clues
  const navSet = new Set<string>();
  $('nav a, header nav a, [role="navigation"] a').each((_, el) => {
    const label = $(el).text().replace(/\s+/g, ' ').trim();
    if (label && label.length >= 3 && label.length <= 36) {
      navSet.add(label);
    }
  });
  const navCategories = Array.from(navSet).slice(0, 20);

  const foundEmails = new Set<string>();

  // 1. JSON-LD & application/json blocks before stripping <script>
  const jsonLd = extractJsonLdSignals($);
  for (const e of jsonLd.emails) foundEmails.add(e);

  $('script[type="application/json"], script#__NEXT_DATA__').each((_, el) => {
    const rawJson = $(el).text();
    if (rawJson && rawJson.includes('@') && rawJson.length < 200000) {
      collectEmailsFromText(rawJson, foundEmails);
    }
  });

  // 2. Standard mailto links (with URL/entity decoding)
  $('a[href^="mailto:"], a[href*="mailto:"]').each((_, el) => {
    const href = $(el).attr('href') || '';
    const idx = href.toLowerCase().indexOf('mailto:');
    if (idx === -1) return;
    let cleaned = href.slice(idx + 7).split('?')[0].trim();
    try {
      cleaned = decodeURIComponent(cleaned);
    } catch {
      // Keep raw if malformed encoding
    }
    cleaned = decodeHtmlEmailEntities(cleaned).trim();
    if (cleaned) foundEmails.add(cleaned);
  });

  // 3. Common data-email attributes and email meta tags
  $('[data-email], [data-mail], [data-contact-email]').each((_, el) => {
    const val =
      $(el).attr('data-email') ||
      $(el).attr('data-mail') ||
      $(el).attr('data-contact-email') ||
      '';
    if (val) collectEmailsFromText(val, foundEmails);
  });
  $('meta[name*="email"], meta[property*="email"]').each((_, el) => {
    const val = $(el).attr('content') || '';
    if (val) collectEmailsFromText(val, foundEmails);
  });

  // 4. Cloudflare email protection (data-cfemail)
  $('[data-cfemail]').each((_, el) => {
    const encoded = $(el).attr('data-cfemail');
    if (encoded) {
      const decoded = decodeCfEmail(encoded);
      if (decoded) foundEmails.add(decoded);
    }
  });
  $('a[href*="/cdn-cgi/l/email-protection#"]').each((_, el) => {
    const href = $(el).attr('href') || '';
    const hash = href.split('#')[1];
    if (hash) {
      const decoded = decodeCfEmail(hash);
      if (decoded) foundEmails.add(decoded);
    }
  });

  // Check for contact forms
  const hasContactForm =
    $('form').filter((_, el) => {
      const htmlStr = ($(el).html() || '').toLowerCase();
      return (
        htmlStr.includes('email') ||
        htmlStr.includes('mensaje') ||
        htmlStr.includes('message') ||
        htmlStr.includes('messaggio') ||
        htmlStr.includes('wpcf7')
      );
    }).length > 0;

  // Discover and rank internal links relevant to Advertise / Write for Us / Contact / Legal / About
  const discoveredScores = new Map<string, number>();
  $('a[href]').each((_, el) => {
    const href = $(el).attr('href');
    if (!href) return;
    try {
      const resolved = new URL(href, pageUrl);
      if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return;
      const hostA = resolved.hostname.toLowerCase().replace(/^www\./, '');
      const hostB = baseHostname.toLowerCase().replace(/^www\./, '');
      if (hostA !== hostB) return;

      const pathLower = resolved.pathname.toLowerCase();
      const linkText = $(el).text().toLowerCase();
      let bestWeight = 0;
      for (const rule of PRIORITY_LINK_RULES) {
        if (
          pathLower.includes(rule.keyword) ||
          linkText.includes(rule.keyword.replace(/-/g, ' '))
        ) {
          if (rule.weight > bestWeight) bestWeight = rule.weight;
        }
      }
      if (bestWeight > 0) {
        resolved.hash = '';
        resolved.search = '';
        const key = resolved.toString();
        const prev = discoveredScores.get(key) || 0;
        if (bestWeight > prev) discoveredScores.set(key, bestWeight);
      }
    } catch {
      // Ignore invalid links
    }
  });

  const discoveredUrls = Array.from(discoveredScores.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([u]) => u);

  // Extract headings before cleanup
  const headings = $('h1, h2')
    .map((_, el) => $(el).text().replace(/\s+/g, ' ').trim())
    .get()
    .filter(Boolean)
    .slice(0, 10)
    .join(' | ');

  // Clean non-content tags and extract BOTH inline text (handles <span>info</span>@<span>site.com</span>)
  // and space-separated block text (prevents adjacent divs from gluing onto emails)
  $('script, style, noscript, svg').remove();
  const inlineBodyText = $('body').text().replace(/\s+/g, ' ').trim();
  const footerHtml = $('footer').html() || '';
  const bodyHtml = $('body').html() || '';
  const footerText = decodeHtmlEmailEntities(footerHtml.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 2200);
  const bodyText = decodeHtmlEmailEntities(bodyHtml.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();

  collectEmailsFromText(inlineBodyText, foundEmails);
  collectEmailsFromText(bodyText, foundEmails);

  // Also detect international phone numbers in footer/body text (only clear country codes)
  const phoneMatches = (footerText || bodyText).match(/(?:\+|00)(?:34|39|33|44|49|351|31|32|41|43|52|54|57|55|92|91|971)[\s.-]?\d[\d\s.-]{6,12}/g) || [];
  for (const pm of phoneMatches.slice(0, 3)) {
    const cleanTel = pm.replace(/^00/, '+').replace(/[\s.-]+/g, '');
    countrySignals.add(`tel:${cleanTel.slice(0, 16)}`);
  }

  const bottomText = bodyText.length > 3200 ? bodyText.slice(-1400) : '';
  const excerptParts = [
    headings ? `[HEADINGS]: ${headings}` : '',
    bodyText.slice(0, 3200),
    bottomText ? `[BOTTOM]: ${bottomText}` : '',
    footerText ? `[FOOTER]: ${footerText}` : '',
  ].filter(Boolean);

  return {
    title,
    htmlLang,
    metaDescription,
    metaKeywords,
    navCategories,
    structuredHints: jsonLd.hints,
    countrySignals: Array.from(countrySignals),
    foundEmails: Array.from(foundEmails),
    hasContactForm,
    discoveredUrls,
    excerpt: excerptParts.join('\n'),
  };
}

export interface ResearchedSitePayload {
  websiteUrl: string;
  domainName: string;
  country: string;
  category: string;
  contactEmail: string;
  secondaryEmails: string;
  researchStatus: ResearchStatus;
  fitScore: FitScore;
  language: SiteLanguage;
  remarks: string;
  researchedAtPKT: string;
  pagesChecked: string[];
}

export async function researchPublisherSite(rawUrl: string): Promise<ResearchedSitePayload> {
  const normalized = normalizeWebsiteUrl(rawUrl);
  const nowPKT = formatPKTDateTime(new Date());

  if (!normalized.valid) {
    return {
      websiteUrl: rawUrl,
      domainName: rawUrl,
      country: 'Unknown',
      category: 'Unknown',
      contactEmail: 'Not Found',
      secondaryEmails: '',
      researchStatus: 'Failed',
      fitScore: 'Unscored',
      language: 'other',
      remarks: `Invalid URL (${normalized.reason || 'Malformed'})`,
      researchedAtPKT: nowPKT,
      pagesChecked: [],
    };
  }

  let homeRes = await safeFetchPage(normalized.websiteUrl);

  // Try www. / non-www. and http fallback if initial homepage fetch failed
  if (!homeRes.ok) {
    const parsedInitial = new URL(normalized.websiteUrl);
    const altHost = parsedInitial.hostname.startsWith('www.')
      ? parsedInitial.hostname.replace(/^www\./, '')
      : `www.${parsedInitial.hostname}`;
    const altHttps = `https://${altHost}${parsedInitial.pathname === '/' ? '' : parsedInitial.pathname}`;
    const wwwRes = await safeFetchPage(altHttps);
    if (wwwRes.ok) {
      homeRes = wwwRes;
    } else if (normalized.websiteUrl.startsWith('https://')) {
      const httpUrl = normalized.websiteUrl.replace(/^https:\/\//, 'http://');
      const httpRes = await safeFetchPage(httpUrl);
      if (httpRes.ok) {
        homeRes = httpRes;
      }
    }
  }

  if (!homeRes.ok) {
    return {
      websiteUrl: normalized.websiteUrl,
      domainName: normalized.domainName,
      country: 'Unknown',
      category: 'Unknown',
      contactEmail: 'Not Found',
      secondaryEmails: '',
      researchStatus: 'Failed',
      fitScore: 'Unscored',
      language: 'other',
      remarks: `Site unreachable: ${homeRes.error || `HTTP ${homeRes.status}`}`,
      researchedAtPKT: nowPKT,
      pagesChecked: [normalized.websiteUrl],
    };
  }

  const finalOrigin = new URL(homeRes.finalUrl).origin;
  const homeSignals = extractPageSignals(
    homeRes.html,
    homeRes.finalUrl,
    normalized.domainName
  );

  const fetchedPages: Array<{
    url: string;
    path: string;
    title: string;
    excerpt: string;
  }> = [
    {
      url: homeRes.finalUrl,
      path: new URL(homeRes.finalUrl).pathname || '/',
      title: homeSignals.title,
      excerpt: homeSignals.excerpt,
    },
  ];

  const allEmailsWithSource: Array<{ email: string; sourcePath: string }> =
    homeSignals.foundEmails.map((email) => ({
      email,
      sourcePath: new URL(homeRes.finalUrl).pathname || '/',
    }));

  const allStructuredHints = new Set<string>(homeSignals.structuredHints);
  const allCountrySignals = new Set<string>(homeSignals.countrySignals);
  let hasContactForm = homeSignals.hasContactForm;

  // Build up to 10 priority internal pages to inspect
  const candidateSet = new Set<string>(homeSignals.discoveredUrls);
  for (const fallbackPath of FALLBACK_CANDIDATE_PATHS) {
    if (candidateSet.size >= 16) break;
    candidateSet.add(`${finalOrigin}${fallbackPath}`);
  }

  const candidateUrls = Array.from(candidateSet)
    .filter((u) => u !== homeRes.finalUrl)
    .slice(0, 10);

  const subResults = await Promise.all(
    candidateUrls.map((url) => safeFetchPage(url, 8000))
  );

  for (const sub of subResults) {
    if (!sub.ok || !sub.html) continue;
    const subPath = new URL(sub.finalUrl).pathname || '/';
    const signals = extractPageSignals(sub.html, sub.finalUrl, normalized.domainName);
    if (signals.hasContactForm) hasContactForm = true;
    for (const hint of signals.structuredHints) allStructuredHints.add(hint);
    for (const cs of signals.countrySignals) allCountrySignals.add(cs);
    for (const email of signals.foundEmails) {
      allEmailsWithSource.push({ email, sourcePath: subPath });
    }
    fetchedPages.push({
      url: sub.finalUrl,
      path: subPath,
      title: signals.title,
      excerpt: signals.excerpt,
    });
  }

  const rankedEmails = rankAndFilterEmails(
    allEmailsWithSource.map((e) => e.email),
    normalized.domainName
  );
  const primarySource =
    allEmailsWithSource.find(
      (e) => e.email.toLowerCase() === rankedEmails.primaryEmail.toLowerCase()
    )?.sourcePath || '';

  const analysisInput = {
    domainName: normalized.domainName,
    websiteUrl: homeRes.finalUrl,
    htmlLang: homeSignals.htmlLang,
    metaDescription: homeSignals.metaDescription,
    metaKeywords: homeSignals.metaKeywords,
    navCategories: homeSignals.navCategories,
    structuredHints: Array.from(allStructuredHints),
    countrySignals: Array.from(allCountrySignals),
    fetchedPages,
    emailsFound: allEmailsWithSource.slice(0, 20),
    hasContactForm,
  };

  let country = 'Unknown';
  let category = 'Unknown';
  let fitScore: FitScore = 'Medium-Fit';
  let language: SiteLanguage = homeSignals.htmlLang.toLowerCase().startsWith('es')
    ? 'es'
    : homeSignals.htmlLang.toLowerCase().startsWith('en')
      ? 'en'
      : 'other';
  let aiRemarks = '';

  try {
    const analysis = await analyzeSiteContentWithGemini(analysisInput);
    country = normalizeCountryName(analysis.country);
    category = analysis.category;
    fitScore = analysis.fitScore;
    language = analysis.language;
    aiRemarks = analysis.remarks;
  } catch {
    const fallback = deterministicFallbackAnalysis(analysisInput);
    country = normalizeCountryName(fallback.country);
    category = fallback.category;
    fitScore = fallback.fitScore;
    language = fallback.language;
    aiRemarks = fallback.remarks;
  }

  const remarksParts: string[] = [];
  if (rankedEmails.primaryEmail !== 'Not Found' && primarySource) {
    remarksParts.push(`Email found on ${primarySource}`);
  } else if (rankedEmails.primaryEmail === 'Not Found') {
    remarksParts.push(
      hasContactForm
        ? 'No public email found; contact form only'
        : 'No public email found on checked pages'
    );
  }
  if (aiRemarks) {
    remarksParts.push(aiRemarks);
  }

  const researchStatus: ResearchStatus =
    rankedEmails.primaryEmail === 'Not Found' ? 'Needs Manual Research' : 'Researched';

  return {
    websiteUrl: homeRes.finalUrl,
    domainName: normalized.domainName,
    country,
    category,
    contactEmail: rankedEmails.primaryEmail,
    secondaryEmails: rankedEmails.secondaryEmails.join(', '),
    researchStatus,
    fitScore,
    language,
    remarks: remarksParts.join(' · '),
    researchedAtPKT: nowPKT,
    pagesChecked: fetchedPages.map((p) => p.path),
  };
}
