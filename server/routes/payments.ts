import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { z } from 'zod';
import { db, getSupabaseAdmin, UPLOAD_DIR } from '../db/supabase.ts';
import {
  authenticateMiddleware,
  type AuthenticatedRequest,
  createSignedDownloadToken,
  verifySignedDownloadToken,
  writeAuditLog,
} from '../lib/security.ts';
import { centralPaymentService } from '../services/payments/payment-service.ts';
import {
  generateAdmissionFormPdf,
  generateInvoicePdf,
  generateReceiptPdf,
  generateReportCardPdf,
} from '../services/pdf/generator.ts';

export const paymentsRouter = Router();

async function canAccessStudent(
  userId: number,
  roles: string[],
  permissions: string[],
  studentId: number,
  requireFinancial = false
): Promise<boolean> {
  if (
    roles.includes('SUPER_ADMIN') ||
    permissions.includes('payment.read') ||
    permissions.includes('student.read')
  ) {
    return true;
  }
  const ownStudent = await db.queryOne('SELECT id FROM students WHERE id = $1 AND user_id = $2', [
    studentId,
    userId,
  ]);
  if (ownStudent) return true;

  const guardian = await db.queryOne<{ is_financial_contact: boolean }>(
    `SELECT sg.is_financial_contact FROM student_guardians sg
     JOIN guardians g ON g.id = sg.guardian_id
     WHERE sg.student_id = $1 AND g.user_id = $2 AND sg.verified_by_school = TRUE`,
    [studentId, userId]
  );

  if (!guardian) return false;
  return requireFinancial ? Boolean(guardian.is_financial_contact) : true;
}

async function canAccessApplication(
  userId: number,
  roles: string[],
  permissions: string[],
  applicationId: number
): Promise<boolean> {
  if (
    roles.includes('SUPER_ADMIN') ||
    permissions.includes('payment.read') ||
    permissions.includes('admission.review')
  ) {
    return true;
  }
  const appRow = await db.queryOne<{ applicant_user_id: number }>(
    'SELECT applicant_user_id FROM admission_applications WHERE id = $1',
    [applicationId]
  );
  return Boolean(appRow && Number(appRow.applicant_user_id) === userId);
}

paymentsRouter.get(
  '/config-status',
  authenticateMiddleware,
  async (_req: AuthenticatedRequest, res) => {
    try {
      const status = await centralPaymentService.getSafeGatewayConfigStatus();
      res.json(status);
    } catch (err) {
      console.error('[Payment Config Status Error]', err);
      res.status(500).json({ error: 'Unable to determine payment gateway configuration status.' });
    }
  }
);

paymentsRouter.get('/invoices', authenticateMiddleware, async (req: AuthenticatedRequest, res) => {
  const user = req.user!;
  const isStaff =
    user.roles.includes('SUPER_ADMIN') ||
    user.permissions.includes('payment.read');

  try {
    const rows = isStaff
      ? await db.query<Record<string, unknown>>(
          `SELECT inv.*, inv.subtotal::FLOAT8 as subtotal, inv.discount::FLOAT8 as discount,
                  inv.adjustment_amount::FLOAT8 as adjustment_amount, inv.total_amount::FLOAT8 as total_amount,
                  inv.amount_paid::FLOAT8 as amount_paid,
                  pa.id as attempt_id, pa.internal_transaction_reference, pa.remita_rrr,
                  pa.status as attempt_status, pa.checkout_mode, pa.rrr_expires_at,
                  rc.id as receipt_id, rc.receipt_number
           FROM invoices inv
           LEFT JOIN LATERAL (
             SELECT * FROM payment_attempts pa2 WHERE pa2.invoice_id = inv.id ORDER BY pa2.created_at DESC LIMIT 1
           ) pa ON TRUE
           LEFT JOIN LATERAL (
             SELECT id, receipt_number FROM receipts r2 WHERE r2.invoice_id = inv.id ORDER BY r2.created_at DESC LIMIT 1
           ) rc ON TRUE
           ORDER BY inv.created_at DESC LIMIT 100`
        )
      : await db.query<Record<string, unknown>>(
          `SELECT inv.*, inv.subtotal::FLOAT8 as subtotal, inv.discount::FLOAT8 as discount,
                  inv.adjustment_amount::FLOAT8 as adjustment_amount, inv.total_amount::FLOAT8 as total_amount,
                  inv.amount_paid::FLOAT8 as amount_paid,
                  pa.id as attempt_id, pa.internal_transaction_reference, pa.remita_rrr,
                  pa.status as attempt_status, pa.checkout_mode, pa.rrr_expires_at,
                  rc.id as receipt_id, rc.receipt_number
           FROM invoices inv
           LEFT JOIN LATERAL (
             SELECT * FROM payment_attempts pa2 WHERE pa2.invoice_id = inv.id ORDER BY pa2.created_at DESC LIMIT 1
           ) pa ON TRUE
           LEFT JOIN LATERAL (
             SELECT id, receipt_number FROM receipts r2 WHERE r2.invoice_id = inv.id ORDER BY r2.created_at DESC LIMIT 1
           ) rc ON TRUE
           WHERE inv.payer_user_id = $1
              OR inv.applicant_id IN (SELECT id FROM admission_applications WHERE applicant_user_id = $1)
              OR inv.student_id IN (
                SELECT s.id FROM students s WHERE s.user_id = $1
                UNION
                SELECT sg.student_id FROM student_guardians sg
                JOIN guardians g ON g.id = sg.guardian_id
                WHERE g.user_id = $1 AND sg.verified_by_school = TRUE
              )
           ORDER BY inv.created_at DESC`,
          [user.id]
        );
    res.json({ invoices: rows });
  } catch (err) {
    console.error('[List Invoices Error]', err);
    res.status(500).json({ error: 'Unable to retrieve invoices.' });
  }
});

const createInvoiceSchema = z.object({
  purposeType: z.enum(['STUDENT_FEE', 'ADMISSION_FEE', 'ACCEPTANCE_FEE']),
  obligationId: z.number().int().positive().optional(),
  applicationId: z.number().int().positive().optional(),
});

paymentsRouter.post('/invoices', authenticateMiddleware, async (req: AuthenticatedRequest, res) => {
  const parsed = createInvoiceSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid invoice creation request.' });
    return;
  }
  const user = req.user!;
  const d = parsed.data;

  try {
    if (d.purposeType === 'STUDENT_FEE') {
      if (!d.obligationId) {
        res.status(400).json({ error: 'Obligation ID is required.' });
        return;
      }
      const ob = await db.queryOne<{ student_id: number }>(
        'SELECT student_id FROM student_fee_obligations WHERE id = $1',
        [d.obligationId]
      );
      if (
        !ob ||
        !(await canAccessStudent(user.id, user.roles, user.permissions, Number(ob.student_id), true))
      ) {
        res.status(403).json({ error: 'You are not authorised to generate an invoice for this student.' });
        return;
      }
    } else {
      if (!d.applicationId) {
        res.status(400).json({ error: 'Application ID is required.' });
        return;
      }
      if (!(await canAccessApplication(user.id, user.roles, user.permissions, d.applicationId))) {
        res.status(403).json({ error: 'You are not authorised to generate an invoice for this application.' });
        return;
      }
    }

    const invoice = await centralPaymentService.createOrGetInvoice({
      purposeType: d.purposeType,
      obligationId: d.obligationId,
      applicationId: d.applicationId,
      actorUserId: user.id,
    });
    res.status(201).json({ invoice });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to generate invoice.' });
  }
});

const initiateSchema = z.object({
  invoiceId: z.number().int().positive().optional(),
  purposeType: z.enum(['STUDENT_FEE', 'ADMISSION_FEE', 'ACCEPTANCE_FEE']).optional(),
  obligationId: z.number().int().positive().optional(),
  applicationId: z.number().int().positive().optional(),
  requestedAmount: z.number().positive().optional(),
});

paymentsRouter.post('/initiate', authenticateMiddleware, async (req: AuthenticatedRequest, res) => {
  const parsed = initiateSchema.safeParse(req.body);
  if (!parsed.success || (!parsed.data.invoiceId && !parsed.data.purposeType)) {
    res.status(400).json({ error: 'Invalid payment initiation request.' });
    return;
  }

  const user = req.user!;
  const d = parsed.data;

  try {
    if (d.invoiceId) {
      const inv = await db.queryOne<{
        student_id: number | null;
        applicant_id: number | null;
        payer_user_id: number | null;
      }>('SELECT student_id, applicant_id, payer_user_id FROM invoices WHERE id = $1', [d.invoiceId]);
      if (!inv) {
        res.status(404).json({ error: 'Invoice not found.' });
        return;
      }
      let allowed = false;
      if (inv.student_id !== null) {
        allowed = await canAccessStudent(user.id, user.roles, user.permissions, Number(inv.student_id), true);
      } else if (inv.applicant_id !== null) {
        allowed = await canAccessApplication(user.id, user.roles, user.permissions, Number(inv.applicant_id));
      } else if (inv.payer_user_id !== null) {
        allowed = Number(inv.payer_user_id) === user.id;
      }
      if (!allowed) {
        res.status(403).json({ error: 'You are not authorised to pay this invoice.' });
        return;
      }
    } else if (d.purposeType === 'STUDENT_FEE') {
      if (!d.obligationId) {
        res.status(400).json({ error: 'Obligation ID is required.' });
        return;
      }
      const ob = await db.queryOne<{ student_id: number }>(
        'SELECT student_id FROM student_fee_obligations WHERE id = $1',
        [d.obligationId]
      );
      if (
        !ob ||
        !(await canAccessStudent(user.id, user.roles, user.permissions, Number(ob.student_id), true))
      ) {
        res.status(403).json({ error: 'You are not authorised to pay fees for this student.' });
        return;
      }
    } else {
      if (!d.applicationId) {
        res.status(400).json({ error: 'Application ID is required.' });
        return;
      }
      const appRow = await db.queryOne<{ applicant_user_id: number }>(
        'SELECT applicant_user_id FROM admission_applications WHERE id = $1',
        [d.applicationId]
      );
      if (!appRow || Number(appRow.applicant_user_id) !== user.id) {
        res.status(403).json({ error: 'You are not authorised to initiate payment for this application.' });
        return;
      }
    }

    const result = await centralPaymentService.initiatePayment({
      invoiceId: d.invoiceId,
      purposeType: d.purposeType,
      obligationId: d.obligationId,
      applicationId: d.applicationId,
      initiatedByUserId: user.id,
      payerName: user.fullName,
      payerEmail: user.email || 'noreply@lagosheritage.edu.ng',
      payerPhone: user.phone || '+2348000000000',
      requestedAmount: d.requestedAmount,
    });
    res.status(201).json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to initiate payment.' });
  }
});

const verifySchema = z.object({
  rrr: z.string().trim().min(4).max(40).optional(),
  internalRef: z.string().trim().min(4).max(80).optional(),
  simulateOutcome: z.enum(['SUCCESS', 'FAILED', 'PENDING']).optional(),
});

paymentsRouter.post('/verify', authenticateMiddleware, async (req: AuthenticatedRequest, res) => {
  const normalizedBody = {
    rrr: req.body?.rrr,
    internalRef: req.body?.internalRef || req.body?.internal_transaction_reference,
    simulateOutcome: req.body?.simulateOutcome,
  };
  const parsed = verifySchema.safeParse(normalizedBody);
  if (!parsed.success || (!parsed.data.rrr && !parsed.data.internalRef)) {
    res.status(400).json({ error: 'RRR or Internal Transaction Reference is required for verification.' });
    return;
  }

  try {
    const attemptLookup = await (parsed.data.internalRef
      ? db.queryOne<{
          initiated_by_user_id: number | null;
          student_id: number | null;
          applicant_id: number | null;
          payer_user_id: number | null;
        }>(
          `SELECT pa.initiated_by_user_id, inv.student_id, inv.applicant_id, inv.payer_user_id
           FROM payment_attempts pa
           JOIN invoices inv ON inv.id = pa.invoice_id
           WHERE pa.internal_transaction_reference = $1
           LIMIT 1`,
          [parsed.data.internalRef]
        )
      : db.queryOne<{
          initiated_by_user_id: number | null;
          student_id: number | null;
          applicant_id: number | null;
          payer_user_id: number | null;
        }>(
          `SELECT pa.initiated_by_user_id, inv.student_id, inv.applicant_id, inv.payer_user_id
           FROM payment_attempts pa
           JOIN invoices inv ON inv.id = pa.invoice_id
           WHERE pa.remita_rrr = $1
           ORDER BY pa.created_at DESC
           LIMIT 1`,
          [parsed.data.rrr ?? '']
        ));

    const fallbackTx = !attemptLookup
      ? await (parsed.data.rrr
          ? db.queryOne<{
              initiated_by_user_id: number;
              student_id: number | null;
              application_id: number | null;
            }>(
              'SELECT initiated_by_user_id, student_id, application_id FROM payment_transactions WHERE rrr = $1',
              [parsed.data.rrr]
            )
          : db.queryOne<{
              initiated_by_user_id: number;
              student_id: number | null;
              application_id: number | null;
            }>(
              'SELECT initiated_by_user_id, student_id, application_id FROM payment_transactions WHERE internal_ref = $1',
              [parsed.data.internalRef ?? '']
            ))
      : null;

    if (!attemptLookup && !fallbackTx) {
      res.status(404).json({ error: 'Transaction not found.' });
      return;
    }

    const user = req.user!;
    const initUid = attemptLookup ? attemptLookup.initiated_by_user_id : fallbackTx!.initiated_by_user_id;
    const studentId = attemptLookup ? attemptLookup.student_id : fallbackTx!.student_id;
    const applicantId = attemptLookup ? attemptLookup.applicant_id : fallbackTx!.application_id;
    const payerUid = attemptLookup ? attemptLookup.payer_user_id : initUid;

    const isOwner =
      (initUid !== null && Number(initUid) === user.id) ||
      (payerUid !== null && Number(payerUid) === user.id) ||
      (studentId !== null && (await canAccessStudent(user.id, user.roles, user.permissions, Number(studentId)))) ||
      (applicantId !== null && (await canAccessApplication(user.id, user.roles, user.permissions, Number(applicantId))));

    if (
      !isOwner &&
      !user.permissions.includes('payment.reconcile') &&
      !user.roles.includes('SUPER_ADMIN')
    ) {
      res.status(403).json({ error: 'You are not authorised to verify this transaction.' });
      return;
    }

    const outcome = await centralPaymentService.verifyPayment({
      rrr: parsed.data.rrr,
      internalRef: parsed.data.internalRef,
      actorUserId: user.id,
      actorName: user.fullName,
      simulateOutcome: parsed.data.simulateOutcome,
    });
    res.json(outcome);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Verification failed.';
    if (msg.includes('SIMULATION_FORBIDDEN')) {
      res.status(403).json({ error: msg });
      return;
    }
    res.status(400).json({ error: msg });
  }
});

paymentsRouter.get('/status/:ref', authenticateMiddleware, async (req: AuthenticatedRequest, res) => {
  const ref = String(req.params.ref || '').trim();
  if (!ref) {
    res.status(400).json({ error: 'Reference is required.' });
    return;
  }
  try {
    const row = await db.queryOne<Record<string, unknown>>(
      `SELECT pa.id as attempt_id, pa.internal_transaction_reference, pa.remita_rrr,
              pa.expected_amount::FLOAT8 as expected_amount, pa.status as attempt_status,
              pa.checkout_mode, pa.gateway_status_code, pa.failure_reason, pa.initiated_at, pa.last_checked_at, pa.verified_at,
              inv.id as invoice_id, inv.invoice_number, inv.fee_category, inv.invoice_type, inv.description,
              inv.total_amount::FLOAT8 as total_amount, inv.amount_paid::FLOAT8 as amount_paid, inv.status as invoice_status,
              inv.student_id, inv.applicant_id, inv.payer_user_id, pa.initiated_by_user_id,
              rc.id as receipt_id, rc.receipt_number
       FROM payment_attempts pa
       JOIN invoices inv ON inv.id = pa.invoice_id
       LEFT JOIN verified_payments vp ON vp.payment_attempt_id = pa.id
       LEFT JOIN receipts rc ON rc.verified_payment_id = vp.id
       WHERE pa.internal_transaction_reference = $1 OR pa.remita_rrr = $1 OR inv.invoice_number = $1
       ORDER BY pa.created_at DESC
       LIMIT 1`,
      [ref]
    );
    if (!row) {
      res.status(404).json({ error: 'Payment reference not found.' });
      return;
    }
    const user = req.user!;
    const allowed =
      user.roles.includes('SUPER_ADMIN') ||
      user.permissions.includes('payment.read') ||
      Number(row.initiated_by_user_id) === user.id ||
      Number(row.payer_user_id) === user.id ||
      (row.student_id !== null && (await canAccessStudent(user.id, user.roles, user.permissions, Number(row.student_id)))) ||
      (row.applicant_id !== null && (await canAccessApplication(user.id, user.roles, user.permissions, Number(row.applicant_id))));

    if (!allowed) {
      res.status(403).json({ error: 'You are not authorised to view this payment status.' });
      return;
    }
    res.json({ record: row });
  } catch (err) {
    console.error('[Payment Status Lookup Error]', err);
    res.status(500).json({ error: 'Unable to fetch payment status.' });
  }
});

async function receiveRemitaWebhook(req: { body: unknown; headers: Record<string, string | string[] | undefined> }, res: { status: (code: number) => { json: (body: unknown) => void }; json: (body: unknown) => void }) {
  try {
    const payload = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const outcome = await centralPaymentService.handleRemitaWebhook({
      payload,
      headers: req.headers,
    });
    res.json({ ok: true, ...outcome });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Callback verification error.';
    if (msg.toLowerCase().includes('signature') || msg.toLowerCase().includes('webhook secret') || msg.includes('SIMULATION_FORBIDDEN')) {
      res.status(401).json({ error: msg });
      return;
    }
    res.status(400).json({ error: msg });
  }
}

paymentsRouter.post('/webhooks/remita', async (req, res) => {
  await receiveRemitaWebhook(req, res);
});

paymentsRouter.post('/remita/webhook', async (req, res) => {
  await receiveRemitaWebhook(req, res);
});

const signedSchema = z.object({
  resourceType: z.enum(['REPORT_CARD', 'RECEIPT', 'INVOICE', 'ADMISSION_FORM', 'ADMISSION_DOC']),
  resourceId: z.number().int().positive(),
});

paymentsRouter.post('/signed-downloads', authenticateMiddleware, async (req: AuthenticatedRequest, res) => {
  const parsed = signedSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid document request.' });
    return;
  }
  const { resourceType, resourceId } = parsed.data;
  const user = req.user!;

  try {
    if (resourceType === 'REPORT_CARD') {
      const row = await db.queryOne<{ student_id: number; status: string }>(
        'SELECT student_id, status FROM results WHERE id = $1',
        [resourceId]
      );
      if (!row || !['PUBLISHED', 'LOCKED'].includes(row.status)) {
        res.status(404).json({ error: 'Published report card not found.' });
        return;
      }
      if (!(await canAccessStudent(user.id, user.roles, user.permissions, Number(row.student_id)))) {
        res.status(403).json({ error: 'Unauthorised report card download attempt.' });
        return;
      }
    } else if (resourceType === 'INVOICE') {
      const inv = await db.queryOne<{
        student_id: number | null;
        applicant_id: number | null;
        payer_user_id: number | null;
      }>('SELECT student_id, applicant_id, payer_user_id FROM invoices WHERE id = $1', [resourceId]);
      if (!inv) {
        res.status(404).json({ error: 'Invoice not found.' });
        return;
      }
      const ok =
        user.roles.includes('SUPER_ADMIN') ||
        user.permissions.includes('payment.read') ||
        (inv.payer_user_id !== null && Number(inv.payer_user_id) === user.id) ||
        (inv.student_id !== null && (await canAccessStudent(user.id, user.roles, user.permissions, Number(inv.student_id)))) ||
        (inv.applicant_id !== null && (await canAccessApplication(user.id, user.roles, user.permissions, Number(inv.applicant_id))));
      if (!ok) {
        res.status(403).json({ error: 'Unauthorised invoice download attempt.' });
        return;
      }
    } else if (resourceType === 'RECEIPT') {
      const rc = await db.queryOne<{
        student_id: number | null;
        applicant_id: number | null;
        initiated_by_user_id: number | null;
        payer_user_id: number | null;
      }>(
        `SELECT rc.student_id, rc.applicant_id, pt.initiated_by_user_id, inv.payer_user_id
         FROM receipts rc
         LEFT JOIN payment_transactions pt ON pt.id = rc.transaction_id
         LEFT JOIN invoices inv ON inv.id = rc.invoice_id
         WHERE rc.id = $1`,
        [resourceId]
      );
      if (!rc) {
        res.status(404).json({ error: 'Receipt not found.' });
        return;
      }
      const ok =
        user.roles.includes('SUPER_ADMIN') ||
        user.permissions.includes('payment.read') ||
        (rc.initiated_by_user_id !== null && Number(rc.initiated_by_user_id) === user.id) ||
        (rc.payer_user_id !== null && Number(rc.payer_user_id) === user.id) ||
        (rc.student_id !== null && (await canAccessStudent(user.id, user.roles, user.permissions, Number(rc.student_id)))) ||
        (rc.applicant_id !== null && (await canAccessApplication(user.id, user.roles, user.permissions, Number(rc.applicant_id))));
      if (!ok) {
        res.status(403).json({ error: 'Unauthorised receipt download attempt.' });
        return;
      }
    } else if (resourceType === 'ADMISSION_FORM') {
      const appRow = await db.queryOne<{ applicant_user_id: number; application_fee_paid: boolean }>(
        'SELECT applicant_user_id, application_fee_paid FROM admission_applications WHERE id = $1',
        [resourceId]
      );
      if (!appRow) {
        res.status(404).json({ error: 'Application not found.' });
        return;
      }
      const isOfficer = user.roles.includes('SUPER_ADMIN') || user.permissions.includes('admission.review');
      if (Number(appRow.applicant_user_id) !== user.id && !isOfficer) {
        res.status(403).json({ error: 'Unauthorised admission form download attempt.' });
        return;
      }
      if (!appRow.application_fee_paid) {
        res.status(403).json({ error: 'Application fee payment must be verified before downloading the admission form.' });
        return;
      }
      await db.execute(
        `UPDATE admission_applications
         SET form_download_count = form_download_count + 1, last_form_downloaded_at = NOW()
         WHERE id = $1`,
        [resourceId]
      );
    } else if (resourceType === 'ADMISSION_DOC') {
      const docRow = await db.queryOne<{ applicant_user_id: number }>(
        `SELECT a.applicant_user_id FROM admission_documents ad
         JOIN admission_applications a ON a.id = ad.application_id WHERE ad.id = $1`,
        [resourceId]
      );
      const isOfficer = user.roles.includes('SUPER_ADMIN') || user.permissions.includes('admission.review');
      if (!docRow || (Number(docRow.applicant_user_id) !== user.id && !isOfficer)) {
        res.status(403).json({ error: 'Unauthorised private document access.' });
        return;
      }
    }

    await writeAuditLog({
      actorUserId: user.id,
      actorName: user.fullName,
      action: 'SIGNED_DOCUMENT_TOKEN_ISSUED',
      entityType: resourceType,
      entityId: resourceId,
    });

    const token = createSignedDownloadToken({ userId: user.id, resourceType, resourceId });
    res.json({ downloadUrl: `/api/payments/downloads?token=${encodeURIComponent(token)}` });
  } catch (err) {
    console.error('[Signed Download Issue Error]', err);
    res.status(500).json({ error: 'Unable to authorize document download.' });
  }
});

paymentsRouter.get('/downloads', async (req, res) => {
  const token = String(req.query.token || '');
  const payload = verifySignedDownloadToken(token);
  if (!payload) {
    res.status(403).json({ error: 'Signed download URL is invalid or expired.' });
    return;
  }

  try {
    if (payload.resourceType === 'REPORT_CARD') {
      const pdf = await generateReportCardPdf(Number(payload.resourceId));
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="report-card-${payload.resourceId}.pdf"`);
      res.send(pdf);
      return;
    }
    if (payload.resourceType === 'INVOICE') {
      const pdf = await generateInvoicePdf(Number(payload.resourceId));
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="school-invoice-${payload.resourceId}.pdf"`);
      res.send(pdf);
      return;
    }
    if (payload.resourceType === 'RECEIPT') {
      const pdf = await generateReceiptPdf(Number(payload.resourceId));
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="official-receipt-${payload.resourceId}.pdf"`);
      res.send(pdf);
      return;
    }
    if (payload.resourceType === 'ADMISSION_FORM') {
      const pdf = await generateAdmissionFormPdf(Number(payload.resourceId));
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="admission-form-${payload.resourceId}.pdf"`);
      res.send(pdf);
      return;
    }
    if (payload.resourceType === 'ADMISSION_DOC') {
      const docRow = await db.queryOne<{
        stored_filename: string;
        storage_provider: string;
        original_filename: string;
        mime_type: string;
      }>('SELECT stored_filename, storage_provider, original_filename, mime_type FROM admission_documents WHERE id = $1', [
        Number(payload.resourceId),
      ]);
      if (!docRow) {
        res.status(404).json({ error: 'Document not found.' });
        return;
      }

      const safeFilename = docRow.original_filename.replace(/"/g, '');
      res.setHeader('Content-Type', docRow.mime_type);
      res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}"`);

      if (docRow.storage_provider === 'SUPABASE_STORAGE') {
        const supabaseAdmin = getSupabaseAdmin();
        if (!supabaseAdmin) {
          res.status(503).json({ error: 'Supabase Storage client is not configured.' });
          return;
        }
        const { data, error } = await supabaseAdmin.storage.from('admission-documents').download(docRow.stored_filename);
        if (error || !data) {
          res.status(404).json({ error: 'Stored document not found in Supabase Storage.' });
          return;
        }
        const arrayBuf = await data.arrayBuffer();
        res.send(Buffer.from(arrayBuf));
        return;
      }

      const filePath = path.resolve(UPLOAD_DIR, docRow.stored_filename);
      if (!filePath.startsWith(UPLOAD_DIR + path.sep) || !fs.existsSync(filePath)) {
        res.status(404).json({ error: 'Stored file missing.' });
        return;
      }
      res.sendFile(filePath);
      return;
    }
    res.status(400).json({ error: 'Unknown resource type.' });
  } catch (err) {
    console.error('[Download Stream Error]', err);
    res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to stream document.' });
  }
});
