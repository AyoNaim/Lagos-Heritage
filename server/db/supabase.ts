import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { Pool, type PoolClient, type QueryResultRow } from 'pg';
import fs from 'node:fs';
import path from 'node:path';

const isServerless = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);

export const UPLOAD_DIR = isServerless
  ? path.resolve('/tmp', 'lagos-heritage-uploads')
  : path.resolve(process.cwd(), 'uploads');

export function ensureUploadDir(): string {
  try {
    if (!fs.existsSync(UPLOAD_DIR)) {
      fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    }
  } catch (err) {
    console.warn('[Storage Warning] Unable to create local upload directory:', err instanceof Error ? err.message : err);
  }
  return UPLOAD_DIR;
}

ensureUploadDir();

export interface SupabaseConfigStatus {
  configured: boolean;
  missingVars: string[];
  hasDatabaseUrl: boolean;
  hasSupabaseClient: boolean;
}

export function getSupabaseConfigStatus(): SupabaseConfigStatus {
  const databaseUrl = (process.env.DATABASE_URL || process.env.SUPABASE_DB_URL || '').trim();
  const supabaseUrl = (process.env.SUPABASE_URL || '').trim();
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

  const missingVars: string[] = [];
  if (!databaseUrl) missingVars.push('DATABASE_URL');
  if (!supabaseUrl) missingVars.push('SUPABASE_URL');
  if (!serviceKey) missingVars.push('SUPABASE_SERVICE_ROLE_KEY');

  return {
    configured: Boolean(databaseUrl),
    missingVars,
    hasDatabaseUrl: Boolean(databaseUrl),
    hasSupabaseClient: Boolean(supabaseUrl && serviceKey),
  };
}

const globalForDb = globalThis as unknown as {
  __lhcPgPool?: Pool;
  __lhcSupabaseAdmin?: SupabaseClient;
  __lhcDbInitPromise?: Promise<void> | null;
  __lhcDbReady?: boolean;
};

export function getPgPool(): Pool {
  if (globalForDb.__lhcPgPool) return globalForDb.__lhcPgPool;
  const connectionString = (process.env.DATABASE_URL || process.env.SUPABASE_DB_URL || '').trim();
  if (!connectionString) {
    throw new Error('Supabase PostgreSQL DATABASE_URL is not configured in environment secrets.');
  }
  const useSsl = !connectionString.includes('localhost') && !connectionString.includes('127.0.0.1');
  const pool = new Pool({
    connectionString,
    ssl: useSsl ? { rejectUnauthorized: false } : false,
    max: isServerless ? 5 : 15,
    idleTimeoutMillis: isServerless ? 15_000 : 30_000,
    connectionTimeoutMillis: 10_000,
    allowExitOnIdle: isServerless,
  });
  globalForDb.__lhcPgPool = pool;
  return pool;
}

export function getSupabaseAdmin(): SupabaseClient | null {
  if (globalForDb.__lhcSupabaseAdmin) return globalForDb.__lhcSupabaseAdmin;
  const url = (process.env.SUPABASE_URL || '').trim();
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url || !key) return null;
  const admin = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  globalForDb.__lhcSupabaseAdmin = admin;
  return admin;
}

export class DbSession {
  constructor(private readonly executor: Pool | PoolClient) {}

  async query<T extends QueryResultRow = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    const res = await this.executor.query<T>(sql, params);
    return res.rows;
  }

  async queryOne<T extends QueryResultRow = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T | null> {
    const res = await this.executor.query<T>(sql, params);
    return res.rows[0] ?? null;
  }

  async execute(sql: string, params: unknown[] = []): Promise<{ rowCount: number; rows: Record<string, unknown>[] }> {
    const res = await this.executor.query(sql, params);
    return { rowCount: res.rowCount ?? 0, rows: res.rows };
  }

  /**
   * Executes multiple sequential queries on a single leased PoolClient in production
   * to prevent pool contention in serverless environments, while preserving direct
   * instance method mocks in unit tests.
   */
  async withConnection<T>(fn: (session: DbSession) => Promise<T>): Promise<T> {
    const hasMockedMethods =
      Object.prototype.hasOwnProperty.call(this, 'query') ||
      Object.prototype.hasOwnProperty.call(this, 'queryOne') ||
      Object.prototype.hasOwnProperty.call(this, 'execute');
    if (hasMockedMethods || this.executor !== lazyPoolExecutor) {
      return fn(this);
    }

    const client = await getPgPool().connect();
    try {
      return await fn(new DbSession(client));
    } finally {
      client.release();
    }
  }
}

const lazyPoolExecutor = {
  query: (...args: Parameters<Pool['query']>) => getPgPool().query(...args),
} as unknown as Pool;

export const db = new DbSession(lazyPoolExecutor);

export async function runInTransaction<T>(fn: (tx: DbSession) => Promise<T>): Promise<T> {
  const client = await getPgPool().connect();
  try {
    await client.query('BEGIN');
    const txSession = new DbSession(client);
    const result = await fn(txSession);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // ignore rollback failure
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function initializeSupabaseSchema(): Promise<void> {
  const status = getSupabaseConfigStatus();
  if (!status.hasDatabaseUrl) {
    console.warn(
      `[Supabase PostgreSQL] Not yet connected. Missing environment secret(s): ${status.missingVars.join(', ')}. Configure them in Settings -> Secrets.`
    );
    return;
  }

  const migrationsDir = path.resolve(process.cwd(), 'supabase/migrations');
  if (!fs.existsSync(migrationsDir)) return;

  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const pool = getPgPool();

  // Fast migration ledger check avoids re-running heavy DDL on every serverless cold start
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  // Normalize if an earlier manual SQL run created `filename` instead of `version`
  await pool.query(`
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'schema_migrations' AND column_name = 'version'
      ) THEN
        ALTER TABLE schema_migrations ADD COLUMN version TEXT;
        IF EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'schema_migrations' AND column_name = 'filename'
        ) THEN
          UPDATE schema_migrations SET version = filename WHERE version IS NULL;
        END IF;
        CREATE UNIQUE INDEX IF NOT EXISTS ux_schema_migrations_version ON schema_migrations(version);
      END IF;
    END $$;
  `);

  const appliedRes = await pool.query<{ version: string | null }>('SELECT version FROM schema_migrations WHERE version IS NOT NULL');
  const applied = new Set(appliedRes.rows.map((r) => String(r.version)));

  for (const file of files) {
    if (applied.has(file)) {
      continue;
    }
    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    await pool.query(sql);
    await pool.query('INSERT INTO schema_migrations (version) VALUES ($1) ON CONFLICT DO NOTHING', [file]);
  }

  // Ensure private storage bucket exists if Supabase URL & Service Role Key are configured
  const admin = getSupabaseAdmin();
  if (admin) {
    try {
      const { data: buckets } = await admin.storage.listBuckets();
      if (buckets && !buckets.some((b) => b.name === 'admission-documents')) {
        await admin.storage.createBucket('admission-documents', { public: false });
      }
    } catch (storageErr) {
      console.warn('[Supabase Storage Init Warning]', storageErr instanceof Error ? storageErr.message : storageErr);
    }
  }
}

export async function ensureDatabaseReady(seedFn?: () => Promise<void>): Promise<{ ready: boolean; error: string | null }> {
  if (globalForDb.__lhcDbReady) {
    return { ready: true, error: null };
  }

  const status = getSupabaseConfigStatus();
  if (!status.hasDatabaseUrl) {
    return { ready: false, error: null };
  }

  if (!globalForDb.__lhcDbInitPromise) {
    globalForDb.__lhcDbInitPromise = (async () => {
      await initializeSupabaseSchema();
      if (seedFn) {
        await seedFn();
      }
      globalForDb.__lhcDbReady = true;
    })().catch((err) => {
      globalForDb.__lhcDbInitPromise = null;
      globalForDb.__lhcDbReady = false;
      throw err;
    });
  }

  try {
    await globalForDb.__lhcDbInitPromise;
    return { ready: true, error: null };
  } catch (err) {
    return {
      ready: false,
      error: err instanceof Error ? err.message : 'Unable to connect to Supabase PostgreSQL.',
    };
  }
}
