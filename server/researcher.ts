import dns from 'node:dns/promises';
import net from 'node:net';
import * as cheerio from 'cheerio';
import { analyzeSiteContentWithGemini } from './gemini.ts';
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
  timeoutMs: number = 9000
): Promise<{ ok: boolean; status: number; finalUrl: string; html: string; error?: string }> {
  let currentUrl = targetUrl;
  for (let hop = 0; hop < 4; hop++) {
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
            'Mozilla/5.0 (compatible; OutreachDeskResearchBot/1.0; +https://outreachdesk.local)',
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'es-ES,es;q=0.9,en;q=0.8',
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

const TARGET_LINK_KEYWORDS = [
  'about',
  'quienes-somos',
  'sobre-nosotros',
  'nosotros',
  'contact',
  'contacto',
  'contactar',
  'advertise',
  'publicidad',
  'anunciate',
  'media-kit',
  'sponsored',
  'write-for-us',
  'guest-post',
  'colabora',
  'escribe',
  'editorial',
  'redaccion',
  'aviso-legal',
  'legal',
  'privacidad',
  'privacy',
  'imprint',
  'impressum',
];

const FALLBACK_CANDIDATE_PATHS = [
  '/contacto',
  '/contact',
  '/publicidad',
  '/aviso-legal',
  '/quienes-somos',
  '/about',
  '/write-for-us',
  '/colabora',
];

function extractPageSignals(html: string, pageUrl: string, baseHostname: string) {
  const $ = cheerio.load(html);
  const title = $('title').first().text().trim().slice(0, 180);
  const htmlLang = ($('html').attr('lang') || '').trim();

  const foundEmails = new Set<string>();
  $('a[href^="mailto:"]').each((_, el) => {
    const href = $(el).attr('href') || '';
    const cleaned = href.replace(/^mailto:/i, '').split('?')[0].trim();
    if (cleaned) foundEmails.add(cleaned);
  });

  // Check for contact forms
  const hasContactForm =
    $('form').filter((_, el) => {
      const htmlStr = ($(el).html() || '').toLowerCase();
      return (
        htmlStr.includes('email') ||
        htmlStr.includes('mensaje') ||
        htmlStr.includes('message') ||
        htmlStr.includes('wpcf7')
      );
    }).length > 0;

  // Discover internal links relevant to About / Contact / Advertise / Legal
  const discoveredUrls = new Set<string>();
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
      if (
        TARGET_LINK_KEYWORDS.some(
          (kw) => pathLower.includes(kw) || linkText.includes(kw.replace(/-/g, ' '))
        )
      ) {
        resolved.hash = '';
        discoveredUrls.add(resolved.toString());
      }
    } catch {
      // Ignore invalid links
    }
  });

  // Clean non-content tags before extracting readable text
  $('script, style, noscript, svg').remove();
  const footerText = $('footer').text().replace(/\s+/g, ' ').trim().slice(0, 1200);
  const bodyText = $('body').text().replace(/\s+/g, ' ').trim();

  const textEmails = bodyText.match(EMAIL_TEXT_REGEX) || [];
  for (const e of textEmails) foundEmails.add(e);

  const excerpt = `${bodyText.slice(0, 2600)}${footerText ? `\n[FOOTER]: ${footerText}` : ''}`;

  return {
    title,
    htmlLang,
    foundEmails: Array.from(foundEmails),
    hasContactForm,
    discoveredUrls: Array.from(discoveredUrls),
    excerpt,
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
      researchStatus: 'Website Inaccessible',
      fitScore: 'Unscored',
      language: 'other',
      remarks: `Invalid URL (${normalized.reason || 'Malformed'})`,
      researchedAtPKT: nowPKT,
      pagesChecked: [],
    };
  }

  let homeRes = await safeFetchPage(normalized.websiteUrl);
  // If https failed without HTTP status, try http fallback once
  if (!homeRes.ok && homeRes.status === 0 && normalized.websiteUrl.startsWith('https://')) {
    const httpUrl = normalized.websiteUrl.replace(/^https:\/\//, 'http://');
    const fallbackRes = await safeFetchPage(httpUrl);
    if (fallbackRes.ok) {
      homeRes = fallbackRes;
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
      researchStatus: 'Website Inaccessible',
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

  let hasContactForm = homeSignals.hasContactForm;

  // Build up to 6 priority internal pages to inspect
  const candidateSet = new Set<string>(homeSignals.discoveredUrls);
  for (const fallbackPath of FALLBACK_CANDIDATE_PATHS) {
    if (candidateSet.size >= 10) break;
    candidateSet.add(`${finalOrigin}${fallbackPath}`);
  }

  const candidateUrls = Array.from(candidateSet)
    .filter((u) => u !== homeRes.finalUrl)
    .slice(0, 6);

  const subResults = await Promise.all(
    candidateUrls.map((url) => safeFetchPage(url, 7000))
  );

  for (const sub of subResults) {
    if (!sub.ok || !sub.html) continue;
    const subPath = new URL(sub.finalUrl).pathname || '/';
    const signals = extractPageSignals(sub.html, sub.finalUrl, normalized.domainName);
    if (signals.hasContactForm) hasContactForm = true;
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

  const rankedEmails = rankAndFilterEmails(allEmailsWithSource.map((e) => e.email));
  const primarySource =
    allEmailsWithSource.find(
      (e) => e.email.toLowerCase() === rankedEmails.primaryEmail.toLowerCase()
    )?.sourcePath || '';

  // Run grounded Gemini analysis on the actual scraped excerpts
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
    const analysis = await analyzeSiteContentWithGemini({
      domainName: normalized.domainName,
      websiteUrl: homeRes.finalUrl,
      htmlLang: homeSignals.htmlLang,
      fetchedPages,
      emailsFound: allEmailsWithSource.slice(0, 12),
      hasContactForm,
    });
    country = analysis.country;
    category = analysis.category;
    fitScore = analysis.fitScore;
    language = analysis.language;
    aiRemarks = analysis.remarks;
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'AI analysis unavailable';
    aiRemarks = `Scraped ${fetchedPages.length} page(s); analysis note: ${errMsg}.`;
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
