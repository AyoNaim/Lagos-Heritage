import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import { getSupabaseConfigStatus, initializeSupabaseSchema } from './server/db/supabase.ts';
import { seedInitialData } from './server/db/seed.ts';
import { publicRouter } from './server/routes/public.ts';
import { authRouter } from './server/routes/auth.ts';
import { admissionsRouter } from './server/routes/admissions.ts';
import { portalRouter } from './server/routes/portal.ts';
import { paymentsRouter } from './server/routes/payments.ts';
import { staffAdminRouter } from './server/routes/academicsAndAdmin.ts';
import { paymentReconciliationService } from './server/services/payments/payment-reconciliation.ts';

async function startServer() {
  let dbReady = false;
  let dbInitError: string | null = null;

  try {
    const configStatus = getSupabaseConfigStatus();
    if (configStatus.hasDatabaseUrl) {
      await initializeSupabaseSchema();
      await seedInitialData();
      dbReady = true;
    }
  } catch (err) {
    dbInitError = err instanceof Error ? err.message : 'Unable to connect to Supabase PostgreSQL.';
    console.error('[Supabase Initialization Error]', dbInitError);
  }

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '10mb' }));

  app.get('/api/health', (_req, res) => {
    const status = getSupabaseConfigStatus();
    res.json({
      ok: dbReady,
      database: 'supabase-postgres',
      configured: status.hasDatabaseUrl,
      hasSupabaseClient: status.hasSupabaseClient,
      missingVars: status.missingVars,
      initError: dbInitError,
    });
  });

  // Explicit guard ensuring Supabase PostgreSQL is the sole authoritative database
  app.use('/api', (req, res, next) => {
    if (req.path === '/health') {
      next();
      return;
    }
    const status = getSupabaseConfigStatus();
    if (!status.hasDatabaseUrl) {
      res.status(503).json({
        error:
          'Supabase PostgreSQL connection secrets are not configured yet. Set DATABASE_URL, SUPABASE_URL, and SUPABASE_SERVICE_ROLE_KEY in environment secrets.',
        code: 'SUPABASE_NOT_CONFIGURED',
        missingVars: status.missingVars,
      });
      return;
    }
    if (dbInitError && !dbReady) {
      res.status(503).json({
        error: 'Supabase PostgreSQL connection could not be initialized. Check DATABASE_URL credentials.',
        code: 'SUPABASE_CONNECTION_ERROR',
      });
      return;
    }
    next();
  });

  // Technical SEO: robots.txt & sitemap.xml protecting private portal routes from indexing
  app.get('/robots.txt', (_req, res) => {
    res.type('text/plain');
    res.send(
      [
        'User-agent: *',
        'Allow: /',
        'Disallow: /portal',
        'Disallow: /admin',
        'Disallow: /staff',
        'Disallow: /api/',
      ].join('\n')
    );
  });

  app.get('/sitemap.xml', (req, res) => {
    const baseUrl =
      process.env.APP_URL && !process.env.APP_URL.includes('MY_APP_URL')
        ? process.env.APP_URL.replace(/\/$/, '')
        : `${req.protocol}://${req.get('host')}`;
    const publicPaths = ['', '/about', '/academics', '/admissions', '/campus', '/news', '/contact'];
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${publicPaths
      .map((p) => `  <url><loc>${baseUrl}${p || '/'}</loc></url>`)
      .join('\n')}\n</urlset>`;
    res.type('application/xml');
    res.send(xml);
  });

  // Modular API routes backed exclusively by Supabase PostgreSQL
  app.use('/api/public', publicRouter);
  app.use('/api/auth', authRouter);
  app.use('/api/admissions', admissionsRouter);
  app.use('/api/portal', portalRouter);
  app.use('/api/payments', paymentsRouter);
  app.use('/api', staffAdminRouter);

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT || 3000);
  const server = app.listen(port, '0.0.0.0', () => {
    console.log(`Lagos Heritage College platform listening on http://0.0.0.0:${port}`);
  });

  // Periodic background reconciliation for pending / delayed Remita payments (non-blocking)
  let reconcileTimer: ReturnType<typeof setInterval> | null = null;
  if (dbReady) {
    reconcileTimer = setInterval(() => {
      paymentReconciliationService
        .reconcilePendingAttempts({
          triggerSource: 'SCHEDULED_WORKER',
          actorUserId: null,
          actorName: 'Scheduled Reconciliation Worker',
          batchSize: 15,
        })
        .catch((err) => {
          console.warn('[Scheduled Payment Reconciliation Error]', err instanceof Error ? err.message : err);
        });
    }, 5 * 60 * 1000);
    reconcileTimer.unref?.();
  }

  const shutdown = () => {
    if (reconcileTimer) clearInterval(reconcileTimer);
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
