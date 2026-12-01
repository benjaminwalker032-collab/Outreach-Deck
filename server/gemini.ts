import { GoogleGenAI, Type } from '@google/genai';
import { normalizeCountryName } from '../src/shared/countryUtils.ts';

function getAiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export interface SiteAnalysisInput {
  domainName: string;
  websiteUrl: string;
  htmlLang: string;
  metaDescription?: string;
  metaKeywords?: string;
  navCategories?: string[];
  structuredHints?: string[];
  countrySignals?: string[];
  fetchedPages: Array<{
    url: string;
    path: string;
    title: string;
    excerpt: string;
  }>;
  emailsFound: Array<{ email: string; sourcePath: string }>;
  hasContactForm: boolean;
}

export interface SiteAnalysisResult {
  country: string;
  category: string;
  fitScore: 'High-Fit' | 'Medium-Fit' | 'Low-Fit';
  language: 'es' | 'en' | 'other';
  remarks: string;
}

const HIGH_FIT_PATTERNS = [
  'write for us',
  'guest post',
  'guest-post',
  'guest article',
  'sponsored post',
  'sponsored content',
  'advertise with us',
  'media kit',
  'escribe con nosotros',
  'escribe para nosotros',
  'colabora con nosotros',
  'colaboraciones',
  'artículo invitado',
  'articulo invitado',
  'contenido patrocinado',
  'post patrocinado',
  'publicidad',
  'tarifas de publicidad',
  'pubblicità',
  'pubblicita',
  'collabora con noi',
  'articoli sponsorizzati',
  'publicité',
  'publicite',
  'article sponsorisé',
  'rédiger un article',
];

const LOW_FIT_PATTERNS = [
  'add to cart',
  'añadir al carrito',
  'aggiungi al carrello',
  'ajouter au panier',
  'shopping cart',
  'checkout',
  'mi cuenta',
  'free trial',
  'book a demo',
  'pricing plans',
];

const CATEGORY_KEYWORDS: Array<{ category: string; keywords: string[] }> = [
  {
    category: 'Technology',
    keywords: [
      'technology', 'tecnología', 'tecnologia', 'tecnologie', 'tech', 'software', 'apps',
      'aplicaciones', 'android', 'iphone', 'ios', 'gadgets', 'inteligencia artificial',
      'artificial intelligence', 'ciberseguridad', 'cybersecurity', 'cloud', 'informática',
      'informatica', 'informatique', 'ordenadores', 'smartphones', 'saas', 'hardware', 'developer',
    ],
  },
  {
    category: 'Marketing & SEO',
    keywords: [
      'seo', 'marketing', 'marketing digital', 'digital marketing', 'social media',
      'redes sociales', 'publicidad online', 'branding', 'copywriting', 'ecommerce',
      'e-commerce', 'google ads', 'content marketing', 'link building', 'analytics',
      'growth hacking', 'email marketing', 'webmarketing',
    ],
  },
  {
    category: 'Business & Finance',
    keywords: [
      'business', 'finance', 'negocios', 'finanzas', 'economía', 'economia', 'économie',
      'empresas', 'empresa', 'emprendedores', 'emprendimiento', 'inversiones', 'inversión',
      'bolsa', 'hipotecas', 'banca', 'bancos', 'créditos', 'finanza', 'startups', 'pymes',
      'impuestos', 'contabilidad', 'trading', 'azionario', 'impresa',
    ],
  },
  {
    category: 'Crypto & Web3',
    keywords: [
      'bitcoin', 'crypto', 'criptomonedas', 'blockchain', 'ethereum', 'web3', 'nft',
      'defi', 'cripto', 'altcoins', 'criptovalute', 'cryptomonnaies',
    ],
  },
  {
    category: 'Health & Wellness',
    keywords: [
      'health', 'wellness', 'salud', 'bienestar', 'salute', 'benessere', 'santé', 'sante',
      'medicina', 'nutrición', 'nutrizione', 'nutrition', 'fitness', 'psicología', 'psicologia',
      'dietas', 'enfermedades', 'médico', 'farmacia', 'mente', 'cuerpo', 'saludable',
    ],
  },
  {
    category: 'Travel & Tourism',
    keywords: [
      'travel', 'tourism', 'viajes', 'viajar', 'turismo', 'viaggi', 'voyage', 'voyages',
      'destinos', 'hoteles', 'vuelos', 'escapadas', 'rutas', 'guía de viaje', 'guia de viaje',
      'vacaciones', 'vacanze', 'itinerario', 'alojamiento',
    ],
  },
  {
    category: 'Food & Cooking',
    keywords: [
      'food', 'recipes', 'cooking', 'recetas', 'cocina', 'gastronomía', 'gastronomia',
      'ricette', 'cucina', 'recettes', 'cuisine', 'restaurantes', 'vino', 'vinos',
      'alimentación', 'postres', 'ingredientes', 'gourmet',
    ],
  },
  {
    category: 'Automotive',
    keywords: [
      'automotive', 'cars', 'motor', 'coches', 'automoción', 'automoviles', 'automóviles',
      'motos', 'motocicletas', 'motori', 'auto', 'voiture', 'voitures', 'vehículos',
      'vehiculos', 'concesionario', 'eléctricos', 'suv',
    ],
  },
  {
    category: 'Fashion & Beauty',
    keywords: [
      'fashion', 'beauty', 'moda', 'belleza', 'bellezza', 'beauté', 'beaute', 'maquillaje',
      'ropa', 'tendencias', 'estilo', 'skincare', 'cosmética', 'cosmetica', 'peluquería',
      'outfit', 'zapatos', 'complementos',
    ],
  },
  {
    category: 'Sports',
    keywords: [
      'sports', 'deportes', 'deporte', 'fútbol', 'futbol', 'football', 'calcio', 'sport',
      'baloncesto', 'tenis', 'ciclismo', 'running', 'atletismo', 'liga', 'champions',
      'marcador', 'entrenamiento',
    ],
  },
  {
    category: 'Real Estate',
    keywords: [
      'real estate', 'inmobiliaria', 'inmobiliario', 'vivienda', 'viviendas', 'pisos',
      'alquiler', 'casas', 'hipoteca', 'immobiliare', 'immobilier', 'propiedades',
      'arquitectura', 'reformas',
    ],
  },
  {
    category: 'Home & Garden',
    keywords: [
      'home', 'garden', 'hogar', 'decoración', 'decoracion', 'jardín', 'jardin', 'jardinería',
      'bricolaje', 'muebles', 'casa', 'arredamento', 'maison', 'décoration', 'interiorismo',
      'electrodomésticos',
    ],
  },
  {
    category: 'Education',
    keywords: [
      'education', 'educación', 'educacion', 'formación', 'formacion', 'cursos', 'universidad',
      'idiomas', 'estudiar', 'oposiciones', 'becas', 'aprendizaje', 'formazione', 'scuola',
      'éducation', 'formation',
    ],
  },
  {
    category: 'Gaming',
    keywords: [
      'gaming', 'videojuegos', 'videojocs', 'videogiochi', 'jeux vidéo', 'esports',
      'playstation', 'xbox', 'nintendo', 'pc gaming', 'consolas', 'gamers', 'steam',
    ],
  },
  {
    category: 'Entertainment & Culture',
    keywords: [
      'entertainment', 'culture', 'cine', 'películas', 'peliculas', 'series', 'música',
      'musica', 'libros', 'literatura', 'cultura', 'entretenimiento', 'teatro', 'arte',
      'cinéma', 'spectacle', 'spettacolo', 'famosos', 'televisión',
    ],
  },
  {
    category: 'Legal',
    keywords: [
      'abogados', 'derecho', 'legal', 'jurídico', 'juridico', 'leyes', 'avvocati',
      'legge', 'diritto', 'avocats', 'juridique', 'droit', 'despacho', 'demandas',
    ],
  },
  {
    category: 'Lifestyle',
    keywords: [
      'lifestyle', 'estilo de vida', 'ocio', 'familia', 'pareja', 'maternidad', 'padres',
      'mascotas', 'perros', 'gatos', 'regalos', 'curiosidades', 'consejos', 'tendencias',
    ],
  },
  {
    category: 'News & Media',
    keywords: [
      'noticias', 'actualidad', 'diario', 'periódico', 'periodico', 'última hora',
      'ultima hora', 'notizie', 'cronaca', 'attualità', 'actualités', 'actualites',
      'journal', 'news', 'breaking news', 'revista', 'magazine', 'prensa', 'nacional',
      'internacional', 'sociedad', 'política', 'politica', 'opinión', 'opinion',
    ],
  },
];

function detectCategoryDeterministically(input: SiteAnalysisInput): string {
  const highSignalText = [
    input.metaDescription || '',
    input.metaKeywords || '',
    ...(input.navCategories || []),
    ...input.fetchedPages.slice(0, 3).map((p) => p.title),
  ]
    .join(' ')
    .toLowerCase();

  const bodySignalText = input.fetchedPages
    .map((p) => `${p.path} ${p.excerpt}`)
    .join(' ')
    .toLowerCase();

  let bestCategory = 'Unknown';
  let bestScore = 0;

  for (const group of CATEGORY_KEYWORDS) {
    let score = 0;
    for (const kw of group.keywords) {
      const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(`(?:^|[^a-zà-ÿ])${escaped}(?:$|[^a-zà-ÿ])`, 'i');
      if (regex.test(highSignalText)) score += 3;
      else if (regex.test(bodySignalText)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      bestCategory = group.category;
    }
  }

  return bestScore >= 3 ? bestCategory : 'Unknown';
}

const PHONE_PREFIX_TO_COUNTRY: Array<{ prefix: string; country: string }> = [
  { prefix: '+34', country: 'Spain' },
  { prefix: '+39', country: 'Italy' },
  { prefix: '+33', country: 'France' },
  { prefix: '+44', country: 'United Kingdom' },
  { prefix: '+49', country: 'Germany' },
  { prefix: '+351', country: 'Portugal' },
  { prefix: '+31', country: 'Netherlands' },
  { prefix: '+32', country: 'Belgium' },
  { prefix: '+41', country: 'Switzerland' },
  { prefix: '+43', country: 'Austria' },
  { prefix: '+48', country: 'Poland' },
  { prefix: '+46', country: 'Sweden' },
  { prefix: '+47', country: 'Norway' },
  { prefix: '+45', country: 'Denmark' },
  { prefix: '+358', country: 'Finland' },
  { prefix: '+353', country: 'Ireland' },
  { prefix: '+30', country: 'Greece' },
  { prefix: '+52', country: 'Mexico' },
  { prefix: '+54', country: 'Argentina' },
  { prefix: '+57', country: 'Colombia' },
  { prefix: '+56', country: 'Chile' },
  { prefix: '+51', country: 'Peru' },
  { prefix: '+55', country: 'Brazil' },
  { prefix: '+92', country: 'Pakistan' },
  { prefix: '+91', country: 'India' },
  { prefix: '+971', country: 'United Arab Emirates' },
  { prefix: '+61', country: 'Australia' },
  { prefix: '+64', country: 'New Zealand' },
];

const LOCALE_TO_COUNTRY: Record<string, string> = {
  es_es: 'Spain',
  'es-es': 'Spain',
  ca_es: 'Spain',
  'ca-es': 'Spain',
  eu_es: 'Spain',
  gl_es: 'Spain',
  it_it: 'Italy',
  'it-it': 'Italy',
  fr_fr: 'France',
  'fr-fr': 'France',
  de_de: 'Germany',
  'de-de': 'Germany',
  en_gb: 'United Kingdom',
  'en-gb': 'United Kingdom',
  en_us: 'United States',
  'en-us': 'United States',
  pt_pt: 'Portugal',
  'pt-pt': 'Portugal',
  pt_br: 'Brazil',
  'pt-br': 'Brazil',
  nl_nl: 'Netherlands',
  'nl-nl': 'Netherlands',
  es_mx: 'Mexico',
  'es-mx': 'Mexico',
  es_ar: 'Argentina',
  'es-ar': 'Argentina',
  es_co: 'Colombia',
  'es-co': 'Colombia',
  es_cl: 'Chile',
  'es-cl': 'Chile',
  es_pe: 'Peru',
  'es-pe': 'Peru',
  en_ca: 'Canada',
  fr_ca: 'Canada',
  en_au: 'Australia',
};

function detectCountryDeterministically(input: SiteAnalysisInput): string {
  // 1. Structured JSON-LD addressCountry
  for (const hint of input.structuredHints || []) {
    if (hint.toLowerCase().startsWith('addresscountry:')) {
      const normalized = normalizeCountryName(hint.slice('addresscountry:'.length));
      if (normalized !== 'Unknown') return normalized;
    }
  }

  // 2. Explicit geo / locale / tel signals extracted from HTML
  const signals = input.countrySignals || [];
  for (const sig of signals) {
    if (sig.startsWith('geoCountry:')) {
      const normalized = normalizeCountryName(sig.slice('geoCountry:'.length));
      if (normalized !== 'Unknown') return normalized;
    }
  }

  for (const sig of signals) {
    if (sig.startsWith('tel:')) {
      const tel = sig.slice(4).replace(/\s+/g, '');
      const matched = PHONE_PREFIX_TO_COUNTRY.find((p) => tel.startsWith(p.prefix));
      if (matched) return matched.country;
    }
  }

  // 3. Legal / tax / explicit country signals in legal/contact/footer pages
  const legalAndFooterText = input.fetchedPages
    .map((p) => p.excerpt)
    .join('\n');

  if (/\b(?:partita\s+iva|p\.?\s*iva|codice\s+fiscale)\b/i.test(legalAndFooterText)) {
    return 'Italy';
  }
  if (
    /\b(?:siret|siren|mentions\s+l[ée]gales|registre\s+du\s+commerce)\b/i.test(legalAndFooterText)
  ) {
    return 'France';
  }
  if (
    /\b(?:lssi-?ce|registro\s+mercantil\s+de\s+(?:madrid|barcelona|valencia|sevilla|m[áa]laga|bilbao|zaragoza)|españa)\b/i.test(
      legalAndFooterText
    )
  ) {
    return 'Spain';
  }
  if (/\b(?:ust-idnr|handelsregister|amtsgericht)\b/i.test(legalAndFooterText)) {
    return 'Germany';
  }
  if (/\bcompanies\s+house\b/i.test(legalAndFooterText)) {
    return 'United Kingdom';
  }

  // 4. City hint from JSON-LD addressLocality
  for (const hint of input.structuredHints || []) {
    if (hint.toLowerCase().startsWith('city:')) {
      const normalized = normalizeCountryName(hint.slice('city:'.length));
      if (normalized !== 'Unknown') return normalized;
    }
  }

  // 5. Explicit regional og:locale / hreflang (only region-specific tags like es_ES, it_IT, fr_FR)
  for (const sig of signals) {
    if (sig.startsWith('ogLocale:') || sig.startsWith('hreflang:')) {
      const val = sig.split(':')[1]?.trim().toLowerCase() || '';
      if (LOCALE_TO_COUNTRY[val]) {
        return LOCALE_TO_COUNTRY[val];
      }
    }
  }

  return 'Unknown';
}

export function deterministicFallbackAnalysis(input: SiteAnalysisInput): SiteAnalysisResult {
  const combined = [
    input.metaDescription || '',
    input.metaKeywords || '',
    ...(input.navCategories || []),
    ...(input.structuredHints || []),
    ...input.fetchedPages.map((p) => `${p.path} ${p.title} ${p.excerpt}`),
  ]
    .join(' ')
    .toLowerCase();

  const langAttr = (input.htmlLang || '').toLowerCase();
  let language: SiteAnalysisResult['language'] = 'other';
  if (langAttr.startsWith('es')) language = 'es';
  else if (langAttr.startsWith('en')) language = 'en';
  else if (/\b(inicio|contacto|aviso legal|política|sobre nosotros|artículos)\b/i.test(combined)) {
    language = 'es';
  } else if (/\b(about us|contact us|privacy policy|read more|home)\b/i.test(combined)) {
    language = 'en';
  }

  let fitScore: SiteAnalysisResult['fitScore'] = 'Medium-Fit';
  const matchedHighFit = HIGH_FIT_PATTERNS.find((kw) => combined.includes(kw));
  if (matchedHighFit) {
    fitScore = 'High-Fit';
  } else if (LOW_FIT_PATTERNS.filter((kw) => combined.includes(kw)).length >= 2) {
    fitScore = 'Low-Fit';
  }

  const country = normalizeCountryName(detectCountryDeterministically(input));
  const category = detectCategoryDeterministically(input);

  const remarks = matchedHighFit
    ? `Scraped ${input.fetchedPages.length} page(s); detected "${matchedHighFit}" signal.`
    : `Scraped ${input.fetchedPages.length} page(s); ${input.hasContactForm ? 'contact form detected' : 'checked editorial/contact pages'}.`;

  return {
    country,
    category,
    fitScore,
    language,
    remarks,
  };
}

export async function analyzeSiteContentWithGemini(
  input: SiteAnalysisInput
): Promise<SiteAnalysisResult> {
  const ai = getAiClient();
  const deterministic = deterministicFallbackAnalysis(input);

  if (!ai) {
    return deterministic;
  }

  const pagesBlock = input.fetchedPages
    .map(
      (p) =>
        `--- PAGE: ${p.path} (${p.url}) | Title: ${p.title} ---\n${p.excerpt}`
    )
    .join('\n\n');

  const emailsBlock =
    input.emailsFound.length > 0
      ? input.emailsFound.map((e) => `${e.email} (found on ${e.sourcePath})`).join(', ')
      : 'None found in fetched pages';

  const structuredBlock =
    input.structuredHints && input.structuredHints.length > 0
      ? input.structuredHints.join(' | ')
      : 'None';

  const countrySignalsBlock =
    input.countrySignals && input.countrySignals.length > 0
      ? input.countrySignals.join(' | ')
      : 'None';

  const navBlock =
    input.navCategories && input.navCategories.length > 0
      ? input.navCategories.join(' | ')
      : 'None';

  const systemInstruction = `You are a strict, factual publisher-research analyst for a guest-post outreach agency.
CRITICAL RULES — NEVER VIOLATE:
1. ONLY use information explicitly present in the provided fetched webpage excerpts, meta tags, navigation items, country/legal signals, and JSON-LD structured data. NEVER invent, guess, or recall information from memory.
2. COUNTRY RULE (STRICT FORMAT):
   - Output ONLY the COMPLETE standard English country name (for example: "Spain", "Italy", "France", "Germany", "United Kingdom", "United States", "Portugal", "Netherlands", "Mexico", "Argentina", "Colombia", "Brazil", "Canada", "Australia").
   - NEVER append "City" or "city" (NEVER output "Spain City", "es city", "Italy City", etc.).
   - NEVER output ISO country codes or abbreviations like "ES", "IT", "FR", "DE", "UK", "US".
   - NEVER output city names alone (if a legal notice, address, or JSON-LD says "Madrid", "Barcelona", "Roma", "Milano", "Paris", "Lyon", "Berlin", "London", convert it to the complete country name: "Spain", "Italy", "France", "Germany", "United Kingdom").
   - Evidence allowed for Country: physical address, city/region, legal registration/tax ID (CIF/NIF/LSSI-CE -> Spain; Partita IVA/P.IVA -> Italy; SIRET/SIREN -> France; Impressum/USt-IdNr -> Germany/Austria/Switzerland), international phone prefix (+34 Spain, +39 Italy, +33 France, +44 United Kingdom, +49 Germany), JSON-LD PostalAddress, or geo/locale country signals.
   - Do NOT guess Country solely from ".com" or language alone if there is no location/legal/geo signal. If unconfirmed, output "Unknown".
3. CATEGORY RULE:
   - Identify the single best primary editorial/niche category from the site's title, meta description, keywords, navigation menu items, and page content (e.g., "Technology", "Marketing & SEO", "Business & Finance", "News & Media", "Health & Wellness", "Lifestyle", "Travel & Tourism", "Food & Cooking", "Automotive", "Fashion & Beauty", "Sports", "Real Estate", "Home & Garden", "Education", "Entertainment & Culture", "Gaming", "Crypto & Web3", "Legal").
   - Only output "Unknown" if there is genuinely not enough readable content.
4. FIT SCORE RULE:
   - "High-Fit": Explicitly mentions guest posts, sponsored articles, "escribe con nosotros", "colabora", "publicidad", "contenido patrocinado", "media kit", "write for us", or "advertise with us".
   - "Low-Fit": Appears to be a product shop, SaaS company, local service business, or marketing agency selling services rather than an editorial publisher/blog/news site.
   - "Medium-Fit": Editorial blog, magazine, or informational portal that does not explicitly mention sponsored content/guest posts.
5. LANGUAGE: Identify primary content language: "es" for Spanish, "en" for English, "other" otherwise.
6. REMARKS: Write 1 concise factual sentence citing exact evidence and source paths (e.g. "Country Spain confirmed in /aviso-legal; emails found on /contacto; covers Technology & Software.").`;

  const prompt = `Analyze this researched website strictly from the fetched data below.

Domain: ${input.domainName}
URL: ${input.websiteUrl}
HTML lang attribute: ${input.htmlLang || 'not specified'}
Meta Description: ${input.metaDescription || 'not specified'}
Meta Keywords: ${input.metaKeywords || 'not specified'}
Navigation Topics: ${navBlock}
Structured Metadata / JSON-LD: ${structuredBlock}
Country / Geo / Legal / Phone Signals: ${countrySignalsBlock}
Emails extracted: ${emailsBlock}
Contact form detected: ${input.hasContactForm ? 'Yes' : 'No'}

Fetched Page Excerpts:
${pagesBlock}`;

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: prompt,
    config: {
      systemInstruction,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          country: {
            type: Type.STRING,
            description:
              'Complete English country name only (e.g. "Spain", "Italy", "France"), never codes or "Spain City", or "Unknown".',
          },
          category: {
            type: Type.STRING,
            description: 'Primary site niche/category from actual content, or "Unknown".',
          },
          fitScore: {
            type: Type.STRING,
            description: 'One of: High-Fit, Medium-Fit, Low-Fit',
          },
          language: {
            type: Type.STRING,
            description: 'One of: es, en, other',
          },
          remarks: {
            type: Type.STRING,
            description: 'Concise factual summary citing source pages and caveats.',
          },
        },
        required: ['country', 'category', 'fitScore', 'language', 'remarks'],
      },
    },
  });

  const rawText = (response.text ?? '{}').trim();
  const parsed = JSON.parse(rawText) as Partial<SiteAnalysisResult>;

  const fitScore =
    parsed.fitScore === 'High-Fit' || parsed.fitScore === 'Low-Fit'
      ? parsed.fitScore
      : deterministic.fitScore;

  const language =
    parsed.language === 'es' || parsed.language === 'en'
      ? parsed.language
      : deterministic.language;

  let normalizedCountry = normalizeCountryName(parsed.country);
  if (normalizedCountry === 'Unknown' && deterministic.country !== 'Unknown') {
    normalizedCountry = deterministic.country;
  }

  let finalCategory = (parsed.category || '').trim() || 'Unknown';
  if (
    (finalCategory.toLowerCase() === 'unknown' || finalCategory.toLowerCase() === 'n/a') &&
    deterministic.category !== 'Unknown'
  ) {
    finalCategory = deterministic.category;
  }

  return {
    country: normalizedCountry,
    category: finalCategory,
    fitScore,
    language,
    remarks: (parsed.remarks || '').trim() || deterministic.remarks,
  };
}

export interface ReplyClassificationInput {
  domainName: string;
  fromEmail: string;
  subject: string;
  bodyText: string;
  negotiationContext?: {
    stage: 1 | 2 | 3;
    quotedPrice: string;
    offerSent: string;
  };
}

export type NegotiationReplyDecision =
  | 'Accepted'
  | 'Counteroffer'
  | 'Too Low / Better Offer Requested'
  | 'Rejected Offer'
  | 'Hard Declined'
  | 'Other';

export interface ReplyClassificationResult {
  classification:
    | 'Interested'
    | 'Declined'
    | 'Price Quoted'
    | 'Out-of-Office'
    | 'Bounced';
  extractedPrice: string;
  extractedTerms: string;
  negotiationDecision?: NegotiationReplyDecision;
}

function extractPriceToken(text: string): string {
  if (!text) return '';
  const patterns = [
    /(?:[$€£¥₹]\s*\d[\d.,]*)/,
    /(?:\d[\d.,]*\s*(?:[$€£¥₹]|USD|EUR|GBP|CAD|AUD|CHF|PKR|INR)\b)/i,
    /(?:\b(?:USD|EUR|GBP|CAD|AUD|CHF|PKR|INR)\s*\d[\d.,]*)/i,
  ];
  for (const pat of patterns) {
    const m = text.match(pat);
    if (m) return m[0].replace(/\s+/g, ' ').trim();
  }
  return '';
}

function parseSimplePriceNumber(raw: string): number | null {
  const m = (raw || '').match(/\d[\d.,]*/);
  if (!m) return null;
  let numStr = m[0];
  if (numStr.includes(',') && !numStr.includes('.')) {
    numStr = /^\d{1,3}(?:,\d{3})+$/.test(numStr)
      ? numStr.replace(/,/g, '')
      : numStr.replace(',', '.');
  } else {
    numStr = numStr.replace(/,/g, '');
  }
  const n = Number(numStr);
  return Number.isFinite(n) ? n : null;
}

function detectNegotiationDecisionDeterministically(
  combined: string,
  classification: ReplyClassificationResult['classification'],
  extractedPrice: string,
  offerSent?: string,
  stage?: 1 | 2 | 3
): NegotiationReplyDecision {
  if (classification === 'Bounced' || classification === 'Out-of-Office') {
    return 'Other';
  }
  const lower = combined.toLowerCase();

  if (
    /\b(unsubscribe|opt out|stop emailing|remove my email|do not accept guest posts|don't accept guest posts|never accept|no aceptamos artículos)\b/i.test(
      lower
    )
  ) {
    return 'Hard Declined';
  }

  const counterNum = parseSimplePriceNumber(extractedPrice);
  const offerNum = parseSimplePriceNumber(offerSent || '');
  if (stage === 3 && counterNum !== null) {
    return 'Counteroffer';
  }
  if (counterNum !== null && offerNum !== null && counterNum > offerNum) {
    return 'Counteroffer';
  }

  const negatedAccept =
    /\b(cannot accept|can't accept|unable to accept|won't accept|do not accept|not able to accept|no podemos aceptar)\b/i.test(
      lower
    );

  if (
    !negatedAccept &&
    /\b(we accept|accept your offer|i accept|deal|agreed|sounds good|works for us|works for me|let's proceed|send the article|send over the content|yes.*(?:ok|fine|works|deal)|aceptamos|de acuerdo|trato hecho)\b/i.test(
      lower
    )
  ) {
    return 'Accepted';
  }

  if (
    /\b(too low|way too low|much too low|best offer|best possible|better offer|better rate|higher rate|increase|can you do|negotiate|meet in the middle|closer to|minimum is|lowest i can|lowest we can|demasiado bajo|mejor oferta|subir)\b/i.test(
      lower
    )
  ) {
    return 'Too Low / Better Offer Requested';
  }

  if (
    negatedAccept ||
    classification === 'Declined' ||
    /\b(reject|not interested in|cannot do that|can't do that|no thanks|not possible at|rechazamos)\b/i.test(
      lower
    )
  ) {
    return 'Rejected Offer';
  }

  if (counterNum !== null) {
    return 'Counteroffer';
  }

  return 'Other';
}

function classifyEmailReplyDeterministically(
  input: ReplyClassificationInput
): ReplyClassificationResult {
  const combined = `${input.subject}\n${input.bodyText}`.trim();
  const lower = combined.toLowerCase();

  if (
    input.fromEmail.toLowerCase().includes('mailer-daemon') ||
    input.fromEmail.toLowerCase().includes('postmaster') ||
    /\b(delivery status notification|undeliverable|address not found|550\s+5\.|message not delivered|recipient address rejected|user unknown)\b/i.test(
      lower
    )
  ) {
    return {
      classification: 'Bounced',
      extractedPrice: '',
      extractedTerms: '',
      negotiationDecision: 'Other',
    };
  }

  if (
    /\b(out of office|automatic reply|auto-?reply|away from the office|on vacation|fuera de la oficina|respuesta automática|fuori ufficio)\b/i.test(
      lower
    )
  ) {
    return {
      classification: 'Out-of-Office',
      extractedPrice: '',
      extractedTerms: '',
      negotiationDecision: 'Other',
    };
  }

  const price = extractPriceToken(combined);
  if (
    !price &&
    /\b(not interested|no thanks|no thank you|do not accept guest posts|don't accept guest posts|stop emailing|unsubscribe|opt out|no aceptamos|no nos interesa|non accettiamo)\b/i.test(
      lower
    )
  ) {
    return {
      classification: 'Declined',
      extractedPrice: '',
      extractedTerms: '',
      negotiationDecision: input.negotiationContext
        ? detectNegotiationDecisionDeterministically(
            combined,
            'Declined',
            '',
            input.negotiationContext.offerSent,
            input.negotiationContext.stage
          )
        : undefined,
    };
  }

  if (price) {
    const terms: string[] = [];
    if (/do-?follow|dofollow/i.test(lower)) terms.push('Do-follow');
    if (/no-?follow|nofollow/i.test(lower)) terms.push('Nofollow');
    if (/paypal/i.test(lower)) terms.push('PayPal');
    if (/payoneer/i.test(lower)) terms.push('Payoneer');
    if (/wise/i.test(lower)) terms.push('Wise');
    if (/sponsored/i.test(lower)) terms.push('Sponsored tag');
    return {
      classification: 'Price Quoted',
      extractedPrice: price,
      extractedTerms: terms.join(', '),
      negotiationDecision: input.negotiationContext
        ? detectNegotiationDecisionDeterministically(
            combined,
            'Price Quoted',
            price,
            input.negotiationContext.offerSent,
            input.negotiationContext.stage
          )
        : undefined,
    };
  }

  return {
    classification: 'Interested',
    extractedPrice: '',
    extractedTerms: '',
    negotiationDecision: input.negotiationContext
      ? detectNegotiationDecisionDeterministically(
          combined,
          'Interested',
          '',
          input.negotiationContext.offerSent,
          input.negotiationContext.stage
        )
      : undefined,
  };
}

export async function classifyEmailReplyWithGemini(
  input: ReplyClassificationInput
): Promise<ReplyClassificationResult> {
  const fallback = classifyEmailReplyDeterministically(input);
  const ai = getAiClient();
  if (!ai) {
    return fallback;
  }

  const negInstructions = input.negotiationContext
    ? input.negotiationContext.stage === 3
      ? `\n4. negotiationDecision (Stage 3: we asked the publisher for their best discounted rate; original quote=${input.negotiationContext.quotedPrice}, previous Stage 2 offer=${input.negotiationContext.offerSent}):
   - "Counteroffer": Publisher states ANY discounted rate or price (copy it to extractedPrice). Do NOT mark "Accepted" if they state a new/discounted rate that still needs our approval.
   - "Accepted": ONLY if they explicitly agree to our prior Stage 2 offer (${input.negotiationContext.offerSent}) without requesting a different price.
   - "Too Low / Better Offer Requested": Publisher refuses to discount or asks for higher budget without quoting a workable discounted rate.
   - "Rejected Offer": Publisher declines negotiating further at discounted rates.
   - "Hard Declined": Publisher opts out completely or says they do not accept guest posts at all.
   - "Other": Out-of-Office, Bounced, or unclear.`
      : `\n4. negotiationDecision (we sent Stage ${input.negotiationContext.stage} offer of ${input.negotiationContext.offerSent} against original quote ${input.negotiationContext.quotedPrice}):
   - "Accepted": Publisher clearly accepts our offered price (${input.negotiationContext.offerSent}). Do NOT mark "Accepted" if they ask for a higher price.
   - "Counteroffer": Publisher proposes a specific counteroffer amount higher than ${input.negotiationContext.offerSent}.
   - "Too Low / Better Offer Requested": Publisher says the offer is too low, asks for our best possible offer, or asks to negotiate a better price.
   - "Rejected Offer": Publisher rejects the offered rate without opting out of guest posts altogether.
   - "Hard Declined": Publisher opts out completely or says they do not accept guest posts at all.
   - "Other": Out-of-Office, Bounced, or unclear.`
    : '';

  const systemInstruction = `You classify publisher email replies to guest-post outreach in English or Spanish.
CRITICAL RULES:
1. Classification must be one of: "Interested", "Declined", "Price Quoted", "Out-of-Office", "Bounced".
   - Use "Bounced" for delivery failure / mailer-daemon / address not found / 550 notices.
   - Use "Out-of-Office" for auto-responders / vacation replies.
   - Use "Price Quoted" if the publisher mentions a specific fee, rate, counteroffer, or price list (e.g. 80 EUR, $120, 150€).
   - Use "Interested" if they invite a proposal, accept an offer, or ask to negotiate without quoting a specific number.
   - Use "Declined" if they reject the offer, say no, or ask not to be contacted.
2. extractedPrice: ONLY copy the exact price/currency explicitly written in the reply (e.g., "€80", "$150", "100 EUR"). If no price is mentioned, return "".
3. extractedTerms: ONLY summarize explicit publishing terms mentioned in the reply (e.g., "Do-follow, 1 link, tagged sponsored, PayPal"). If none mentioned, return "".${negInstructions}`;

  try {
    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: `Domain: ${input.domainName}\nFrom: ${input.fromEmail}\nSubject: ${input.subject}${
        input.negotiationContext
          ? `\nNegotiation Context: Stage ${input.negotiationContext.stage}, Original Quote=${input.negotiationContext.quotedPrice}, Our Offer=${input.negotiationContext.offerSent}`
          : ''
      }\n\nEmail Body:\n${input.bodyText.slice(0, 6000)}`,
      config: {
        systemInstruction,
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            classification: {
              type: Type.STRING,
              description: 'Interested | Declined | Price Quoted | Out-of-Office | Bounced',
            },
            extractedPrice: {
              type: Type.STRING,
              description: 'Explicitly quoted price or empty string.',
            },
            extractedTerms: {
              type: Type.STRING,
              description: 'Explicitly stated publishing/payment terms or empty string.',
            },
            negotiationDecision: {
              type: Type.STRING,
              description:
                'Accepted | Counteroffer | Too Low / Better Offer Requested | Rejected Offer | Hard Declined | Other',
            },
          },
          required: ['classification', 'extractedPrice', 'extractedTerms'],
        },
      },
    });

    const parsed = JSON.parse((response.text ?? '{}').trim()) as Partial<ReplyClassificationResult>;
    const validClasses = [
      'Interested',
      'Declined',
      'Price Quoted',
      'Out-of-Office',
      'Bounced',
    ] as const;
    let classification = validClasses.includes(
      parsed.classification as (typeof validClasses)[number]
    )
      ? (parsed.classification as ReplyClassificationResult['classification'])
      : fallback.classification;

    let extractedPrice = (parsed.extractedPrice || '').trim();
    if (!extractedPrice && fallback.extractedPrice && classification !== 'Bounced' && classification !== 'Declined') {
      extractedPrice = fallback.extractedPrice;
      classification = 'Price Quoted';
    }

    const validDecisions: NegotiationReplyDecision[] = [
      'Accepted',
      'Counteroffer',
      'Too Low / Better Offer Requested',
      'Rejected Offer',
      'Hard Declined',
      'Other',
    ];
    let negotiationDecision = validDecisions.includes(
      parsed.negotiationDecision as NegotiationReplyDecision
    )
      ? (parsed.negotiationDecision as NegotiationReplyDecision)
      : fallback.negotiationDecision;

    // Safeguard: never mark Accepted if a higher counteroffer (or any Stage 3 rate) was explicitly stated
    if (input.negotiationContext && extractedPrice) {
      const counterNum = parseSimplePriceNumber(extractedPrice);
      const offerNum = parseSimplePriceNumber(input.negotiationContext.offerSent);
      if (
        input.negotiationContext.stage === 3 &&
        counterNum !== null &&
        negotiationDecision !== 'Hard Declined'
      ) {
        negotiationDecision = 'Counteroffer';
      } else if (counterNum !== null && offerNum !== null && counterNum > offerNum) {
        negotiationDecision = 'Counteroffer';
      }
    }

    return {
      classification,
      extractedPrice,
      extractedTerms: (parsed.extractedTerms || '').trim() || fallback.extractedTerms,
      negotiationDecision,
    };
  } catch {
    return fallback;
  }
}
