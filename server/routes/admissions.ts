import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { z } from 'zod';
import { positiveIntId } from '../../shared/contracts.ts';
import { applicationDraftSchema, formatZodFieldErrors } from '../../shared/contracts.ts';
import { db, getSupabaseAdmin, runInTransaction, UPLOAD_DIR } from '../db/supabase.ts';
import { parsePositiveIntId, sendErrorResponse } from '../lib/errors.ts';
import {
  authenticateMiddleware,
  type AuthenticatedRequest,
  hashPassword,
  requirePermission,
  writeAuditLog,
} from '../lib/security.ts';
import { invoiceService } from '../services/payments/invoice-service.ts';

export const admissionsRouter = Router();

const ALLOWED_MIME_SIGNATURES: Record<string, (buf: Buffer) => boolean> = {
  'application/pdf': (buf) => buf.subarray(0, 4).toString('ascii') === '%PDF',
  'image/jpeg': (buf) => buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff,
  'image/png': (buf) => buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47,
};

async function enrichApplications(apps: Array<Record<string, unknown>>, includePayments: boolean) {
  if (apps.length === 0) return [];
  const ids = apps.map((a) => Number(a.id));

  const [docs, decisions, payments, invoices] = await Promise.all([
    db.query<Record<string, unknown>>(
      'SELECT id, application_id, document_type, original_filename, mime_type, size_bytes, created_at FROM admission_documents WHERE application_id = ANY($1::bigint[]) ORDER BY created_at DESC',
      [ids]
    ),
    db.query<Record<string, unknown>>(
      'SELECT id, application_id, decision, note, created_at FROM admission_decisions WHERE application_id = ANY($1::bigint[]) ORDER BY created_at DESC',
      [ids]
    ),
    includePayments
      ? db.query<Record<string, unknown>>(
          `SELECT pt.id, pt.application_id, pt.internal_ref, pt.rrr, pt.purpose_type, pt.amount::FLOAT8 as amount,
                  pt.status, pt.verified_at, pt.created_at,
                  rc.id as receipt_id, rc.receipt_number
           FROM payment_transactions pt
           LEFT JOIN LATERAL (
             SELECT r.id, r.receipt_number FROM receipts r
             WHERE r.transaction_id = pt.id OR r.internal_ref = pt.internal_ref
             ORDER BY r.issued_at DESC LIMIT 1
           ) rc ON TRUE
           WHERE pt.application_id = ANY($1::bigint[])
           ORDER BY pt.created_at DESC`,
          [ids]
        )
      : Promise.resolve([]),
    includePayments
      ? db.query<Record<string, unknown>>(
          `SELECT inv.id, inv.invoice_number, inv.applicant_id, inv.fee_category, inv.invoice_type,
                  inv.description, inv.total_amount::FLOAT8 as total_amount, inv.amount_paid::FLOAT8 as amount_paid,
                  inv.status, inv.issued_at, inv.due_at,
                  pa.internal_transaction_reference, pa.remita_rrr, pa.status as attempt_status, pa.rrr_expires_at,
                  rc.id as receipt_id, rc.receipt_number
           FROM invoices inv
           LEFT JOIN LATERAL (
             SELECT * FROM payment_attempts pa2 WHERE pa2.invoice_id = inv.id ORDER BY pa2.created_at DESC LIMIT 1
           ) pa ON TRUE
           LEFT JOIN LATERAL (
             SELECT id, receipt_number FROM receipts r2 WHERE r2.invoice_id = inv.id ORDER BY r2.issued_at DESC LIMIT 1
           ) rc ON TRUE
           WHERE inv.applicant_id = ANY($1::bigint[])
           ORDER BY inv.created_at DESC`,
          [ids]
        )
      : Promise.resolve([]),
  ]);

  const docMap = new Map<number, Array<Record<string, unknown>>>();
  const decMap = new Map<number, Array<Record<string, unknown>>>();
  const payMap = new Map<number, Array<Record<string, unknown>>>();
  const invMap = new Map<number, Array<Record<string, unknown>>>();

  for (const d of docs) {
    const aid = Number(d.application_id);
    if (!docMap.has(aid)) docMap.set(aid, []);
    docMap.get(aid)!.push(d);
  }
  for (const dec of decisions) {
    const aid = Number(dec.application_id);
    if (!decMap.has(aid)) decMap.set(aid, []);
    decMap.get(aid)!.push(dec);
  }
  for (const p of payments) {
    const aid = Number(p.application_id);
    if (!payMap.has(aid)) payMap.set(aid, []);
    payMap.get(aid)!.push(p);
  }
  for (const inv of invoices) {
    const aid = Number(inv.applicant_id);
    if (!invMap.has(aid)) invMap.set(aid, []);
    invMap.get(aid)!.push(inv);
  }

  return apps.map((app) => {
    const aid = Number(app.id);
    return {
      ...app,
      documents: docMap.get(aid) || [],
      decisions: decMap.get(aid) || [],
      ...(includePayments ? { payments: payMap.get(aid) || [], invoices: invMap.get(aid) || [] } : {}),
    };
  });
}

admissionsRouter.get('/my-applications', authenticateMiddleware, async (req: AuthenticatedRequest, res) => {
  try {
    const apps = await db.query<Record<string, unknown>>(
      `SELECT a.*, c.name as intended_class_name, ap.title as period_title,
              ap.application_fee::FLOAT8 as application_fee, ap.acceptance_fee::FLOAT8 as acceptance_fee
       FROM admission_applications a
       JOIN classes c ON c.id = a.intended_class_id
       JOIN admission_periods ap ON ap.id = a.admission_period_id
       WHERE a.applicant_user_id = $1
       ORDER BY a.created_at DESC`,
      [req.user!.id]
    );
    const enriched = await enrichApplications(apps, true);
    res.json({ applications: enriched });
  } catch (err) {
    console.error('[My Applications Error]', err);
    res.status(500).json({ error: 'Unable to fetch your admission applications.' });
  }
});

admissionsRouter.post('/applications', authenticateMiddleware, async (req: AuthenticatedRequest, res) => {
  const parsed = applicationDraftSchema.safeParse(req.body);
  if (!parsed.success) {
    const formatted = formatZodFieldErrors(parsed.error);
    res.status(400).json({ error: formatted.message, code: 'VALIDATION_ERROR', fields: formatted.fields });
    return;
  }
  const d = parsed.data;

  try {
    const period = await db.queryOne<{ id: number; is_open: boolean }>(
      'SELECT id, is_open FROM admission_periods WHERE id = $1',
      [d.admissionPeriodId]
    );
    if (!period || !period.is_open) {
      res.status(400).json({ error: 'Selected admission period is not open.' });
      return;
    }

    const ref = `ADM-${new Date().getFullYear()}-${crypto.randomInt(1000, 9999)}`;
    const inserted = await db.queryOne<{ id: number }>(
      `INSERT INTO admission_applications (
        application_ref, applicant_user_id, admission_period_id, intended_class_id,
        candidate_first_name, candidate_last_name, candidate_middle_name, date_of_birth, gender,
        previous_school, previous_class, home_address,
        guardian_name, guardian_relationship, guardian_email, guardian_phone, emergency_contact,
        academic_notes, status, record_origin
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, 'DRAFT', 'PRODUCTION')
      RETURNING id`,
      [
        ref,
        req.user!.id,
        d.admissionPeriodId,
        d.intendedClassId,
        d.candidateFirstName,
        d.candidateLastName,
        d.candidateMiddleName || null,
        d.dateOfBirth,
        d.gender,
        d.previousSchool,
        d.previousClass,
        d.homeAddress,
        d.guardianName,
        d.guardianRelationship,
        d.guardianEmail,
        d.guardianPhone,
        d.emergencyContact,
        d.academicNotes || null,
      ]
    );
    const id = Number(inserted!.id);

    await writeAuditLog({
      actorUserId: req.user!.id,
      actorName: req.user!.fullName,
      action: 'ADMISSION_DRAFT_CREATED',
      entityType: 'admission_application',
      entityId: id,
      newValue: ref,
    });

    res.status(201).json({ id, applicationRef: ref });
  } catch (err) {
    console.error('[Create Application Error]', err);
    res.status(500).json({ error: 'Unable to create admission application draft.' });
  }
});

const uploadDocSchema = z.object({
  documentType: z.enum([
    'Passport Photograph',
    'Birth Certificate',
    'Previous School Report',
    'Transfer Certificate',
    'Other Supporting Document',
  ]),
  filename: z.string().trim().min(1).max(160),
  mimeType: z.enum(['application/pdf', 'image/jpeg', 'image/png']),
  base64Content: z.string().min(10).max(8_000_000),
});

admissionsRouter.post('/applications/:id/documents', authenticateMiddleware, async (req: AuthenticatedRequest, res) => {
  const appId = Number(req.params.id);

  try {
    const appRow = await db.queryOne<{ id: number; applicant_user_id: number; status: string }>(
      'SELECT id, applicant_user_id, status FROM admission_applications WHERE id = $1',
      [appId]
    );

    if (!appRow || Number(appRow.applicant_user_id) !== req.user!.id) {
      res.status(404).json({ error: 'Application not found.' });
      return;
    }

    const parsed = uploadDocSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Unsupported document payload or file type. Accepted: PDF, JPEG, PNG.' });
      return;
    }

    const rawBase64 = parsed.data.base64Content.includes(',')
      ? parsed.data.base64Content.split(',')[1]
      : parsed.data.base64Content;
    const buf = Buffer.from(rawBase64, 'base64');

    if (buf.length === 0 || buf.length > 5 * 1024 * 1024) {
      res.status(400).json({ error: 'Uploaded file must be between 1 byte and 5 MB.' });
      return;
    }

    const validator = ALLOWED_MIME_SIGNATURES[parsed.data.mimeType];
    if (!validator || !validator(buf)) {
      res.status(400).json({ error: 'File contents do not match declared PDF/JPEG/PNG signature.' });
      return;
    }

    const ext = parsed.data.mimeType === 'application/pdf' ? 'pdf' : parsed.data.mimeType === 'image/png' ? 'png' : 'jpg';
    const storedName = `adm_${appId}_${crypto.randomUUID()}.${ext}`;

    let storageProvider: 'SUPABASE_STORAGE' | 'LOCAL_STAGING' = 'LOCAL_STAGING';
    const supabaseAdmin = getSupabaseAdmin();

    if (supabaseAdmin) {
      const { error: uploadError } = await supabaseAdmin.storage
        .from('admission-documents')
        .upload(storedName, buf, { contentType: parsed.data.mimeType, upsert: false });
      if (!uploadError) {
        storageProvider = 'SUPABASE_STORAGE';
      } else {
        console.warn('[Supabase Storage Fallback]', uploadError.message);
      }
    }

    if (storageProvider === 'LOCAL_STAGING') {
      const targetPath = path.resolve(UPLOAD_DIR, storedName);
      if (!targetPath.startsWith(UPLOAD_DIR + path.sep)) {
        res.status(400).json({ error: 'Invalid file destination.' });
        return;
      }
      fs.writeFileSync(targetPath, buf);
    }

    const docInserted = await db.queryOne<{ id: number }>(
      `INSERT INTO admission_documents (
        application_id, document_type, original_filename, stored_filename, storage_provider, mime_type, size_bytes, uploaded_by_user_id
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [
        appId,
        parsed.data.documentType,
        path.basename(parsed.data.filename),
        storedName,
        storageProvider,
        parsed.data.mimeType,
        buf.length,
        req.user!.id,
      ]
    );

    res.status(201).json({
      id: Number(docInserted!.id),
      documentType: parsed.data.documentType,
      originalFilename: path.basename(parsed.data.filename),
      sizeBytes: buf.length,
    });
  } catch (err) {
    console.error('[Upload Document Error]', err);
    res.status(500).json({ error: 'Unable to save supporting document.' });
  }
});

admissionsRouter.post('/applications/:id/submit', authenticateMiddleware, async (req: AuthenticatedRequest, res) => {
  const appId = Number(req.params.id);

  try {
    const appRow = await db.queryOne<{
      id: number;
      applicant_user_id: number;
      application_fee_paid: boolean;
      status: string;
    }>('SELECT id, applicant_user_id, application_fee_paid, status FROM admission_applications WHERE id = $1', [appId]);

    if (!appRow || Number(appRow.applicant_user_id) !== req.user!.id) {
      res.status(404).json({ error: 'Application not found.' });
      return;
    }

    const settings = await db.queryOne<{ allow_submit_before_fee: boolean }>(
      'SELECT allow_submit_before_fee FROM school_settings WHERE id = 1'
    );
    if (!appRow.application_fee_paid && !settings?.allow_submit_before_fee) {
      res.status(400).json({ error: 'Please complete and verify the Remita application fee payment before submitting.' });
      return;
    }

    await db.execute(
      `UPDATE admission_applications
       SET status = 'SUBMITTED', submitted_at = NOW(), updated_at = NOW()
       WHERE id = $1`,
      [appId]
    );

    await writeAuditLog({
      actorUserId: req.user!.id,
      actorName: req.user!.fullName,
      action: 'ADMISSION_SUBMITTED',
      entityType: 'admission_application',
      entityId: appId,
      previousValue: appRow.status,
      newValue: 'SUBMITTED',
    });

    res.json({ status: 'SUBMITTED', message: 'Application submitted to the Admissions Office.' });
  } catch (err) {
    console.error('[Submit Application Error]', err);
    res.status(500).json({ error: 'Unable to submit application.' });
  }
});

admissionsRouter.post('/applications/:id/respond-offer', authenticateMiddleware, async (req: AuthenticatedRequest, res) => {
  const appId = Number(req.params.id);
  const responseChoice = req.body?.response === 'DECLINE' ? 'DECLINE' : 'ACCEPT';

  try {
    const appRow = await db.queryOne<{ id: number; applicant_user_id: number; status: string }>(
      'SELECT id, applicant_user_id, status FROM admission_applications WHERE id = $1',
      [appId]
    );

    if (!appRow || Number(appRow.applicant_user_id) !== req.user!.id) {
      res.status(404).json({ error: 'Application not found.' });
      return;
    }
    if (appRow.status !== 'ACCEPTED') {
      res.status(400).json({ error: 'No active admission offer is awaiting your response.' });
      return;
    }

    const nextStatus = responseChoice === 'ACCEPT' ? 'ENROLMENT_PENDING' : 'REJECTED';
    await db.execute(
      `UPDATE admission_applications
       SET status = $1, offer_responded_at = NOW(), updated_at = NOW()
       WHERE id = $2`,
      [nextStatus, appId]
    );

    await writeAuditLog({
      actorUserId: req.user!.id,
      actorName: req.user!.fullName,
      action: 'ADMISSION_OFFER_RESPONSE',
      entityType: 'admission_application',
      entityId: appId,
      previousValue: appRow.status,
      newValue: nextStatus,
    });

    res.json({
      status: nextStatus,
      message:
        responseChoice === 'ACCEPT'
          ? 'Offer accepted! Proceed with acceptance fee & enrolment verification.'
          : 'Offer declined.',
    });
  } catch (err) {
    console.error('[Respond Offer Error]', err);
    res.status(500).json({ error: 'Unable to update offer response.' });
  }
});

admissionsRouter.get('/admin/list', authenticateMiddleware, requirePermission('admission.review'), async (req, res) => {
  const statusFilter = String(req.query.status || '').trim();
  try {
    const rows = await (statusFilter
      ? db.query<Record<string, unknown>>(
          `SELECT a.*, c.name as intended_class_name, ap.title as period_title,
                  ap.application_fee::FLOAT8 as application_fee, ap.acceptance_fee::FLOAT8 as acceptance_fee,
                  u.email as applicant_email
           FROM admission_applications a
           JOIN classes c ON c.id = a.intended_class_id
           JOIN admission_periods ap ON ap.id = a.admission_period_id
           JOIN users u ON u.id = a.applicant_user_id
           WHERE a.status = $1
           ORDER BY a.updated_at DESC`,
          [statusFilter]
        )
      : db.query<Record<string, unknown>>(
          `SELECT a.*, c.name as intended_class_name, ap.title as period_title,
                  ap.application_fee::FLOAT8 as application_fee, ap.acceptance_fee::FLOAT8 as acceptance_fee,
                  u.email as applicant_email
           FROM admission_applications a
           JOIN classes c ON c.id = a.intended_class_id
           JOIN admission_periods ap ON ap.id = a.admission_period_id
           JOIN users u ON u.id = a.applicant_user_id
           ORDER BY a.updated_at DESC`
        ));

    const [enriched, classArms] = await Promise.all([
      enrichApplications(rows, false),
      db.query(
        `SELECT ca.id AS class_arm_id, ca.arm_name, c.id AS class_id, c.name AS class_name, c.level_order
         FROM class_arms ca
         JOIN classes c ON c.id = ca.class_id
         ORDER BY c.level_order ASC, ca.arm_name ASC`
      ),
    ]);
    res.json({ applications: enriched, classArms });
  } catch (err) {
    console.error('[Admin Admissions List Error]', err);
    res.status(500).json({ error: 'Unable to fetch admissions queue.' });
  }
});

const decisionSchema = z.object({
  decision: z.enum(['UNDER_REVIEW', 'INFORMATION_REQUIRED', 'ACCEPTED', 'WAITLISTED', 'REJECTED']),
  note: z.string().trim().min(3).max(1000),
});

admissionsRouter.post(
  '/admin/:id/decision',
  authenticateMiddleware,
  requirePermission('admission.approve'),
  async (req: AuthenticatedRequest, res) => {
    const appId = Number(req.params.id);
    const parsed = decisionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Decision and explanatory note are required.' });
      return;
    }

    try {
      const appRow = await db.queryOne<{ id: number; applicant_user_id: number; status: string; application_ref: string }>(
        'SELECT id, applicant_user_id, status, application_ref FROM admission_applications WHERE id = $1',
        [appId]
      );
      if (!appRow) {
        res.status(404).json({ error: 'Application not found.' });
        return;
      }
      if (appRow.status === 'ENROLLED') {
        res.status(400).json({ error: 'Enrolled applications cannot have their admission decision overwritten.' });
        return;
      }

      await runInTransaction(async (tx) => {
        await tx.execute(
          `UPDATE admission_applications
           SET status = $1, offer_letter_notes = $2, updated_at = NOW()
           WHERE id = $3`,
          [parsed.data.decision, parsed.data.note, appId]
        );

        await tx.execute(
          'INSERT INTO admission_decisions (application_id, decision, note, decided_by_user_id) VALUES ($1, $2, $3, $4)',
          [appId, parsed.data.decision, parsed.data.note, req.user!.id]
        );

        await tx.execute('INSERT INTO notifications (user_id, title, message, category) VALUES ($1, $2, $3, $4)', [
          Number(appRow.applicant_user_id),
          `Admission Update (${appRow.application_ref})`,
          `Status updated to ${parsed.data.decision.replaceAll('_', ' ')}: ${parsed.data.note}`,
          'ADMISSIONS',
        ]);
      });

      await writeAuditLog({
        actorUserId: req.user!.id,
        actorName: req.user!.fullName,
        action: 'ADMISSION_DECISION_RECORDED',
        entityType: 'admission_application',
        entityId: appId,
        previousValue: appRow.status,
        newValue: parsed.data.decision,
        reason: parsed.data.note,
      });

      res.json({ status: parsed.data.decision });
    } catch (err) {
      console.error('[Admission Decision Error]', err);
      res.status(500).json({ error: 'Unable to record admission decision.' });
    }
  }
);

const enrolSchema = z.object({
  classArmId: positiveIntId,
  studentEmail: z.string().trim().email().optional().or(z.literal('')),
  activationPin: z.string().trim().min(4).max(12).optional(),
  requireAcceptanceFee: z.boolean().optional(),
});

admissionsRouter.post(
  '/admin/:id/enrol',
  authenticateMiddleware,
  requirePermission('admission.enrol'),
  async (req: AuthenticatedRequest, res) => {
    const appId = Number(req.params.id);
    const parsed = enrolSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Valid class arm selection is required for enrolment.' });
      return;
    }

    try {
      const safeAppId = parsePositiveIntId(req.params.id, 'application ID');
      const appRow = await db.queryOne<Record<string, unknown>>(
        `SELECT *, date_of_birth::TEXT as date_of_birth_iso FROM admission_applications WHERE id = $1`,
        [safeAppId]
      );

      if (!appRow) {
        res.status(404).json({ error: 'Application not found.' });
        return;
      }
      if (appRow.enrolled_student_id) {
        res.status(409).json({ error: 'Applicant has already been converted to a permanent student record.' });
        return;
      }
      if (!['ACCEPTED', 'ENROLMENT_PENDING'].includes(String(appRow.status))) {
        res.status(400).json({ error: 'Only ACCEPTED or ENROLMENT_PENDING applications may be enrolled.' });
        return;
      }
      if (parsed.data.requireAcceptanceFee && !appRow.acceptance_fee_paid) {
        res.status(400).json({ error: 'Acceptance fee verification is required before completing enrolment.' });
        return;
      }

      const activePeriod = await db.queryOne<{ id: number; session_id: number }>(
        'SELECT id, session_id FROM academic_periods WHERE is_active = TRUE LIMIT 1'
      );
      if (!activePeriod) {
        res.status(400).json({ error: 'No active academic period configured.' });
        return;
      }

      const pin = parsed.data.activationPin || String(crypto.randomInt(1000, 9999));

      const result = await runInTransaction(async (tx) => {
        const year = new Date().getFullYear();
        const seqRow = await tx.queryOne<{ cnt: number }>('SELECT COUNT(*)::INTEGER as cnt FROM students');
        const admNo = `LHC/${year}/${String(Number(seqRow?.cnt || 0) + 310).padStart(4, '0')}`;

        const studentRole = await tx.queryOne<{ id: number }>(`SELECT id FROM roles WHERE code = 'STUDENT'`);
        const fullName = `${String(appRow.candidate_first_name)} ${String(appRow.candidate_last_name)}`;
        const cleanEmail = parsed.data.studentEmail?.trim().toLowerCase() || null;

        if (cleanEmail) {
          const existingEmail = await tx.queryOne('SELECT id FROM users WHERE lower(email) = $1', [cleanEmail]);
          if (existingEmail) throw new Error('Provided student personal email is already in use.');
        }

        const insertedUser = await tx.queryOne<{ id: number }>(
          `INSERT INTO users (email, username, full_name, password_hash, email_verified, status, record_origin)
           VALUES ($1, $2, $3, NULL, TRUE, 'ACTIVE', 'PRODUCTION') RETURNING id`,
          [cleanEmail, admNo, fullName]
        );
        const studentUserId = Number(insertedUser!.id);
        if (studentRole) {
          await tx.execute('INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [
            studentUserId,
            Number(studentRole.id),
          ]);
        }

        const dobString = String(appRow.date_of_birth_iso || appRow.date_of_birth).slice(0, 10);
        const normalizedGender = String(appRow.gender) === 'Male' ? 'Male' : 'Female';

        const insertedStudent = await tx.queryOne<{ id: number }>(
          `INSERT INTO students (
            user_id, admission_number, first_name, last_name, middle_name, date_of_birth,
            gender, address, admission_date, academic_status, activation_pin_hash, activation_completed, record_origin
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CURRENT_DATE, 'ACTIVE', $9, FALSE, 'PRODUCTION')
          RETURNING id`,
          [
            studentUserId,
            admNo,
            String(appRow.candidate_first_name),
            String(appRow.candidate_last_name),
            appRow.candidate_middle_name ? String(appRow.candidate_middle_name) : null,
            dobString,
            normalizedGender,
            String(appRow.home_address),
            hashPassword(pin),
          ]
        );
        const studentId = Number(insertedStudent!.id);

        await tx.execute(
          `INSERT INTO student_enrollments (student_id, academic_period_id, class_arm_id, status)
           VALUES ($1, $2, $3, 'ENROLLED')`,
          [studentId, Number(activePeriod.id), parsed.data.classArmId]
        );

        const applicantUid = Number(appRow.applicant_user_id);
        const guardianRole = await tx.queryOne<{ id: number }>(`SELECT id FROM roles WHERE code = 'GUARDIAN'`);
        if (guardianRole) {
          await tx.execute('INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [
            applicantUid,
            Number(guardianRole.id),
          ]);
        }

        let guardianRow = await tx.queryOne<{ id: number }>('SELECT id FROM guardians WHERE user_id = $1', [applicantUid]);
        if (!guardianRow) {
          const gInserted = await tx.queryOne<{ id: number }>(
            `INSERT INTO guardians (user_id, address, record_origin) VALUES ($1, $2, 'PRODUCTION') RETURNING id`,
            [applicantUid, String(appRow.home_address)]
          );
          guardianRow = { id: Number(gInserted!.id) };
        }

        await tx.execute(
          `INSERT INTO student_guardians (student_id, guardian_id, relationship_type, is_primary, is_financial_contact, is_academic_contact, can_view_results, verified_by_school)
           VALUES ($1, $2, 'Parent One', TRUE, TRUE, TRUE, TRUE, TRUE)
           ON CONFLICT (student_id, guardian_id) DO NOTHING`,
          [studentId, Number(guardianRow.id)]
        );

        const armRow = await tx.queryOne<{ class_id: number }>('SELECT class_id FROM class_arms WHERE id = $1', [
          parsed.data.classArmId,
        ]);
        if (armRow) {
          const sched = await tx.query<Record<string, unknown>>(
            `SELECT fs.id as fee_schedule_id, fs.fee_category_id, fs.amount::FLOAT8 as amount,
                    fs.due_date::TEXT as due_date, fs.is_mandatory, fc.name as cat_name
             FROM fee_schedules fs
             JOIN fee_categories fc ON fc.id = fs.fee_category_id
             WHERE fs.class_id = $1 AND fs.academic_period_id = $2 AND fs.status = 'ACTIVE'`,
            [Number(armRow.class_id), Number(activePeriod.id)]
          );

          for (const s of sched) {
            const amt = Number(s.amount);
            await tx.execute(
              `INSERT INTO student_fee_obligations (
                student_id, fee_category_id, fee_schedule_id, academic_session_id, academic_period_id,
                description, original_amount, amount_due, discount_amount, adjustment_amount, amount_paid,
                due_date, is_mandatory, assigned_by_user_id, status
              ) VALUES ($1, $2, $3, $4, $5, $6, $7, $7, 0, 0, 0, $8, $9, $10, 'UNPAID')`,
              [
                studentId,
                Number(s.fee_category_id),
                Number(s.fee_schedule_id),
                Number(activePeriod.session_id),
                Number(activePeriod.id),
                `${String(s.cat_name)} (New Enrolment)`,
                amt,
                String(s.due_date),
                Boolean(s.is_mandatory ?? true),
                req.user!.id,
              ]
            );
          }
        }

        await tx.execute(
          `UPDATE admission_applications
           SET status = 'ENROLLED', enrolled_student_id = $1, updated_at = NOW()
           WHERE id = $2`,
          [studentId, safeAppId]
        );

        await tx.execute('INSERT INTO notifications (user_id, title, message, category) VALUES ($1, $2, $3, $4)', [
          applicantUid,
          'Enrolment Confirmed — Student Identity Issued',
          `${fullName} has been enrolled with Admission Number ${admNo}. Guardian access and Student Activation PIN (${pin}) are now active.`,
          'ENROLMENT',
        ]);

        return { studentId, admissionNumber: admNo, activationPin: pin };
      });

      try {
        await invoiceService.ensureStudentInvoices(result.studentId);
      } catch (invErr) {
        console.warn('[Enrolment Invoice Generation Note]', invErr);
      }

      await writeAuditLog({
        actorUserId: req.user!.id,
        actorName: req.user!.fullName,
        action: 'APPLICANT_ENROLLED_TO_STUDENT',
        entityType: 'student',
        entityId: result.studentId,
        previousValue: String(appRow.application_ref),
        newValue: `${result.admissionNumber} (ClassArm:${parsed.data.classArmId})`,
      });

      res.status(201).json(result);
    } catch (err) {
      sendErrorResponse(res, err, req.requestId);
    }
  }
);
