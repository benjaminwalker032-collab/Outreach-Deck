import { GoogleGenAI, Type } from '@google/genai';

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

export async function analyzeSiteContentWithGemini(
  input: SiteAnalysisInput
): Promise<SiteAnalysisResult> {
  const ai = getAiClient();
  if (!ai) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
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

  const systemInstruction = `You are a strict, factual publisher-research analyst for a guest-post outreach agency.
CRITICAL RULES — NEVER VIOLATE:
1. ONLY use information explicitly present in the provided fetched webpage excerpts. NEVER invent, guess, or recall information from memory.
2. COUNTRY RULE: NEVER infer Country from the domain extension (.es, .co.uk, .com, etc.) or language alone. Only output a country name (e.g., "Spain", "United Kingdom", "United States", "Mexico", "Germany") if the publisher's physical location, city, street address, company registration, or legal notice (Aviso Legal / Imprint / Footer) explicitly states it in the provided text. If not explicitly confirmed, you MUST output "Unknown".
3. CATEGORY RULE: Identify the primary editorial/niche category based on the site's actual content and navigation (e.g., "Technology", "Marketing & SEO", "Lifestyle", "Business & Finance", "Health & Wellness", "Travel", "News & Magazine", "Home & Garden", "Fashion & Beauty", "Sports", "Education", "E-Commerce / Retail"). If unclear, output "Unknown".
4. FIT SCORE RULE:
   - "High-Fit": Explicitly mentions guest posts, sponsored articles, "escribe con nosotros", "colabora", "publicidad", "contenido patrocinado", "media kit", "write for us", or "advertise with us".
   - "Low-Fit": Appears to be a product shop, SaaS company, local service business, or marketing agency selling services rather than an editorial publisher/blog/news site.
   - "Medium-Fit": Editorial blog, magazine, or informational portal that does not explicitly mention sponsored content/guest posts.
5. LANGUAGE: Identify primary content language: "es" for Spanish, "en" for English, "other" otherwise.
6. REMARKS: Write 1 concise factual sentence citing exact evidence and source paths (e.g. "Country Spain confirmed in /aviso-legal; emails found on /contacto; mentions sponsored posts on /publicidad." or "No country address found in legal/about pages; contact form detected on /contacto.").`;

  const prompt = `Analyze this researched website strictly from the fetched excerpts below.

Domain: ${input.domainName}
URL: ${input.websiteUrl}
HTML lang attribute: ${input.htmlLang || 'not specified'}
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
            description: 'Confirmed country name from legal/address/about text, or "Unknown".',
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
      : 'Medium-Fit';

  const language =
    parsed.language === 'es' || parsed.language === 'en' ? parsed.language : 'other';

  return {
    country: (parsed.country || '').trim() || 'Unknown',
    category: (parsed.category || '').trim() || 'Unknown',
    fitScore,
    language,
    remarks: (parsed.remarks || '').trim(),
  };
}

export interface ReplyClassificationInput {
  domainName: string;
  fromEmail: string;
  subject: string;
  bodyText: string;
}

export interface ReplyClassificationResult {
  classification:
    | 'Interested'
    | 'Declined'
    | 'Price Quoted'
    | 'Out-of-Office'
    | 'Bounced';
  extractedPrice: string;
  extractedTerms: string;
}

export async function classifyEmailReplyWithGemini(
  input: ReplyClassificationInput
): Promise<ReplyClassificationResult> {
  const ai = getAiClient();
  if (!ai) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }

  const systemInstruction = `You classify publisher email replies to guest-post outreach in English or Spanish.
CRITICAL RULES:
1. Classification must be one of: "Interested", "Declined", "Price Quoted", "Out-of-Office", "Bounced".
   - Use "Bounced" for delivery failure / mailer-daemon / address not found / 550 notices.
   - Use "Out-of-Office" for auto-responders / vacation replies.
   - Use "Price Quoted" if the publisher mentions a specific fee, rate, or price list (e.g. 80 EUR, $120, 150€).
   - Use "Interested" if they invite a proposal, ask for the article/topic, or agree to collaborate without yet quoting a price.
   - Use "Declined" if they say no, do not accept guest posts, or ask not to be contacted.
2. extractedPrice: ONLY copy the exact price/currency explicitly written in the reply (e.g., "€80", "$150", "100 EUR"). If no price is mentioned, return "".
3. extractedTerms: ONLY summarize explicit publishing terms mentioned in the reply (e.g., "Do-follow, 1 link, tagged sponsored, PayPal"). If none mentioned, return "".`;

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: `Domain: ${input.domainName}\nFrom: ${input.fromEmail}\nSubject: ${input.subject}\n\nEmail Body:\n${input.bodyText.slice(0, 6000)}`,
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
  const classification = validClasses.includes(parsed.classification as (typeof validClasses)[number])
    ? (parsed.classification as ReplyClassificationResult['classification'])
    : 'Interested';

  return {
    classification,
    extractedPrice: (parsed.extractedPrice || '').trim(),
    extractedTerms: (parsed.extractedTerms || '').trim(),
  };
}
