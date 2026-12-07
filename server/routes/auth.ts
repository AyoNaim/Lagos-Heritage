import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { db, runInTransaction } from '../db/supabase.ts';
import {
  authenticateMiddleware,
  type AuthenticatedRequest,
  createSession,
  hashPassword,
  hashToken,
  loadUserWithPermissions,
  rateLimitAuth,
  revokeSession,
  verifyPassword,
  writeAuditLog,
} from '../lib/security.ts';

export const authRouter = Router();

authRouter.get('/setup-status', async (_req, res) => {
  try {
    const settings = await db.queryOne<{ sandbox_claimed: boolean }>(
      'SELECT sandbox_claimed FROM school_settings WHERE id = 1'
    );
    const envConfigured = Boolean(
      process.env.ADMIN_BOOTSTRAP_PASSCODE && process.env.ADMIN_BOOTSTRAP_PASSCODE.trim().length > 0
    );
    res.json({
      initialized: Boolean(settings?.sandbox_claimed),
      envPasscodeRequired: envConfigured,
    });
  } catch (err) {
    console.error('[Setup Status Error]', err);
    res.status(500).json({ error: 'Unable to check system setup status.' });
  }
});

const initSchema = z.object({
  passcode: z.string().min(6, 'Passcode must be at least 6 characters').max(100),
});

authRouter.post('/initialize-system', rateLimitAuth(15, 60_000), async (req, res) => {
  try {
    const settings = await db.queryOne<{ sandbox_claimed: boolean }>(
      'SELECT sandbox_claimed FROM school_settings WHERE id = 1'
    );
    if (settings?.sandbox_claimed) {
      res.status(409).json({ error: 'System administrator access has already been initialized.' });
      return;
    }

    const parsed = initSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid passcode.' });
      return;
    }

    const envPasscode = process.env.ADMIN_BOOTSTRAP_PASSCODE?.trim();
    if (envPasscode && parsed.data.passcode !== envPasscode) {
      res.status(403).json({ error: 'Passcode does not match configured ADMIN_BOOTSTRAP_PASSCODE.' });
      return;
    }

    const passwordHash = hashPassword(parsed.data.passcode);

    const adminUser = await runInTransaction(async (tx) => {
      await tx.execute(
        `UPDATE users SET password_hash = $1, status = 'ACTIVE', updated_at = NOW() WHERE status = 'PENDING_CLAIM'`,
        [passwordHash]
      );
      await tx.execute(`UPDATE school_settings SET sandbox_claimed = TRUE, updated_at = NOW() WHERE id = 1`);
      const row = await tx.queryOne<{ id: number }>(`SELECT id FROM users WHERE username = 'admin'`);
      if (!row) {
        throw new Error('Default administrator record not found.');
      }
      return { id: Number(row.id) };
    });

    await writeAuditLog({
      actorUserId: adminUser.id,
      actorName: 'System Bootstrap',
      action: 'SYSTEM_INITIALIZED',
      entityType: 'school_settings',
      entityId: '1',
      newValue: 'Administrator and school portal accounts activated',
    });

    const session = await createSession(adminUser.id);
    const user = await loadUserWithPermissions(adminUser.id);
    res.json({
      message: 'Portal accounts initialized with your chosen passcode.',
      token: session.token,
      expiresAt: session.expiresAt,
      user,
    });
  } catch (err) {
    console.error('[Initialize System Error]', err);
    res.status(500).json({ error: 'Unable to initialize portal accounts.' });
  }
});

const registerApplicantSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(150),
  phone: z.string().trim().min(7).max(40),
  password: z.string().min(8, 'Password must be at least 8 characters').max(100),
});

authRouter.post('/register-applicant', rateLimitAuth(20, 60_000), async (req, res) => {
  const parsed = registerApplicantSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid registration fields.' });
    return;
  }

  const { fullName, email, phone, password } = parsed.data;
  const normalizedEmail = email.toLowerCase();

  try {
    const existing = await db.queryOne('SELECT id FROM users WHERE lower(email) = $1', [normalizedEmail]);
    if (existing) {
      res.status(409).json({ error: 'An account with this email already exists. Please sign in.' });
      return;
    }

    // CRITICAL IDENTITY RULE: Public registration ONLY grants APPLICANT role — never STUDENT!
    const userId = await runInTransaction(async (tx) => {
      const inserted = await tx.queryOne<{ id: number }>(
        `INSERT INTO users (email, full_name, phone, password_hash, email_verified, status, record_origin)
         VALUES ($1, $2, $3, $4, TRUE, 'ACTIVE', 'PRODUCTION') RETURNING id`,
        [normalizedEmail, fullName, phone, hashPassword(password)]
      );
      const uid = Number(inserted!.id);

      const applicantRole = await tx.queryOne<{ id: number }>(`SELECT id FROM roles WHERE code = 'APPLICANT'`);
      if (applicantRole) {
        await tx.execute('INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [
          uid,
          Number(applicantRole.id),
        ]);
      }

      await tx.execute(
        'INSERT INTO notifications (user_id, title, message, category) VALUES ($1, $2, $3, $4)',
        [
          uid,
          'Prospective Applicant Account Created',
          'Your admissions account is verified. You may now complete an application and track its status.',
          'ADMISSIONS',
        ]
      );
      return uid;
    });

    await writeAuditLog({
      actorUserId: userId,
      actorName: fullName,
      action: 'APPLICANT_REGISTERED',
      entityType: 'user',
      entityId: userId,
      newValue: normalizedEmail,
    });

    const session = await createSession(userId);
    const user = await loadUserWithPermissions(userId);
    res.status(201).json({ token: session.token, expiresAt: session.expiresAt, user });
  } catch (err) {
    console.error('[Register Applicant Error]', err);
    res.status(500).json({ error: 'Unable to create applicant account.' });
  }
});

const loginSchema = z.object({
  identifier: z.string().trim().min(2).max(150),
  password: z.string().min(1).max(120),
});

authRouter.post('/login', rateLimitAuth(25, 60_000), async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Email/Username and password are required.' });
    return;
  }

  try {
    const idVal = parsed.data.identifier.toLowerCase();
    const row = await db.queryOne<{
      id: number;
      full_name: string;
      password_hash: string | null;
      status: string;
    }>(
      `SELECT id, full_name, password_hash, status
       FROM users
       WHERE lower(email) = $1 OR lower(username) = $1`,
      [idVal]
    );

    if (!row) {
      res.status(401).json({ error: 'Invalid credentials.' });
      return;
    }

    if (row.status === 'PENDING_CLAIM') {
      res.status(403).json({
        error: 'Portal accounts have not been initialized yet. Use First-Run Setup on this screen to set your passcode.',
      });
      return;
    }

    if (row.status !== 'ACTIVE' || !verifyPassword(parsed.data.password, row.password_hash)) {
      res.status(401).json({ error: 'Invalid credentials.' });
      return;
    }

    const uid = Number(row.id);
    const session = await createSession(uid);
    const user = await loadUserWithPermissions(uid);
    await writeAuditLog({
      actorUserId: uid,
      actorName: row.full_name,
      action: 'USER_LOGIN',
      entityType: 'user',
      entityId: uid,
    });

    res.json({ token: session.token, expiresAt: session.expiresAt, user });
  } catch (err) {
    console.error('[Login Error]', err);
    res.status(500).json({ error: 'Unable to complete login.' });
  }
});

const studentPinSchema = z.object({
  admissionNumber: z.string().trim().min(4).max(40),
  pin: z.string().trim().min(4).max(20),
});

authRouter.post('/student-pin-login', rateLimitAuth(20, 60_000), async (req, res) => {
  const parsed = studentPinSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Admission Number and Activation PIN are required.' });
    return;
  }

  try {
    const admNo = parsed.data.admissionNumber.toUpperCase();
    const student = await db.queryOne<{
      id: number;
      user_id: number | null;
      admission_number: string;
      first_name: string;
      last_name: string;
      activation_pin_hash: string | null;
    }>("SELECT * FROM students WHERE upper(admission_number) = $1 AND academic_status = 'ACTIVE'", [admNo]);

    if (!student || !verifyPassword(parsed.data.pin, student.activation_pin_hash)) {
      res.status(401).json({ error: 'Invalid Admission Number or Activation PIN.' });
      return;
    }

    const resolvedUserId = await runInTransaction(async (tx) => {
      if (student.user_id) {
        const uid = Number(student.user_id);
        await tx.execute(`UPDATE users SET status = 'ACTIVE', updated_at = NOW() WHERE id = $1 AND status = 'PENDING_CLAIM'`, [
          uid,
        ]);
        return uid;
      }
      const fullName = `${student.first_name} ${student.last_name}`;
      const inserted = await tx.queryOne<{ id: number }>(
        `INSERT INTO users (username, full_name, password_hash, email_verified, status, record_origin)
         VALUES ($1, $2, NULL, TRUE, 'ACTIVE', 'PRODUCTION') RETURNING id`,
        [student.admission_number, fullName]
      );
      const uid = Number(inserted!.id);
      const studentRole = await tx.queryOne<{ id: number }>(`SELECT id FROM roles WHERE code = 'STUDENT'`);
      if (studentRole) {
        await tx.execute('INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [
          uid,
          Number(studentRole.id),
        ]);
      }
      await tx.execute('UPDATE students SET user_id = $1, activation_completed = TRUE, updated_at = NOW() WHERE id = $2', [
        uid,
        Number(student.id),
      ]);
      return uid;
    });

    await writeAuditLog({
      actorUserId: resolvedUserId,
      actorName: `${student.first_name} ${student.last_name}`,
      action: 'STUDENT_ACCOUNT_ACTIVATED_VIA_PIN',
      entityType: 'student',
      entityId: Number(student.id),
      newValue: student.admission_number,
    });

    const session = await createSession(resolvedUserId);
    const user = await loadUserWithPermissions(resolvedUserId);
    res.json({ token: session.token, expiresAt: session.expiresAt, user });
  } catch (err) {
    console.error('[Student PIN Login Error]', err);
    res.status(500).json({ error: 'Unable to verify student activation credentials.' });
  }
});

authRouter.post('/recover-request', rateLimitAuth(10, 60_000), async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!email) {
    res.status(400).json({ error: 'Email is required.' });
    return;
  }

  try {
    const user = await db.queryOne<{ id: number; full_name: string }>(
      'SELECT id, full_name FROM users WHERE lower(email) = $1',
      [email]
    );
    if (user) {
      const uid = Number(user.id);
      const rawReset = crypto.randomBytes(16).toString('hex');
      const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
      await db.execute(
        'INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, $3)',
        [uid, hashToken(rawReset), expiresAt]
      );
      await writeAuditLog({
        actorUserId: uid,
        actorName: user.full_name,
        action: 'PASSWORD_RECOVERY_REQUESTED',
        entityType: 'user',
        entityId: uid,
      });
    }
    res.json({
      message:
        'If a verified email matches our school records, recovery instructions have been dispatched. Students without email may request PIN reset from the Registry Office.',
    });
  } catch (err) {
    console.error('[Recovery Request Error]', err);
    res.status(500).json({ error: 'Unable to process recovery request.' });
  }
});

authRouter.get('/me', authenticateMiddleware, async (req: AuthenticatedRequest, res) => {
  try {
    const u = req.user!;
    const [notifications, student, guardian] = await Promise.all([
      db.query(
        'SELECT id, title, message, category, is_read, created_at FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 20',
        [u.id]
      ),
      db.queryOne('SELECT id, admission_number, first_name, last_name FROM students WHERE user_id = $1', [u.id]),
      db.queryOne('SELECT id FROM guardians WHERE user_id = $1', [u.id]),
    ]);

    res.json({
      user: u,
      notifications,
      hasStudentRecord: Boolean(student),
      hasGuardianRecord: Boolean(guardian),
      studentSummary: student || null,
    });
  } catch (err) {
    console.error('[Auth Me Error]', err);
    res.status(500).json({ error: 'Unable to load account profile.' });
  }
});

authRouter.post('/logout', authenticateMiddleware, async (req: AuthenticatedRequest, res) => {
  try {
    if (req.authToken) {
      await revokeSession(req.authToken);
    }
    res.json({ message: 'Signed out securely.' });
  } catch (err) {
    console.error('[Logout Error]', err);
    res.status(500).json({ error: 'Unable to revoke session.' });
  }
});
