import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { Pool, type PoolClient, type QueryResultRow } from 'pg';
import fs from 'node:fs';
import path from 'node:path';

export const UPLOAD_DIR = path.resolve(process.cwd(), 'uploads');
if (!fs.existsSync(UPLOAD_DIR)) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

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

let poolInstance: Pool | null = null;
let supabaseAdminInstance: SupabaseClient | null = null;

export function getPgPool(): Pool {
  if (poolInstance) return poolInstance;
  const connectionString = (process.env.DATABASE_URL || process.env.SUPABASE_DB_URL || '').trim();
  if (!connectionString) {
    throw new Error('Supabase PostgreSQL DATABASE_URL is not configured in environment secrets.');
  }
  const useSsl = !connectionString.includes('localhost') && !connectionString.includes('127.0.0.1');
  poolInstance = new Pool({
    connectionString,
    ssl: useSsl ? { rejectUnauthorized: false } : false,
    max: 15,
    idleTimeoutMillis: 30_000,
  });
  return poolInstance;
}

export function getSupabaseAdmin(): SupabaseClient | null {
  if (supabaseAdminInstance) return supabaseAdminInstance;
  const url = (process.env.SUPABASE_URL || '').trim();
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url || !key) return null;
  supabaseAdminInstance = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return supabaseAdminInstance;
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
}

export const db = new Proxy({} as DbSession, {
  get(_target, prop) {
    const session = new DbSession(getPgPool());
    return Reflect.get(session, prop);
  },
});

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
  for (const file of files) {
    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    await pool.query(sql);
  }

  // Ensure private storage bucket exists if Supabase URL & Service Role Key are configured
  const admin = getSupabaseAdmin();
  if (admin) {
    const { data: buckets } = await admin.storage.listBuckets();
    if (buckets && !buckets.some((b) => b.name === 'admission-documents')) {
      await admin.storage.createBucket('admission-documents', { public: false });
    }
  }
}
