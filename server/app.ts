import express, { type Express, type Request, type Response } from 'express';
import { ensureDatabaseReady, getSupabaseConfigStatus } from './db/supabase.ts';
import { seedInitialData } from './db/seed.ts';
import { attachRequestId, errorHandler } from './lib/errors.ts';
import { publicRouter } from './routes/public.ts';
import { authRouter } from './routes/auth.ts';
import { admissionsRouter } from './routes/admissions.ts';
import { portalRouter } from './routes/portal.ts';
import { paymentsRouter } from './routes/payments.ts';
import { staffAdminRouter } from './routes/academicsAndAdmin.ts';

export interface CreateAppOptions {
  /**
   * When true (serverless cold-start mode such as Vercel Functions), lazily guarantees
   * migrations & idempotent seeding complete once per instance before serving API requests.
   */
  ensureDbOnRequest?: boolean;
}

export function createApp(options: CreateAppOptions = {}): Express {
  const app = express();
  app.set('trust proxy', 1);
  app.use(attachRequestId);
  app.use(express.json({ limit: '10mb' }));

  app.get('/api/health', async (req: Request, res: Response) => {
    const status = getSupabaseConfigStatus();
    let ready = false;
    let initError: string | null = null;

    if (status.hasDatabaseUrl) {
      const dbState = await ensureDatabaseReady(seedInitialData);
      ready = dbState.ready;
      initError = dbState.error;
    }

    res.json({
      ok: ready,
      database: 'supabase-postgres',
      configured: status.hasDatabaseUrl,
      hasSupabaseClient: status.hasSupabaseClient,
      missingVars: status.missingVars,
      initError: initError ? 'Database connection check failed.' : null,
      serverless: Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME),
      requestId: res.locals.requestId || req.headers['x-request-id'] || null,
    });
  });

  // Explicit guard ensuring Supabase PostgreSQL is connected & migrated once per runtime instance
  app.use('/api', async (req, res, next) => {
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
        requestId: res.locals.requestId,
      });
      return;
    }

    if (options.ensureDbOnRequest !== false) {
      const dbState = await ensureDatabaseReady(seedInitialData);
      if (!dbState.ready) {
        res.status(503).json({
          error: 'Supabase PostgreSQL connection could not be initialized. Check DATABASE_URL credentials.',
          code: 'SUPABASE_CONNECTION_ERROR',
          requestId: res.locals.requestId,
        });
        return;
      }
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

  // Scoped JSON 404 for unknown API endpoints (keeps non-API SPA fallbacks intact)
  app.use('/api', (_req, res) => {
    res.status(404).json({
      error: 'API endpoint not found.',
      code: 'NOT_FOUND',
      requestId: res.locals.requestId,
    });
  });

  app.use(errorHandler);

  return app;
}
