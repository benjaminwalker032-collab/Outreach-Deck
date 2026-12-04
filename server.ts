import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  detectSiteCategoriesWithAiOverview,
  researchPublisherSite,
} from './server/researcher.ts';
import {
  classifyEmailReplyWithGemini,
  GeminiApiKeyError,
  GeminiModelNotFoundError,
  GeminiRateLimitError,
  GeminiServiceBusyError,
  generateOutreachDraftWithGemini,
  getConfiguredGeminiApiKey,
  normalizeGeminiModel,
  testGeminiConnection,
  translateReplyToEnglishWithGemini,
} from './server/gemini.ts';
import { normalizeWebsiteUrl } from './src/shared/urlUtils.ts';
import { formatPKTDateTime } from './src/shared/timezone.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT || 3000);

app.use(express.json({ limit: '2mb' }));

function sendGeminiRouteError(
  res: express.Response,
  err: unknown,
  fallbackMessage: string
) {
  if (
    err instanceof GeminiApiKeyError ||
    err instanceof GeminiRateLimitError ||
    err instanceof GeminiServiceBusyError ||
    err instanceof GeminiModelNotFoundError
  ) {
    res.status(err.status).json({ error: err.message, code: err.code });
    return;
  }
  const message = err instanceof Error ? err.message : fallbackMessage;
  res.status(500).json({ error: message });
}

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    timeZone: 'Asia/Karachi',
    nowPKT: formatPKTDateTime(new Date()),
    geminiConfigured: Boolean(getConfiguredGeminiApiKey()),
  });
});

app.post('/api/gemini/test-connection', async (req, res) => {
  try {
    const result = await testGeminiConnection(req.body?.model);
    res.json({
      ...result,
      checkedAtPKT: formatPKTDateTime(new Date()),
    });
  } catch (err) {
    sendGeminiRouteError(res, err, 'Gemini connection test failed.');
  }
});

app.post('/api/research/site', async (req, res) => {
  try {
    const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    if (!url || url.length > 500) {
      res.status(400).json({ error: 'A valid website URL (max 500 chars) is required.' });
      return;
    }

    const model = normalizeGeminiModel(req.body?.model);
    const result = await researchPublisherSite(url, model);
    res.json(result);
  } catch (err) {
    sendGeminiRouteError(res, err, 'Research request failed');
  }
});

app.post('/api/research/ai-overview-categories', async (req, res) => {
  try {
    const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    if (!url || url.length > 500) {
      res.status(400).json({ error: 'A valid website URL (max 500 chars) is required.' });
      return;
    }
    const normalized = normalizeWebsiteUrl(url);
    if (!normalized.valid) {
      res.status(400).json({ error: `Invalid website URL: ${normalized.reason || 'malformed URL'}` });
      return;
    }

    const existingCategories = Array.isArray(req.body?.existingCategories)
      ? req.body.existingCategories
          .filter((item: unknown): item is string => typeof item === 'string')
          .slice(0, 30)
      : [];

    const model = normalizeGeminiModel(req.body?.model);
    const result = await detectSiteCategoriesWithAiOverview(url, existingCategories, model);
    res.json(result);
  } catch (err) {
    sendGeminiRouteError(res, err, 'Google AI Overview category detection failed');
  }
});

app.post('/api/outreach/generate-draft', async (req, res) => {
  try {
    const domainName = typeof req.body?.domainName === 'string' ? req.body.domainName.trim() : '';
    if (!domainName) {
      res.status(400).json({ error: 'domainName is required.' });
      return;
    }
    const language = req.body?.language === 'es' ? 'es' : 'en';
    const categories = Array.isArray(req.body?.categories)
      ? req.body.categories.filter((c: unknown): c is string => typeof c === 'string').slice(0, 20)
      : [];
    const allowedEmailTypes = new Set([
      'initial',
      'stage1',
      'stage2',
      'stage3',
      'deal_confirmation',
      'followup',
      'reply',
    ]);
    const emailType = allowedEmailTypes.has(req.body?.emailType)
      ? req.body.emailType
      : 'initial';
    const conversationHistory = Array.isArray(req.body?.conversationHistory)
      ? req.body.conversationHistory
          .filter(
            (h: unknown): h is {
              direction: string;
              stageLabel?: string;
              subject?: string;
              body: string;
              timestampPKT?: string;
            } =>
              Boolean(h) &&
              typeof h === 'object' &&
              typeof (h as { body?: unknown }).body === 'string'
          )
          .slice(-8)
      : undefined;

    const result = await generateOutreachDraftWithGemini({
      domainName,
      siteName: typeof req.body?.siteName === 'string' ? req.body.siteName : undefined,
      websiteUrl:
        typeof req.body?.websiteUrl === 'string' && req.body.websiteUrl.trim()
          ? req.body.websiteUrl.trim()
          : `https://${domainName}`,
      country: typeof req.body?.country === 'string' ? req.body.country : undefined,
      categories,
      aiOverview: typeof req.body?.aiOverview === 'string' ? req.body.aiOverview : undefined,
      qualityAnalysis:
        typeof req.body?.qualityAnalysis === 'string' ? req.body.qualityAnalysis : undefined,
      language,
      emailType,
      templateSubject:
        typeof req.body?.templateSubject === 'string' ? req.body.templateSubject : undefined,
      templateBody:
        typeof req.body?.templateBody === 'string' ? req.body.templateBody : undefined,
      originalSubject:
        typeof req.body?.originalSubject === 'string' ? req.body.originalSubject : undefined,
      quotedPrice: typeof req.body?.quotedPrice === 'string' ? req.body.quotedPrice : undefined,
      offerPrice: typeof req.body?.offerPrice === 'string' ? req.body.offerPrice : undefined,
      stage1Offer: typeof req.body?.stage1Offer === 'string' ? req.body.stage1Offer : undefined,
      stage2Offer: typeof req.body?.stage2Offer === 'string' ? req.body.stage2Offer : undefined,
      dealPrice: typeof req.body?.dealPrice === 'string' ? req.body.dealPrice : undefined,
      followUpNumber:
        typeof req.body?.followUpNumber === 'number' ? req.body.followUpNumber : undefined,
      lastReplyText:
        typeof req.body?.lastReplyText === 'string' ? req.body.lastReplyText : undefined,
      replyAnalysisSummary:
        typeof req.body?.replyAnalysisSummary === 'string'
          ? req.body.replyAnalysisSummary
          : undefined,
      conversationHistory,
      senderName:
        typeof req.body?.senderName === 'string' && req.body.senderName.trim()
          ? req.body.senderName.trim()
          : 'Benjamin Walker',
      senderCompany:
        typeof req.body?.senderCompany === 'string'
          ? req.body.senderCompany.trim()
          : 'Editorial Outreach Desk',
      senderEmail: typeof req.body?.senderEmail === 'string' ? req.body.senderEmail.trim() : '',
      model: normalizeGeminiModel(req.body?.model),
    });
    res.json(result);
  } catch (err) {
    sendGeminiRouteError(res, err, 'AI outreach draft generation failed.');
  }
});

app.post('/api/replies/classify', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Google sign-in is required to classify replies.' });
      return;
    }

    const domainName = typeof req.body?.domainName === 'string' ? req.body.domainName : '';
    const fromEmail = typeof req.body?.fromEmail === 'string' ? req.body.fromEmail : '';
    const subject = typeof req.body?.subject === 'string' ? req.body.subject : '';
    const bodyText = typeof req.body?.bodyText === 'string' ? req.body.bodyText : '';
    const rawCtx = req.body?.negotiationContext;
    const negotiationContext =
      rawCtx &&
      typeof rawCtx === 'object' &&
      (rawCtx.stage === 1 || rawCtx.stage === 2 || rawCtx.stage === 3)
        ? {
            stage: rawCtx.stage as 1 | 2 | 3,
            quotedPrice: typeof rawCtx.quotedPrice === 'string' ? rawCtx.quotedPrice : '',
            offerSent: typeof rawCtx.offerSent === 'string' ? rawCtx.offerSent : '',
          }
        : undefined;

    if (!bodyText && !subject) {
      res.status(400).json({ error: 'Reply subject or bodyText is required.' });
      return;
    }

    const result = await classifyEmailReplyWithGemini({
      domainName,
      fromEmail,
      subject,
      bodyText,
      model: normalizeGeminiModel(req.body?.model),
      negotiationContext,
    });
    res.json(result);
  } catch (err) {
    sendGeminiRouteError(res, err, 'Classification failed');
  }
});

app.post('/api/replies/translate', async (req, res) => {
  try {
    const subject = typeof req.body?.subject === 'string' ? req.body.subject : '';
    const bodyText = typeof req.body?.bodyText === 'string' ? req.body.bodyText : '';
    const domainName = typeof req.body?.domainName === 'string' ? req.body.domainName : '';
    if (!bodyText && !subject) {
      res.status(400).json({ error: 'Reply subject or bodyText is required for translation.' });
      return;
    }

    const result = await translateReplyToEnglishWithGemini({
      subject,
      bodyText,
      domainName,
      model: normalizeGeminiModel(req.body?.model),
    });
    res.json(result);
  } catch (err) {
    sendGeminiRouteError(res, err, 'Reply translation failed.');
  }
});

app.use('/api', (req, res) => {
  res.status(404).json({
    error: `API endpoint not found: ${req.method} ${req.originalUrl}`,
    code: 'API_NOT_FOUND',
  });
});

app.use(
  (
    err: unknown,
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const errObj = err as {
      type?: string;
      status?: number;
      statusCode?: number;
      message?: string;
    };
    if (errObj?.type === 'entity.parse.failed') {
      res.status(400).json({
        error: 'Invalid JSON request body.',
        code: 'INVALID_JSON_BODY',
      });
      return;
    }
    if (errObj?.type === 'entity.too.large') {
      res.status(413).json({
        error: 'Request payload exceeds the 2MB limit.',
        code: 'PAYLOAD_TOO_LARGE',
      });
      return;
    }
    if (req.originalUrl.startsWith('/api')) {
      const status =
        typeof errObj?.status === 'number' && errObj.status >= 400 && errObj.status < 600
          ? errObj.status
          : typeof errObj?.statusCode === 'number' &&
              errObj.statusCode >= 400 &&
              errObj.statusCode < 600
            ? errObj.statusCode
            : 500;
      res.status(status).json({
        error: errObj?.message || 'Internal server error.',
        code: 'SERVER_ERROR',
      });
      return;
    }
    next(err);
  }
);

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`OutreachDesk server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
