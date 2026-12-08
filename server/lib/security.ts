import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { db } from '../db/supabase.ts';

const EPHEMERAL_SIGNING_KEY = crypto.randomBytes(32).toString('hex');

export function getSigningSecret(): string {
  const configured = (process.env.SESSION_SECRET || '').trim();
  if (configured) return configured;

  const seedSource = (
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.DATABASE_URL ||
    process.env.SUPABASE_DB_URL ||
    ''
  ).trim();

  if (seedSource) {
    return crypto
      .createHmac('sha256', 'lagos-heritage-signing-v1')
      .update(seedSource)
      .digest('hex');
  }
  return EPHEMERAL_SIGNING_KEY;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string | null | undefined): boolean {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derivedBuf = crypto.scryptSync(password, salt, 64);
  if (keyBuf.length !== derivedBuf.length) return false;
  return crypto.timingSafeEqual(keyBuf, derivedBuf);
}

export function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export async function createSession(userId: number, ttlHours = 24): Promise<{ token: string; expiresAt: string }> {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(token);
  const expiresAt = new Date(Date.now() + ttlHours * 3600 * 1000).toISOString();
  await db.execute(
    'INSERT INTO sessions (user_id, token_hash, expires_at, revoked) VALUES ($1, $2, $3, FALSE)',
    [userId, tokenHash, expiresAt]
  );
  return { token, expiresAt };
}

export async function revokeSession(rawToken: string): Promise<void> {
  const tokenHash = hashToken(rawToken);
  await db.execute('UPDATE sessions SET revoked = TRUE WHERE token_hash = $1', [tokenHash]);
}

export async function revokeAllUserSessions(userId: number): Promise<void> {
  await db.execute('UPDATE sessions SET revoked = TRUE WHERE user_id = $1 AND revoked = FALSE', [userId]);
}

export interface AuthenticatedUser {
  id: number;
  email: string | null;
  username: string | null;
  fullName: string;
  phone: string | null;
  roles: string[];
  permissions: string[];
}

export interface AuthenticatedRequest extends Request {
  user?: AuthenticatedUser;
  authToken?: string;
}

export async function loadUserWithPermissions(userId: number): Promise<AuthenticatedUser | null> {
  const userRow = await db.queryOne<{
    id: number;
    email: string | null;
    username: string | null;
    full_name: string;
    phone: string | null;
    status: string;
  }>('SELECT id, email, username, full_name, phone, status FROM users WHERE id = $1', [userId]);

  if (!userRow || userRow.status !== 'ACTIVE') return null;

  const roleRows = await db.query<{ code: string }>(
    `SELECT r.code FROM roles r
     JOIN user_roles ur ON ur.role_id = r.id
     WHERE ur.user_id = $1`,
    [userId]
  );

  const permRows = await db.query<{ code: string }>(
    `SELECT DISTINCT p.code FROM permissions p
     JOIN role_permissions rp ON rp.permission_id = p.id
     JOIN user_roles ur ON ur.role_id = rp.role_id
     WHERE ur.user_id = $1`,
    [userId]
  );

  const permSet = new Set(permRows.map((p) => p.code));

  try {
    const overrides = await db.query<{ code: string; effect: 'GRANT' | 'REVOKE' }>(
      `SELECT p.code, upo.effect
       FROM user_permission_overrides upo
       JOIN permissions p ON p.id = upo.permission_id
       WHERE upo.user_id = $1
         AND (upo.expires_at IS NULL OR upo.expires_at > NOW())`,
      [userId]
    );
    for (const ov of overrides) {
      if (ov.effect === 'GRANT') {
        permSet.add(ov.code);
      } else if (ov.effect === 'REVOKE') {
        permSet.delete(ov.code);
      }
    }
  } catch {
    // Gracefully skip before migration 0005 creates user_permission_overrides
  }

  return {
    id: Number(userRow.id),
    email: userRow.email,
    username: userRow.username,
    fullName: userRow.full_name,
    phone: userRow.phone,
    roles: roleRows.map((r) => r.code),
    permissions: Array.from(permSet),
  };
}

export async function authenticateMiddleware(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }

  const rawToken = authHeader.slice('Bearer '.length).trim();
  if (!rawToken) {
    res.status(401).json({ error: 'Invalid authentication token.' });
    return;
  }

  try {
    const tokenHash = hashToken(rawToken);
    const sessionRow = await db.queryOne<{
      user_id: number;
      expires_at: string | Date;
      revoked: boolean;
    }>('SELECT user_id, expires_at, revoked FROM sessions WHERE token_hash = $1', [tokenHash]);

    if (!sessionRow || sessionRow.revoked || new Date(sessionRow.expires_at).getTime() <= Date.now()) {
      res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
      return;
    }

    const user = await loadUserWithPermissions(Number(sessionRow.user_id));
    if (!user) {
      res.status(401).json({ error: 'Account is inactive or unavailable.' });
      return;
    }

    req.user = user;
    req.authToken = rawToken;
    next();
  } catch (err) {
    console.error('[Auth Middleware Error]', err);
    res.status(500).json({ error: 'Unable to validate authentication session.' });
  }
}

export function requirePermission(...requiredPerms: string[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (req.user.roles.includes('SUPER_ADMIN')) {
      next();
      return;
    }
    const hasAny = requiredPerms.some((perm) => req.user!.permissions.includes(perm));
    if (!hasAny) {
      res.status(403).json({
        error: 'You do not have permission to perform this action.',
        requiredPermission: requiredPerms.join(' | '),
      });
      return;
    }
    next();
  };
}

export function requireRole(...allowedRoles: string[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const match = allowedRoles.some((r) => req.user!.roles.includes(r));
    if (!match) {
      res.status(403).json({ error: 'Access denied for this role.' });
      return;
    }
    next();
  };
}

export type SignedDownloadResourceType =
  | 'REPORT_CARD'
  | 'RECEIPT'
  | 'INVOICE'
  | 'ADMISSION_FORM'
  | 'ADMISSION_DOC'
  | 'PROSPECTUS'
  | 'TEACHER_TIMETABLE'
  | 'CLASS_TIMETABLE';

export function createSignedDownloadToken(payload: {
  userId: number;
  resourceType: SignedDownloadResourceType;
  resourceId: number | string;
}): string {
  const exp = Date.now() + 90 * 1000;
  const data = Buffer.from(JSON.stringify({ ...payload, exp })).toString('base64url');
  const sig = crypto.createHmac('sha256', getSigningSecret()).update(data).digest('base64url');
  return `${data}.${sig}`;
}

export function verifySignedDownloadToken(token: string): {
  userId: number;
  resourceType: SignedDownloadResourceType;
  resourceId: number | string;
} | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [data, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', getSigningSecret()).update(data).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (!parsed.exp || Date.now() > Number(parsed.exp)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function writeAuditLog(params: {
  actorUserId: number | null;
  actorName: string;
  action: string;
  entityType: string;
  entityId: string | number;
  fieldChanged?: string | null;
  previousValue?: string | null;
  newValue?: string | null;
  reason?: string | null;
}): Promise<void> {
  const correlationId = crypto.randomUUID();
  await db.execute(
    `INSERT INTO audit_logs
      (correlation_id, actor_user_id, actor_name, action, entity_type, entity_id, field_changed, previous_value, new_value, reason)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      correlationId,
      params.actorUserId,
      params.actorName,
      params.action,
      params.entityType,
      String(params.entityId),
      params.fieldChanged ?? null,
      params.previousValue ?? null,
      params.newValue ?? null,
      params.reason ?? null,
    ]
  );
}

const rateBuckets = new Map<string, number[]>();

export function rateLimitAuth(maxRequests = 30, windowMs = 60_000) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const key = `${req.ip || 'local'}:${req.path}`;
    const now = Date.now();
    const hits = (rateBuckets.get(key) || []).filter((ts) => now - ts < windowMs);
    if (hits.length >= maxRequests) {
      res.status(429).json({ error: 'Too many requests. Please wait briefly before retrying.' });
      return;
    }
    hits.push(now);
    rateBuckets.set(key, hits);
    next();
  };
}
