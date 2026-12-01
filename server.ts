import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { researchPublisherSite } from './server/researcher.ts';
import { classifyEmailReplyWithGemini } from './server/gemini.ts';
import { formatPKTDateTime } from './src/shared/timezone.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT || 3000);

app.use(express.json({ limit: '2mb' }));

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    timeZone: 'Asia/Karachi',
    nowPKT: formatPKTDateTime(new Date()),
    geminiConfigured:
      Boolean(process.env.GEMINI_API_KEY) &&
      process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY',
  });
});

app.post('/api/research/site', async (req, res) => {
  try {
    const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    if (!url || url.length > 500) {
      res.status(400).json({ error: 'A valid website URL (max 500 chars) is required.' });
      return;
    }

    const result = await researchPublisherSite(url);
    res.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Research request failed';
    res.status(500).json({ error: message });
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
      negotiationContext,
    });
    res.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Classification failed';
    res.status(500).json({ error: message });
  }
});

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
