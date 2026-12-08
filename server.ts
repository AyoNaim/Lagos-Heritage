import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import { createApp } from './server/app.ts';
import { ensureDatabaseReady, getSupabaseConfigStatus } from './server/db/supabase.ts';
import { seedInitialData } from './server/db/seed.ts';
import { paymentReconciliationService } from './server/services/payments/payment-reconciliation.ts';

async function startServer() {
  let dbReady = false;
  try {
    const configStatus = getSupabaseConfigStatus();
    if (configStatus.hasDatabaseUrl) {
      const state = await ensureDatabaseReady(seedInitialData);
      dbReady = state.ready;
      if (state.error) {
        console.error('[Supabase Initialization Error]', state.error);
      }
    }
  } catch (err) {
    console.error(
      '[Supabase Initialization Error]',
      err instanceof Error ? err.message : 'Unable to connect to Supabase PostgreSQL.'
    );
  }

  const app = createApp({ ensureDbOnRequest: true });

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

  // Periodic background reconciliation only runs in long-lived Node runtimes (Vercel uses vercel.json Cron)
  const isServerless = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
  let reconcileTimer: ReturnType<typeof setInterval> | null = null;
  if (dbReady && !isServerless) {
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
