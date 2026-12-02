import type { ResearchStatus, WebsiteRow } from './types.ts';

export const CANONICAL_RESEARCH_CATEGORIES = [
  'News & Media',
  'Business',
  'Finance',
  'Technology',
  'Health',
  'Lifestyle',
  'Education',
  'Travel',
  'Entertainment',
  'Automotive',
  'Real Estate',
  'Marketing & SEO',
  'Sports',
  'Food',
  'Fashion',
  'Politics',
  'Science',
  'Cryptocurrency',
  'Gaming',
  'General',
] as const;

export type CanonicalResearchCategory =
  | (typeof CANONICAL_RESEARCH_CATEGORIES)[number]
  | 'Unknown';

const CATEGORY_ALIAS_MAP: Record<string, (typeof CANONICAL_RESEARCH_CATEGORIES)[number]> = {
  'news & media': 'News & Media',
  news: 'News & Media',
  media: 'News & Media',
  journalism: 'News & Media',
  noticias: 'News & Media',
  actualidad: 'News & Media',
  press: 'News & Media',
  magazine: 'News & Media',
  periodismo: 'News & Media',

  business: 'Business',
  'business & finance': 'Business',
  legal: 'Business',
  entrepreneurship: 'Business',
  startups: 'Business',
  startup: 'Business',
  management: 'Business',
  b2b: 'Business',
  industry: 'Business',
  corporate: 'Business',
  empresas: 'Business',
  negocios: 'Business',
  emprendimiento: 'Business',

  finance: 'Finance',
  financial: 'Finance',
  fintech: 'Finance',
  investing: 'Finance',
  investment: 'Finance',
  banking: 'Finance',
  insurance: 'Finance',
  'personal finance': 'Finance',
  markets: 'Finance',
  finanzas: 'Finance',
  economia: 'Finance',
  economía: 'Finance',

  technology: 'Technology',
  tech: 'Technology',
  software: 'Technology',
  saas: 'Technology',
  ai: 'Technology',
  'artificial intelligence': 'Technology',
  cybersecurity: 'Technology',
  computing: 'Technology',
  gadgets: 'Technology',
  hardware: 'Technology',
  tecnologia: 'Technology',
  tecnología: 'Technology',

  health: 'Health',
  'health & wellness': 'Health',
  wellness: 'Health',
  medical: 'Health',
  medicine: 'Health',
  healthcare: 'Health',
  fitness: 'Health',
  nutrition: 'Health',
  salud: 'Health',
  bienestar: 'Health',

  lifestyle: 'Lifestyle',
  'home & garden': 'Lifestyle',
  home: 'Lifestyle',
  parenting: 'Lifestyle',
  family: 'Lifestyle',
  pets: 'Lifestyle',
  culture: 'Lifestyle',
  'estilo de vida': 'Lifestyle',
  hogar: 'Lifestyle',

  education: 'Education',
  edtech: 'Education',
  learning: 'Education',
  academic: 'Education',
  training: 'Education',
  universities: 'Education',
  educacion: 'Education',
  educación: 'Education',

  travel: 'Travel',
  'travel & tourism': 'Travel',
  tourism: 'Travel',
  hospitality: 'Travel',
  viajes: 'Travel',
  turismo: 'Travel',

  entertainment: 'Entertainment',
  'entertainment & culture': 'Entertainment',
  movies: 'Entertainment',
  film: 'Entertainment',
  music: 'Entertainment',
  tv: 'Entertainment',
  television: 'Entertainment',
  arts: 'Entertainment',
  celebrity: 'Entertainment',
  entretenimiento: 'Entertainment',
  cine: 'Entertainment',
  música: 'Entertainment',

  automotive: 'Automotive',
  auto: 'Automotive',
  cars: 'Automotive',
  vehicles: 'Automotive',
  motor: 'Automotive',
  motorsport: 'Automotive',
  coches: 'Automotive',
  automocion: 'Automotive',
  automoción: 'Automotive',

  'real estate': 'Real Estate',
  realestate: 'Real Estate',
  property: 'Real Estate',
  housing: 'Real Estate',
  inmobiliaria: 'Real Estate',
  architecture: 'Real Estate',
  arquitectura: 'Real Estate',

  'marketing & seo': 'Marketing & SEO',
  marketing: 'Marketing & SEO',
  seo: 'Marketing & SEO',
  'digital marketing': 'Marketing & SEO',
  advertising: 'Marketing & SEO',
  'social media': 'Marketing & SEO',
  ecommerce: 'Marketing & SEO',
  'e-commerce': 'Marketing & SEO',
  pr: 'Marketing & SEO',
  branding: 'Marketing & SEO',

  sports: 'Sports',
  sport: 'Sports',
  football: 'Sports',
  soccer: 'Sports',
  athletics: 'Sports',
  deportes: 'Sports',
  fútbol: 'Sports',

  food: 'Food',
  'food & cooking': 'Food',
  'food & beverage': 'Food',
  cooking: 'Food',
  recipes: 'Food',
  gastronomy: 'Food',
  restaurant: 'Food',
  restaurants: 'Food',
  cocina: 'Food',
  gastronomia: 'Food',
  gastronomía: 'Food',

  fashion: 'Fashion',
  'fashion & beauty': 'Fashion',
  beauty: 'Fashion',
  style: 'Fashion',
  apparel: 'Fashion',
  luxury: 'Fashion',
  moda: 'Fashion',
  belleza: 'Fashion',

  politics: 'Politics',
  political: 'Politics',
  government: 'Politics',
  policy: 'Politics',
  geopolitics: 'Politics',
  elections: 'Politics',
  política: 'Politics',
  politica: 'Politics',

  science: 'Science',
  research: 'Science',
  space: 'Science',
  environment: 'Science',
  climate: 'Science',
  biology: 'Science',
  physics: 'Science',
  ciencia: 'Science',

  cryptocurrency: 'Cryptocurrency',
  crypto: 'Cryptocurrency',
  blockchain: 'Cryptocurrency',
  web3: 'Cryptocurrency',
  defi: 'Cryptocurrency',
  bitcoin: 'Cryptocurrency',
  nft: 'Cryptocurrency',
  criptomonedas: 'Cryptocurrency',
  cripto: 'Cryptocurrency',

  gaming: 'Gaming',
  games: 'Gaming',
  'video games': 'Gaming',
  videogames: 'Gaming',
  esports: 'Gaming',
  'e-sports': 'Gaming',
  videojuegos: 'Gaming',

  general: 'General',
  'general interest': 'General',
  'multi-niche': 'General',
  portal: 'General',
  blog: 'General',
};

const UNKNOWN_VALUES = new Set([
  'unknown',
  'n/a',
  'na',
  'none',
  'not found',
  'unverified',
  '—',
  '-',
]);

export function normalizeResearchCategory(raw?: string | null): CanonicalResearchCategory {
  const cleaned = (raw || '')
    .trim()
    .replace(/^[*\-•\s`"']+|[*\s`"']+$/g, '')
    .replace(/\s+/g, ' ');
  if (!cleaned) return 'Unknown';

  const lower = cleaned.toLowerCase();
  if (UNKNOWN_VALUES.has(lower)) {
    return 'Unknown';
  }

  const exact = CANONICAL_RESEARCH_CATEGORIES.find(
    (c) => c.toLowerCase() === lower
  );
  if (exact) return exact;

  if (CATEGORY_ALIAS_MAP[lower]) {
    return CATEGORY_ALIAS_MAP[lower];
  }

  // Match canonical name substring cleanly (word-boundary preferred)
  for (const canonical of CANONICAL_RESEARCH_CATEGORIES) {
    const escaped = canonical.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`\\b${escaped}\\b`, 'i').test(lower)) {
      return canonical;
    }
  }
  for (const [alias, canonical] of Object.entries(CATEGORY_ALIAS_MAP)) {
    if (
      lower === alias ||
      lower.split(/[,/&|]+/).some((part) => part.trim() === alias)
    ) {
      return canonical;
    }
  }

  return 'Unknown';
}

function normalizeCustomOrCanonicalTag(raw: string, canonicalOnly: boolean): string {
  const cleaned = raw
    .trim()
    .replace(/^[*\-•\s`"']+|[*\s`"']+$/g, '')
    .replace(/\s+/g, ' ');
  if (!cleaned || UNKNOWN_VALUES.has(cleaned.toLowerCase())) {
    return '';
  }
  const canonical = normalizeResearchCategory(cleaned);
  if (canonical !== 'Unknown') {
    return canonical;
  }
  if (canonicalOnly) {
    return '';
  }
  // Preserve clean user-entered custom niche tag with Title Case if not already capitalized
  if (cleaned === cleaned.toLowerCase()) {
    return cleaned.replace(/\b\w/g, (ch) => ch.toUpperCase());
  }
  return cleaned;
}

/**
 * Splits a string or array of category names into a deduplicated ordered list.
 * Preserves "News & Media" and "Marketing & SEO" by only splitting on `,`, `;`, `|`, or newlines.
 */
export function parseCategories(
  raw?: string | string[] | null,
  options?: { canonicalOnly?: boolean }
): string[] {
  const canonicalOnly = options?.canonicalOnly ?? false;
  const items: string[] = Array.isArray(raw)
    ? raw.flatMap((entry) => String(entry || '').split(/[,;|\n]+/))
    : String(raw || '').split(/[,;|\n]+/);

  const seenLower = new Set<string>();
  const result: string[] = [];

  for (const item of items) {
    // Also support slash-separated multiple categories like "Business / Finance" when neither is a canonical slash term
    const parts = item.includes('/') && normalizeResearchCategory(item) === 'Unknown'
      ? item.split('/')
      : [item];
    for (const part of parts) {
      const normalized = normalizeCustomOrCanonicalTag(part, canonicalOnly);
      if (!normalized) continue;
      const key = normalized.toLowerCase();
      if (!seenLower.has(key)) {
        seenLower.add(key);
        result.push(normalized);
      }
    }
  }

  // If specific niches were identified, avoid redundant "General" unless it's the only category
  if (result.length > 1) {
    const withoutGeneral = result.filter((c) => c !== 'General');
    if (withoutGeneral.length > 0) {
      return withoutGeneral;
    }
  }

  return result;
}

export function formatCategoriesString(categories: string[]): string {
  const deduped = parseCategories(categories, { canonicalOnly: false });
  return deduped.length > 0 ? deduped.join(', ') : 'Unknown';
}

export function mergeCategories(
  existing: string | string[] | undefined,
  additions: string | string[] | undefined,
  options?: { canonicalOnly?: boolean }
): string[] {
  return parseCategories(
    [
      ...parseCategories(existing, options),
      ...parseCategories(additions, options),
    ],
    options
  );
}

export function getSiteCategories(
  site: Pick<WebsiteRow, 'category' | 'categories'>
): string[] {
  const fromArray = parseCategories(site.categories, { canonicalOnly: false });
  const fromString = parseCategories(site.category, { canonicalOnly: false });
  if (fromArray.length === 0) return fromString;
  if (fromString.length === 0) return fromArray;
  // Merge preserving order (primary category in categories[] first)
  return mergeCategories(fromArray, fromString, { canonicalOnly: false });
}

export function getPrimaryCategory(
  site: Pick<WebsiteRow, 'category' | 'categories'>
): string {
  const list = getSiteCategories(site);
  return list[0] || 'Unknown';
}

export function siteMatchesCategoryFilter(
  site: Pick<WebsiteRow, 'category' | 'categories'>,
  selectedCategories: string[],
  matchMode: 'any' | 'all' = 'any'
): boolean {
  if (!selectedCategories || selectedCategories.length === 0) return true;
  const siteCats = getSiteCategories(site);
  const siteCatsLower = siteCats.map((c) => c.toLowerCase());
  const isUnknownSite = siteCats.length === 0;

  const matchesSingle = (target: string): boolean => {
    const lower = target.trim().toLowerCase();
    if (!lower) return true;
    if (lower === 'unknown') return isUnknownSite;
    const canonical = normalizeResearchCategory(target);
    return siteCatsLower.some(
      (sc) =>
        sc === lower ||
        (canonical !== 'Unknown' && sc === canonical.toLowerCase()) ||
        sc.includes(lower)
    );
  };

  return matchMode === 'all'
    ? selectedCategories.every(matchesSingle)
    : selectedCategories.some(matchesSingle);
}

/**
 * Evaluates free-text search queries across domain, country, all categories, emails, remarks, DA/traffic.
 * - Comma/semicolon/pipe separated clauses work as OR groups (e.g. "Finance, Business" matches either niche).
 * - Space-separated tokens inside a clause work as AND (e.g. "Spain Finance" matches Spain + Finance).
 */
export function siteMatchesSearchQuery(
  site: WebsiteRow,
  rawQuery: string
): boolean {
  const trimmed = (rawQuery || '').trim().toLowerCase();
  if (!trimmed) return true;

  const siteCats = getSiteCategories(site);
  const searchableFields = [
    site.domainName,
    site.websiteUrl,
    site.country,
    siteCats.join(' '),
    site.category,
    site.contactEmail,
    site.secondaryEmails,
    site.remarks,
    site.fitScore,
    site.language,
    site.researchStatus,
    site.emailStatus,
    site.replyStatus,
    site.quotedPrice,
    site.finalPrice,
    site.negotiationOffer || '',
    site.negotiationStage2Offer || '',
    site.negotiationStage3Rate || '',
    site.publisherCounteroffer || '',
    site.negotiationStage || '',
    site.negotiationOutcome || '',
    site.negotiationResponse || '',
    site.paymentMethod || '',
    site.backlinkTerms || '',
    site.dealConfirmedAtPKT || '',
    site.termsOffered,
    site.da !== undefined && site.da !== null ? `da ${site.da}` : '',
    site.monthlyTraffic !== undefined && site.monthlyTraffic !== null
      ? `traffic ${site.monthlyTraffic}`
      : '',
  ]
    .join(' ')
    .toLowerCase();

  const clauses = trimmed
    .split(/[,;|]+/)
    .map((c) => c.trim())
    .filter(Boolean);

  if (clauses.length === 0) return true;

  return clauses.some((clause) => {
    const tokens = clause.split(/\s+/).filter(Boolean);
    return tokens.every((token) => {
      if (searchableFields.includes(token)) return true;
      // Also match category alias tokens (e.g. searching "crypto" matches "Cryptocurrency", "tech" matches "Technology")
      const aliasTarget = normalizeResearchCategory(token);
      if (
        aliasTarget !== 'Unknown' &&
        siteCats.some((c) => c.toLowerCase() === aliasTarget.toLowerCase())
      ) {
        return true;
      }
      return false;
    });
  });
}

export function isResearchCompleted(status?: ResearchStatus | string): boolean {
  return status === 'Completed' || status === 'Researched';
}

export function isIncompleteResearch(
  site: Pick<WebsiteRow, 'researchStatus' | 'country' | 'category' | 'categories'>
): boolean {
  if (!isResearchCompleted(site.researchStatus)) return true;
  if (!site.country || site.country === 'Unknown') return true;
  if (getSiteCategories(site).length === 0) return true;
  return false;
}
