import dns from 'node:dns/promises';
import net from 'node:net';
import * as cheerio from 'cheerio';
import {
  researchSiteWithGeminiGrounding,
  type CategoryDetectionSource,
  type GroundingSourceItem,
} from './gemini.ts';
import { normalizeCountryName } from '../src/shared/countryUtils.ts';
import {
  formatCategoriesString,
  mergeCategories,
  parseCategories,
} from '../src/shared/researchCategories.ts';
import { normalizeWebsiteUrl, rankAndFilterEmails } from '../src/shared/urlUtils.ts';
import { formatPKTDateTime } from '../src/shared/timezone.ts';
import type { FitScore, GeminiModelId, ResearchStatus } from '../src/shared/types.ts';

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
  timeoutMs: number = 6000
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

const PRIORITY_LINK_RULES: Array<{ keyword: string; weight: number }> = [
  { keyword: 'contact-us', weight: 100 },
  { keyword: 'contacto', weight: 100 },
  { keyword: 'contatti', weight: 100 },
  { keyword: 'contactez', weight: 100 },
  { keyword: 'kontakt', weight: 100 },
  { keyword: 'contato', weight: 100 },
  { keyword: 'contact', weight: 99 },
  { keyword: 'about-us', weight: 98 },
  { keyword: 'about', weight: 97 },
  { keyword: 'quienes-somos', weight: 96 },
  { keyword: 'sobre-nosotros', weight: 95 },
  { keyword: 'chi-siamo', weight: 95 },
  { keyword: 'qui-sommes-nous', weight: 95 },
  { keyword: 'a-propos', weight: 94 },
  { keyword: 'ueber-uns', weight: 94 },
  { keyword: 'nosotros', weight: 92 },
  { keyword: 'advertise', weight: 92 },
  { keyword: 'advertising', weight: 92 },
  { keyword: 'publicidad', weight: 92 },
  { keyword: 'write-for-us', weight: 91 },
  { keyword: 'guest-post', weight: 91 },
  { keyword: 'colaboraciones', weight: 90 },
  { keyword: 'media-kit', weight: 89 },
  { keyword: 'editorial', weight: 86 },
  { keyword: 'redaccion', weight: 85 },
  { keyword: 'redazione', weight: 85 },
  { keyword: 'press', weight: 84 },
  { keyword: 'aviso-legal', weight: 82 },
  { keyword: 'mentions-legales', weight: 82 },
  { keyword: 'note-legali', weight: 82 },
  { keyword: 'legal-notice', weight: 80 },
  { keyword: 'impressum', weight: 80 },
  { keyword: 'imprint', weight: 80 },
  { keyword: 'team', weight: 74 },
  { keyword: 'company', weight: 74 },
];

const FALLBACK_CANDIDATE_PATHS = [
  '/contact',
  '/contact-us',
  '/contacto',
  '/contatti',
  '/about',
  '/about-us',
  '/advertise',
  '/write-for-us',
  '/publicidad',
  '/quienes-somos',
  '/sobre-nosotros',
  '/chi-siamo',
  '/qui-sommes-nous',
  '/aviso-legal',
  '/impressum',
];

function decodeCloudflareEmail(hex: string): string {
  const clean = (hex || '').trim().replace(/[^a-f0-9]/gi, '');
  if (clean.length < 4 || clean.length % 2 !== 0) return '';
  const key = Number.parseInt(clean.slice(0, 2), 16);
  if (!Number.isFinite(key)) return '';
  let decoded = '';
  for (let i = 2; i < clean.length; i += 2) {
    const byteVal = Number.parseInt(clean.slice(i, i + 2), 16);
    if (!Number.isFinite(byteVal)) return '';
    decoded += String.fromCharCode(byteVal ^ key);
  }
  return decoded;
}

function extractJsonLdSignals($: cheerio.CheerioAPI): {
  hints: string[];
  emails: string[];
} {
  const hints: string[] = [];
  const emails: string[] = [];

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
        if (typeof obj['@type'] === 'string' && obj['@type']) {
          hints.push(`type:${obj['@type']}`);
        }
        if (typeof obj.email === 'string' && obj.email.includes('@')) {
          emails.push(obj.email.trim());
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

  return {
    hints: Array.from(new Set(hints)).slice(0, 10),
    emails: Array.from(new Set(emails)),
  };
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

  // Navigation, menu & section category links give strong multi-niche clues
  const navSet = new Set<string>();
  $(
    'nav a, header a, [role="navigation"] a, .menu a, .categories a, a[href*="/category/"], a[href*="/categories/"], a[href*="/topic/"], a[href*="/section/"]'
  ).each((_, el) => {
    const label = $(el).text().replace(/\s+/g, ' ').trim();
    if (label && label.length >= 2 && label.length <= 36) {
      navSet.add(label);
    }
    const href = ($(el).attr('href') || '').trim();
    if (href) {
      try {
        const resolved = new URL(href, pageUrl);
        const segs = resolved.pathname
          .split('/')
          .filter(Boolean)
          .filter((seg) => seg.length >= 3 && seg.length <= 28 && !/^\d+$/.test(seg));
        if (segs.length > 0 && segs.length <= 2) {
          const slugLabel = segs[segs.length - 1].replace(/[-_]+/g, ' ');
          if (
            ![
              'about',
              'about us',
              'contact',
              'contact us',
              'privacy',
              'privacy policy',
              'terms',
              'login',
              'sign in',
              'subscribe',
              'search',
              'category',
              'categories',
              'tag',
              'tags',
              'author',
            ].includes(slugLabel.toLowerCase())
          ) {
            navSet.add(slugLabel);
          }
        }
      } catch {
        // Ignore invalid nav URLs
      }
    }
  });
  const navCategories = Array.from(navSet).slice(0, 45);

  const jsonLd = extractJsonLdSignals($);
  const structuredHints = jsonLd.hints;
  const candidateEmails = new Set<string>(jsonLd.emails);

  // Extract mailto links and Cloudflare-obfuscated emails before stripping scripts
  $('a[href^="mailto:"]').each((_, el) => {
    const raw = ($(el).attr('href') || '').replace(/^mailto:/i, '').split('?')[0].trim();
    if (raw.includes('@') || raw.includes('%40')) {
      candidateEmails.add(raw);
    }
  });

  $('[data-cfemail]').each((_, el) => {
    const decoded = decodeCloudflareEmail($(el).attr('data-cfemail') || '');
    if (decoded.includes('@')) candidateEmails.add(decoded);
  });

  $('a[href*="/cdn-cgi/l/email-protection"]').each((_, el) => {
    const href = $(el).attr('href') || '';
    const hashMatch = href.match(/#([a-f0-9]+)/i);
    if (hashMatch?.[1]) {
      const decoded = decodeCloudflareEmail(hashMatch[1]);
      if (decoded.includes('@')) candidateEmails.add(decoded);
    }
  });

  // Discover internal About / Contact / Legal / Editorial pages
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

  const headings = $('h1, h2, h3, [class*="category"], [class*="section-title"]')
    .map((_, el) => $(el).text().replace(/\s+/g, ' ').trim())
    .get()
    .filter((t) => t.length >= 2 && t.length <= 120)
    .slice(0, 24)
    .join(' | ');

  $('script, style, noscript, svg').remove();
  const footerText = $('footer')
    .text()
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1800);
  const bodyText = $('body')
    .text()
    .replace(/\s+/g, ' ')
    .trim();

  const textEmailMatches =
    `${bodyText} ${footerText}`.match(
      /[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+/g
    ) || [];
  for (const em of textEmailMatches.slice(0, 25)) {
    candidateEmails.add(em);
  }

  const phoneMatches =
    (footerText || bodyText).match(
      /(?:\+|00)(?:34|39|33|44|49|351|31|32|41|43|52|54|57|55|92|91|971)[\s.-]?\d[\d\s.-]{6,12}/g
    ) || [];
  for (const pm of phoneMatches.slice(0, 3)) {
    const cleanTel = pm.replace(/^00/, '+').replace(/[\s.-]+/g, '');
    countrySignals.add(`tel:${cleanTel.slice(0, 16)}`);
  }

  const bottomText = bodyText.length > 2600 ? bodyText.slice(-1200) : '';
  const excerptParts = [
    headings ? `[HEADINGS / ARTICLES]: ${headings}` : '',
    bodyText.slice(0, 2600),
    bottomText ? `[BOTTOM]: ${bottomText}` : '',
    footerText ? `[FOOTER]: ${footerText}` : '',
  ].filter(Boolean);

  return {
    title,
    htmlLang,
    metaDescription,
    metaKeywords,
    navCategories,
    structuredHints,
    countrySignals: Array.from(countrySignals),
    rawEmails: Array.from(candidateEmails),
    discoveredUrls,
    excerpt: excerptParts.join('\n'),
  };
}

export interface ResearchedSitePayload {
  websiteUrl: string;
  domainName: string;
  siteName: string;
  country: string;
  category: string;
  categories: string[];
  contactEmail: string;
  secondaryEmails: string;
  fitScore: FitScore;
  qualityAnalysis: string;
  researchStatus: ResearchStatus;
  remarks: string;
  researchedAtPKT: string;
  aiOverview: string;
  categorySource: CategoryDetectionSource;
  searchQueries: string[];
  groundingSources: GroundingSourceItem[];
}

export interface AiOverviewCategoriesPayload {
  websiteUrl: string;
  domainName: string;
  siteName: string;
  country: string;
  category: string;
  categories: string[];
  newCategories: string[];
  contactEmail: string;
  secondaryEmails: string;
  fitScore: FitScore;
  qualityAnalysis: string;
  aiOverview: string;
  categorySource: CategoryDetectionSource;
  searchQueries: string[];
  groundingSources: GroundingSourceItem[];
  remarks: string;
  researchedAtPKT: string;
}

async function collectSiteInspectionSignals(
  websiteUrl: string,
  domainName: string,
  maxSubpages: number = 4
) {
  let homeRes = await safeFetchPage(websiteUrl, 6000);

  if (!homeRes.ok) {
    const parsedInitial = new URL(websiteUrl);
    const altHost = parsedInitial.hostname.startsWith('www.')
      ? parsedInitial.hostname.replace(/^www\./, '')
      : `www.${parsedInitial.hostname}`;
    const altHttps = `https://${altHost}`;
    const wwwRes = await safeFetchPage(altHttps, 4500);
    if (wwwRes.ok) {
      homeRes = wwwRes;
    } else if (websiteUrl.startsWith('https://')) {
      const httpUrl = websiteUrl.replace(/^https:\/\//, 'http://');
      const httpRes = await safeFetchPage(httpUrl, 4500);
      if (httpRes.ok) {
        homeRes = httpRes;
      }
    }
  }

  const fetchedPages: Array<{
    url: string;
    path: string;
    title: string;
    excerpt: string;
  }> = [];

  let htmlLang = '';
  let metaDescription = '';
  let metaKeywords = '';
  let navCategories: string[] = [];
  const allStructuredHints = new Set<string>();
  const allCountrySignals = new Set<string>();
  const allRawEmails = new Set<string>();

  if (homeRes.ok && homeRes.html) {
    const finalOrigin = new URL(homeRes.finalUrl).origin;
    const homeSignals = extractPageSignals(homeRes.html, homeRes.finalUrl, domainName);
    htmlLang = homeSignals.htmlLang;
    metaDescription = homeSignals.metaDescription;
    metaKeywords = homeSignals.metaKeywords;
    navCategories = homeSignals.navCategories;
    for (const h of homeSignals.structuredHints) allStructuredHints.add(h);
    for (const c of homeSignals.countrySignals) allCountrySignals.add(c);
    for (const em of homeSignals.rawEmails) allRawEmails.add(em);

    fetchedPages.push({
      url: homeRes.finalUrl,
      path: new URL(homeRes.finalUrl).pathname || '/',
      title: homeSignals.title,
      excerpt: homeSignals.excerpt,
    });

    if (maxSubpages > 0) {
      const candidateSet = new Set<string>(homeSignals.discoveredUrls);
      for (const fallbackPath of FALLBACK_CANDIDATE_PATHS) {
        if (candidateSet.size >= 14) break;
        candidateSet.add(`${finalOrigin}${fallbackPath}`);
      }

      const candidateUrls = Array.from(candidateSet)
        .filter((u) => u !== homeRes.finalUrl)
        .slice(0, maxSubpages);

      const subResults = await Promise.all(
        candidateUrls.map((url) => safeFetchPage(url, 4000))
      );

      for (const sub of subResults) {
        if (!sub.ok || !sub.html) continue;
        const subPath = new URL(sub.finalUrl).pathname || '/';
        const signals = extractPageSignals(sub.html, sub.finalUrl, domainName);
        for (const hint of signals.structuredHints) allStructuredHints.add(hint);
        for (const cs of signals.countrySignals) allCountrySignals.add(cs);
        for (const em of signals.rawEmails) allRawEmails.add(em);
        fetchedPages.push({
          url: sub.finalUrl,
          path: subPath,
          title: signals.title,
          excerpt: signals.excerpt,
        });
      }
    }
  }

  const rankedDiscovered = rankAndFilterEmails(Array.from(allRawEmails), domainName);
  const discoveredEmails =
    rankedDiscovered.primaryEmail !== 'Not Found'
      ? [rankedDiscovered.primaryEmail, ...rankedDiscovered.secondaryEmails].slice(0, 8)
      : [];

  return {
    htmlLang,
    metaDescription,
    metaKeywords,
    navCategories,
    structuredHints: Array.from(allStructuredHints),
    countrySignals: Array.from(allCountrySignals),
    discoveredEmails,
    fetchError: homeRes.ok ? undefined : homeRes.error || `HTTP ${homeRes.status}`,
    fetchedPages,
  };
}

export async function researchPublisherSite(
  rawUrl: string,
  model?: GeminiModelId
): Promise<ResearchedSitePayload> {
  const normalized = normalizeWebsiteUrl(rawUrl);
  const nowPKT = formatPKTDateTime(new Date());

  if (!normalized.valid) {
    return {
      websiteUrl: rawUrl,
      domainName: rawUrl,
      siteName: rawUrl,
      country: 'Unknown',
      category: 'Unknown',
      categories: [],
      contactEmail: 'Not Found',
      secondaryEmails: '',
      fitScore: 'Unscored',
      qualityAnalysis: '',
      researchStatus: 'Failed',
      remarks: `Invalid URL (${normalized.reason || 'Malformed'})`,
      researchedAtPKT: nowPKT,
      aiOverview: '',
      categorySource: 'page-inspection',
      searchQueries: [],
      groundingSources: [],
    };
  }

  const signals = await collectSiteInspectionSignals(
    normalized.websiteUrl,
    normalized.domainName,
    4
  );

  // Always run Gemini with Google Search Grounding (Google AI Overview) + URL Context / Page Inspection fallback
  const geminiResult = await researchSiteWithGeminiGrounding({
    domainName: normalized.domainName,
    websiteUrl: normalized.websiteUrl,
    model,
    ...signals,
  });

  const cleanDomain = normalized.domainName;
  const cleanCountry = normalizeCountryName(geminiResult.country);
  const cleanCategories = parseCategories(
    geminiResult.categories.length > 0
      ? geminiResult.categories
      : geminiResult.category,
    { canonicalOnly: true }
  );
  const cleanCategory = formatCategoriesString(cleanCategories);

  return {
    websiteUrl: normalized.websiteUrl,
    domainName: cleanDomain,
    siteName: geminiResult.siteName || cleanDomain,
    country: cleanCountry,
    category: cleanCategory,
    categories: cleanCategories,
    contactEmail: geminiResult.contactEmail,
    secondaryEmails: geminiResult.secondaryEmails.join(', '),
    fitScore: geminiResult.fitScore,
    qualityAnalysis: geminiResult.qualityAnalysis,
    researchStatus: 'Completed',
    remarks: geminiResult.remarks,
    researchedAtPKT: nowPKT,
    aiOverview: geminiResult.aiOverview,
    categorySource: geminiResult.categorySource,
    searchQueries: geminiResult.searchQueries,
    groundingSources: geminiResult.groundingSources,
  };
}

export async function detectSiteCategoriesWithAiOverview(
  rawUrl: string,
  existingCategories: string[] = [],
  model?: GeminiModelId
): Promise<AiOverviewCategoriesPayload> {
  const normalized = normalizeWebsiteUrl(rawUrl);
  const nowPKT = formatPKTDateTime(new Date());

  if (!normalized.valid) {
    throw new Error(`Invalid URL (${normalized.reason || 'Malformed'})`);
  }

  const signals = await collectSiteInspectionSignals(
    normalized.websiteUrl,
    normalized.domainName,
    3
  );

  const cleanExisting = parseCategories(existingCategories, { canonicalOnly: false });

  const geminiResult = await researchSiteWithGeminiGrounding({
    domainName: normalized.domainName,
    websiteUrl: normalized.websiteUrl,
    existingCategories: cleanExisting,
    model,
    ...signals,
  });

  const detectedCategories = parseCategories(
    geminiResult.categories.length > 0
      ? geminiResult.categories
      : geminiResult.category,
    { canonicalOnly: true }
  );

  const mergedCategories =
    detectedCategories.length > 0
      ? mergeCategories(cleanExisting, detectedCategories, { canonicalOnly: false })
      : cleanExisting;

  const existingLower = new Set(cleanExisting.map((c) => c.toLowerCase()));
  const newCategories = mergedCategories.filter(
    (c) => !existingLower.has(c.toLowerCase())
  );

  return {
    websiteUrl: normalized.websiteUrl,
    domainName: normalized.domainName,
    siteName: geminiResult.siteName || normalized.domainName,
    country: normalizeCountryName(geminiResult.country),
    category: formatCategoriesString(mergedCategories),
    categories: mergedCategories,
    newCategories,
    contactEmail: geminiResult.contactEmail,
    secondaryEmails: geminiResult.secondaryEmails.join(', '),
    fitScore: geminiResult.fitScore,
    qualityAnalysis: geminiResult.qualityAnalysis,
    aiOverview: geminiResult.aiOverview,
    categorySource: geminiResult.categorySource,
    searchQueries: geminiResult.searchQueries,
    groundingSources: geminiResult.groundingSources,
    remarks: geminiResult.remarks,
    researchedAtPKT: nowPKT,
  };
}
