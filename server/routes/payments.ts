import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { z } from 'zod';
import {
  assignFeeChargeSchema,
  formatZodFieldErrors,
  invoiceAdjustmentSchema,
  manualBankPaymentSchema,
  positiveIntId,
} from '../../shared/contracts.ts';
import { db, getSupabaseAdmin, UPLOAD_DIR } from '../db/supabase.ts';
import {
  canAccessApplication,
  canAccessStudent,
  canDownloadTimetable,
  hasFinancialPrivilege,
} from '../lib/authorization.ts';
import { AppError, sendErrorResponse } from '../lib/errors.ts';
import {
  authenticateMiddleware,
  type AuthenticatedRequest,
  createSignedDownloadToken,
  verifySignedDownloadToken,
  writeAuditLog,
} from '../lib/security.ts';
import { remitaAdapter } from '../providers/remita/remita-adapter.ts';
import { RemitaGatewayError } from '../providers/remita/remita-errors.ts';
import { invoiceService } from '../services/payments/invoice-service.ts';
import { paymentReconciliationService } from '../services/payments/payment-reconciliation.ts';
import { centralPaymentService } from '../services/payments/payment-service.ts';
import {
  generateAdmissionFormPdf,
  generateInvoicePdf,
  generateReceiptPdf,
  generateReportCardPdf,
  generateTimetablePdf,
} from '../services/pdf/generator.ts';

export const paymentsRouter = Router();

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
             SELECT id, receipt_number FROM receipts r2 WHERE r2.invoice_id = inv.id ORDER BY r2.issued_at DESC LIMIT 1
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
             SELECT id, receipt_number FROM receipts r2 WHERE r2.invoice_id = inv.id ORDER BY r2.issued_at DESC LIMIT 1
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
  obligationId: positiveIntId.optional(),
  applicationId: positiveIntId.optional(),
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
        !(await canAccessStudent(user, Number(ob.student_id), { requireFinancial: true }))
      ) {
        res.status(403).json({ error: 'You are not authorised to generate an invoice for this student.' });
        return;
      }
    } else {
      if (!d.applicationId) {
        res.status(400).json({ error: 'Application ID is required.' });
        return;
      }
      if (!(await canAccessApplication(user, d.applicationId, { requireFinancial: true }))) {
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
  invoiceId: positiveIntId.optional(),
  purposeType: z.enum(['STUDENT_FEE', 'ADMISSION_FEE', 'ACCEPTANCE_FEE']).optional(),
  obligationId: positiveIntId.optional(),
  applicationId: positiveIntId.optional(),
  requestedAmount: z.coerce.number().positive().optional(),
  payerPhone: z.string().trim().max(40).optional(),
});

async function handleInitiatePayment(req: AuthenticatedRequest, res: import('express').Response) {
  const parsed = initiateSchema.safeParse(req.body);
  if (!parsed.success || (!parsed.data.invoiceId && !parsed.data.purposeType)) {
    const formatted = !parsed.success ? formatZodFieldErrors(parsed.error) : null;
    res.status(400).json({
      error: formatted?.message || 'Invalid payment initiation request.',
      code: 'VALIDATION_ERROR',
      ...(formatted ? { fields: formatted.fields } : {}),
    });
    return;
  }

  const user = req.user!;
  const d = parsed.data;
  let resolvedStudentId: number | null = null;
  let resolvedApplicantId: number | null = d.applicationId ?? null;
  let fallbackPhone = '';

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
      resolvedStudentId = inv.student_id !== null ? Number(inv.student_id) : null;
      resolvedApplicantId = inv.applicant_id !== null ? Number(inv.applicant_id) : resolvedApplicantId;
      let allowed = false;
      if (inv.student_id !== null) {
        allowed = await canAccessStudent(user, Number(inv.student_id), { requireFinancial: true });
      } else if (inv.applicant_id !== null) {
        allowed = await canAccessApplication(user, Number(inv.applicant_id), { requireFinancial: true });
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
        !(await canAccessStudent(user, Number(ob.student_id), { requireFinancial: true }))
      ) {
        res.status(403).json({ error: 'You are not authorised to pay fees for this student.' });
        return;
      }
      resolvedStudentId = Number(ob.student_id);
    } else {
      if (!d.applicationId) {
        res.status(400).json({ error: 'Application ID is required.' });
        return;
      }
      const appRow = await db.queryOne<{ applicant_user_id: number; guardian_phone: string | null }>(
        'SELECT applicant_user_id, guardian_phone FROM admission_applications WHERE id = $1',
        [d.applicationId]
      );
      if (!appRow || Number(appRow.applicant_user_id) !== user.id) {
        res.status(403).json({ error: 'You are not authorised to initiate payment for this application.' });
        return;
      }
      fallbackPhone = (appRow.guardian_phone || '').trim();
    }

    // Resolve real customer phone without substituting fake dummy numbers
    let payerPhone = (d.payerPhone || user.phone || fallbackPhone || '').trim();
    if (!payerPhone && resolvedApplicantId !== null) {
      const appContact = await db.queryOne<{ guardian_phone: string | null }>(
        'SELECT guardian_phone FROM admission_applications WHERE id = $1',
        [resolvedApplicantId]
      );
      payerPhone = (appContact?.guardian_phone || '').trim();
    }
    if (!payerPhone && resolvedStudentId !== null) {
      const guardianContact = await db.queryOne<{ user_phone: string | null; alt_phone: string | null }>(
        `SELECT u.phone as user_phone, g.alternate_phone as alt_phone
         FROM student_guardians sg
         JOIN guardians g ON g.id = sg.guardian_id
         JOIN users u ON u.id = g.user_id
         WHERE sg.student_id = $1 AND sg.verified_by_school = TRUE
         ORDER BY sg.is_financial_contact DESC, sg.is_primary DESC, sg.id ASC
         LIMIT 1`,
        [resolvedStudentId]
      );
      payerPhone = (guardianContact?.user_phone || guardianContact?.alt_phone || '').trim();
    }

    const result = await centralPaymentService.initiatePayment({
      invoiceId: d.invoiceId,
      purposeType: d.purposeType,
      obligationId: d.obligationId,
      applicationId: d.applicationId,
      initiatedByUserId: user.id,
      payerName: user.fullName,
      payerEmail: user.email || 'noreply@lagosheritage.edu.ng',
      payerPhone,
      requestedAmount: d.requestedAmount,
    });
    res.status(201).json(result);
  } catch (err) {
    if (err instanceof RemitaGatewayError) {
      res.status(err.statusCode).json({
        error: err.safeClientMessage,
        code: err.code,
        ...(err.diagnostics?.correlationId ? { correlationId: err.diagnostics.correlationId } : {}),
      });
      return;
    }
    if (err instanceof AppError) {
      sendErrorResponse(res, err, req.requestId);
      return;
    }
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to initiate payment.' });
  }
}

paymentsRouter.post('/initiate', authenticateMiddleware, handleInitiatePayment);
paymentsRouter.post('/initialize', authenticateMiddleware, handleInitiatePayment);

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
      (studentId !== null && (await canAccessStudent(user, Number(studentId), { requireFinancial: true }))) ||
      (applicantId !== null && (await canAccessApplication(user, Number(applicantId), { requireFinancial: true })));

    if (
      !isOwner &&
      !hasFinancialPrivilege(user)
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
      hasFinancialPrivilege(user) ||
      Number(row.initiated_by_user_id) === user.id ||
      Number(row.payer_user_id) === user.id ||
      (row.student_id !== null && (await canAccessStudent(user, Number(row.student_id), { requireFinancial: true }))) ||
      (row.applicant_id !== null && (await canAccessApplication(user, Number(row.applicant_id), { requireFinancial: true })));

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
  resourceType: z.enum([
    'REPORT_CARD',
    'RECEIPT',
    'INVOICE',
    'ADMISSION_FORM',
    'ADMISSION_DOC',
    'TEACHER_TIMETABLE',
    'CLASS_TIMETABLE',
  ]),
  resourceId: positiveIntId,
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
      if (!(await canAccessStudent(user, Number(row.student_id), { requireResultAccess: true }))) {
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
        hasFinancialPrivilege(user) ||
        (inv.payer_user_id !== null && Number(inv.payer_user_id) === user.id) ||
        (inv.student_id !== null && (await canAccessStudent(user, Number(inv.student_id), { requireFinancial: true }))) ||
        (inv.applicant_id !== null && (await canAccessApplication(user, Number(inv.applicant_id), { requireFinancial: true })));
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
        hasFinancialPrivilege(user) ||
        (rc.initiated_by_user_id !== null && Number(rc.initiated_by_user_id) === user.id) ||
        (rc.payer_user_id !== null && Number(rc.payer_user_id) === user.id) ||
        (rc.student_id !== null && (await canAccessStudent(user, Number(rc.student_id), { requireFinancial: true }))) ||
        (rc.applicant_id !== null && (await canAccessApplication(user, Number(rc.applicant_id), { requireFinancial: true })));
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
    } else if (resourceType === 'TEACHER_TIMETABLE') {
      if (!(await canDownloadTimetable(user, 'TEACHER', resourceId))) {
        res.status(403).json({ error: 'You are only permitted to download your own teaching timetable.' });
        return;
      }
    } else if (resourceType === 'CLASS_TIMETABLE') {
      if (!(await canDownloadTimetable(user, 'CLASS_ARM', resourceId))) {
        res.status(403).json({ error: 'Unauthorised class timetable download request.' });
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
    if (payload.resourceType === 'TEACHER_TIMETABLE') {
      const pdf = await generateTimetablePdf({ mode: 'TEACHER', targetId: Number(payload.resourceId) });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="teacher-timetable-${payload.resourceId}.pdf"`);
      res.send(pdf);
      return;
    }
    if (payload.resourceType === 'CLASS_TIMETABLE') {
      const pdf = await generateTimetablePdf({ mode: 'CLASS_ARM', targetId: Number(payload.resourceId) });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="class-timetable-${payload.resourceId}.pdf"`);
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

// =========================================================================
// Bursar & Dedicated Finance Administration Endpoints (Strictly Isolated)
// =========================================================================

paymentsRouter.get('/admin/overview', authenticateMiddleware, async (req: AuthenticatedRequest, res) => {
  if (!hasFinancialPrivilege(req.user)) {
    res.status(403).json({ error: 'Bursary / Finance authorization required to inspect financial ledgers.' });
    return;
  }

  try {
    const {
      configStatus,
      invoices,
      attempts,
      verifiedPayments,
      adjustments,
      receipts,
      reconciliationRuns,
      feeCategories,
      sessions,
      periods,
      classes,
      classArms,
      students,
    } = await db.withConnection(async (session) => {
      const configStatus = await centralPaymentService.getSafeGatewayConfigStatus();
      const invoices = await session.query<Record<string, unknown>>(
        `SELECT inv.*, inv.subtotal::FLOAT8 as subtotal, inv.discount::FLOAT8 as discount,
                inv.adjustment_amount::FLOAT8 as adjustment_amount, inv.total_amount::FLOAT8 as total_amount,
                inv.amount_paid::FLOAT8 as amount_paid,
                s.admission_number, s.first_name, s.last_name,
                aa.application_ref, ap.name as period_name, ac.name as session_name,
                pa.internal_transaction_reference as latest_internal_ref,
                pa.remita_rrr as latest_rrr, pa.status as latest_attempt_status,
                rc.id as receipt_id, rc.receipt_number
         FROM invoices inv
         LEFT JOIN students s ON s.id = inv.student_id
         LEFT JOIN admission_applications aa ON aa.id = inv.applicant_id
         LEFT JOIN academic_periods ap ON ap.id = inv.academic_period_id
         LEFT JOIN academic_sessions ac ON ac.id = inv.academic_session_id
         LEFT JOIN LATERAL (
           SELECT * FROM payment_attempts pa2 WHERE pa2.invoice_id = inv.id ORDER BY pa2.created_at DESC LIMIT 1
         ) pa ON TRUE
         LEFT JOIN LATERAL (
           SELECT id, receipt_number FROM receipts r2 WHERE r2.invoice_id = inv.id ORDER BY r2.issued_at DESC LIMIT 1
         ) rc ON TRUE
         ORDER BY inv.created_at DESC LIMIT 120`
      );
      const attempts = await session.query<Record<string, unknown>>(
        `SELECT pa.id, pa.invoice_id, pa.internal_transaction_reference, pa.remita_rrr,
                pa.expected_amount::FLOAT8 as expected_amount, pa.status, pa.checkout_mode,
                pa.gateway_status_code, pa.retry_count, pa.failure_reason, pa.initiated_at, pa.last_checked_at, pa.verified_at,
                inv.invoice_number, inv.payer_name, inv.fee_category
         FROM payment_attempts pa
         LEFT JOIN invoices inv ON inv.id = pa.invoice_id
         ORDER BY pa.created_at DESC LIMIT 100`
      );
      const verifiedPayments = await session.query<Record<string, unknown>>(
        `SELECT vp.*, vp.amount_received::FLOAT8 as amount_received,
                inv.invoice_number, inv.payer_name, rc.id as receipt_id, rc.receipt_number
         FROM verified_payments vp
         LEFT JOIN invoices inv ON inv.id = vp.invoice_id
         LEFT JOIN receipts rc ON rc.verified_payment_id = vp.id
         ORDER BY vp.created_at DESC LIMIT 80`
      );
      const adjustments = await session.query<Record<string, unknown>>(
        `SELECT ia.*, ia.previous_total::FLOAT8 as previous_total,
                ia.adjustment_amount::FLOAT8 as adjustment_amount, ia.new_total::FLOAT8 as new_total,
                inv.invoice_number, inv.payer_name, u.full_name as performed_by_name
         FROM invoice_adjustments ia
         JOIN invoices inv ON inv.id = ia.invoice_id
         LEFT JOIN users u ON u.id = ia.performed_by_user_id
         ORDER BY ia.created_at DESC LIMIT 60`
      );
      const receipts = await session.query<Record<string, unknown>>(
        `SELECT rc.*, rc.amount::FLOAT8 as amount, inv.invoice_number
         FROM receipts rc
         LEFT JOIN invoices inv ON inv.id = rc.invoice_id
         ORDER BY rc.issued_at DESC LIMIT 80`
      );
      const reconciliationRuns = await session.query<Record<string, unknown>>(
        `SELECT rr.*, u.full_name as actor_name
         FROM reconciliation_runs rr
         LEFT JOIN users u ON u.id = rr.actor_user_id
         ORDER BY rr.started_at DESC LIMIT 20`
      );
      const feeCategories = await session.query('SELECT * FROM fee_categories WHERE is_active = TRUE ORDER BY id ASC');
      const sessions = await session.query('SELECT * FROM academic_sessions ORDER BY name DESC');
      const periods = await session.query(
        `SELECT ap.*, ac.name as session_name
         FROM academic_periods ap JOIN academic_sessions ac ON ac.id = ap.session_id
         ORDER BY ac.name DESC, ap.sequence_order ASC`
      );
      const classes = await session.query('SELECT * FROM classes ORDER BY level_order ASC');
      const classArms = await session.query(
        `SELECT ca.id, ca.arm_name, c.name as class_name
         FROM class_arms ca JOIN classes c ON c.id = ca.class_id
         ORDER BY c.level_order ASC, ca.arm_name ASC`
      );
      const students = await session.query(
        `SELECT s.id, s.admission_number, s.first_name, s.last_name, c.name as class_name, ca.arm_name
         FROM students s
         LEFT JOIN student_enrollments se ON se.student_id = s.id AND se.academic_period_id = (SELECT id FROM academic_periods WHERE is_active = TRUE LIMIT 1)
         LEFT JOIN class_arms ca ON ca.id = se.class_arm_id
         LEFT JOIN classes c ON c.id = ca.class_id
         WHERE s.academic_status = 'ACTIVE'
         ORDER BY s.last_name ASC LIMIT 200`
      );

      return {
        configStatus,
        invoices,
        attempts,
        verifiedPayments,
        adjustments,
        receipts,
        reconciliationRuns,
        feeCategories,
        sessions,
        periods,
        classes,
        classArms,
        students,
      };
    });

    const totalInvoiced = invoices.reduce((sum, i) => sum + Number(i.total_amount || 0), 0);
    const totalCollected = invoices.reduce((sum, i) => sum + Number(i.amount_paid || 0), 0);
    const totalOutstanding = Math.max(0, totalInvoiced - totalCollected);
    const pendingRrrAttempts = attempts.filter((a) =>
      ['PENDING', 'VERIFYING', 'VERIFICATION_UNAVAILABLE'].includes(String(a.status))
    ).length;

    res.json({
      configStatus,
      summary: {
        totalInvoiced,
        totalCollected,
        totalOutstanding,
        invoiceCount: invoices.length,
        pendingRrrAttempts,
        verifiedPaymentsCount: verifiedPayments.length,
      },
      invoices,
      attempts,
      verifiedPayments,
      adjustments,
      receipts,
      reconciliationRuns,
      feeCategories,
      sessions,
      periods,
      classes,
      classArms,
      students,
    });
  } catch (err) {
    sendErrorResponse(res, err, req.requestId);
  }
});

paymentsRouter.post('/admin/charges', authenticateMiddleware, async (req: AuthenticatedRequest, res) => {
  if (!hasFinancialPrivilege(req.user) && !req.user!.permissions.includes('payment.reconcile')) {
    res.status(403).json({ error: 'Only authorized Finance / Bursar officers may assign fee charges.' });
    return;
  }

  const parsed = assignFeeChargeSchema.safeParse(req.body);
  if (!parsed.success) {
    const formatted = formatZodFieldErrors(parsed.error);
    res.status(400).json({ error: formatted.message, code: 'VALIDATION_ERROR', fields: formatted.fields });
    return;
  }

  const d = parsed.data;
  try {
    const scopeMap: Record<string, 'SINGLE_STUDENT' | 'SELECTED_STUDENTS' | 'CLASS_ARM' | 'ALL_ACTIVE'> = {
      STUDENT: 'SINGLE_STUDENT',
      SELECTED_STUDENTS: 'SELECTED_STUDENTS',
      CLASS_ARM: 'CLASS_ARM',
      ALL_ACTIVE: 'ALL_ACTIVE',
    };

    const result = await invoiceService.assignAdditionalOrTuitionCharge({
      feeCategoryId: d.feeCategoryId,
      targetScope: scopeMap[d.targetScope],
      classArmId: d.classArmId,
      studentId: d.studentId,
      studentIds: d.studentIds,
      academicPeriodId: d.periodId,
      amount: d.amount,
      dueDate: d.dueDate,
      description: d.description,
      isMandatory: d.isMandatory ?? true,
      actorUserId: req.user!.id,
    });

    await writeAuditLog({
      actorUserId: req.user!.id,
      actorName: req.user!.fullName,
      action: 'BURSARY_CHARGE_BATCH_ASSIGNED',
      entityType: 'fee_obligation_batch',
      entityId: result.chargeBatchKey,
      newValue: `Assigned=${result.assignedCount} Skipped=${result.skippedDuplicates} Amount=NGN ${d.amount}`,
    });

    res.status(201).json(result);
  } catch (err) {
    sendErrorResponse(res, err, req.requestId);
  }
});

paymentsRouter.post('/admin/manual-payment', authenticateMiddleware, async (req: AuthenticatedRequest, res) => {
  if (!req.user!.roles.includes('SUPER_ADMIN') && !req.user!.permissions.includes('payment.reconcile')) {
    res.status(403).json({ error: 'Only Bursar / Finance Officers may record manual bank payments.' });
    return;
  }

  const parsed = manualBankPaymentSchema.safeParse(req.body);
  if (!parsed.success) {
    const formatted = formatZodFieldErrors(parsed.error);
    res.status(400).json({ error: formatted.message, code: 'VALIDATION_ERROR', fields: formatted.fields });
    return;
  }

  const d = parsed.data;
  try {
    const inv = await db.queryOne<{ fee_obligation_id: number | null }>(
      'SELECT fee_obligation_id FROM invoices WHERE id = $1',
      [d.invoiceId]
    );
    if (!inv || !inv.fee_obligation_id) {
      res.status(400).json({ error: 'Manual bank settlement currently applies to student fee obligation invoices.' });
      return;
    }

    const mappedMethod =
      d.paymentChannel === 'POS'
        ? 'POS_BURSARY'
        : d.paymentChannel === 'BANK_TELLER'
          ? 'BANK_TELLER'
          : 'BANK_TRANSFER';

    const result = await centralPaymentService.recordManualBankPayment({
      obligationId: Number(inv.fee_obligation_id),
      amount: d.amount,
      method: mappedMethod,
      reference: d.bankReference,
      evidenceNote: d.note,
      actorUserId: req.user!.id,
      actorName: req.user!.fullName,
    });
    res.status(201).json(result);
  } catch (err) {
    sendErrorResponse(res, err, req.requestId);
  }
});

paymentsRouter.post('/admin/adjustments', authenticateMiddleware, async (req: AuthenticatedRequest, res) => {
  if (!req.user!.roles.includes('SUPER_ADMIN') && !req.user!.permissions.includes('payment.reconcile')) {
    res.status(403).json({ error: 'Only Bursar / Finance Officers may apply invoice adjustments.' });
    return;
  }

  const parsed = invoiceAdjustmentSchema.safeParse(req.body);
  if (!parsed.success) {
    const formatted = formatZodFieldErrors(parsed.error);
    res.status(400).json({ error: formatted.message, code: 'VALIDATION_ERROR', fields: formatted.fields });
    return;
  }

  const d = parsed.data;
  try {
    const signedAmount =
      d.adjustmentType === 'CORRECTION' && d.direction === 'CREDIT_REDUCE' ? -Math.abs(d.amount) : d.amount;

    const updated = await centralPaymentService.applyInvoiceAdjustment({
      invoiceId: d.invoiceId,
      adjustmentType: d.adjustmentType,
      amount: signedAmount,
      reason: d.reason,
      actorUserId: req.user!.id,
      actorName: req.user!.fullName,
    });
    res.json({ invoice: updated });
  } catch (err) {
    sendErrorResponse(res, err, req.requestId);
  }
});

paymentsRouter.post('/admin/reconcile', authenticateMiddleware, async (req: AuthenticatedRequest, res) => {
  if (!req.user!.roles.includes('SUPER_ADMIN') && !req.user!.permissions.includes('payment.reconcile')) {
    res.status(403).json({ error: 'Only Bursar / Finance Officers may trigger payment reconciliation.' });
    return;
  }

  try {
    const summary = await paymentReconciliationService.reconcilePendingAttempts({
      triggerSource: 'ADMIN_MANUAL',
      actorUserId: req.user!.id,
      actorName: req.user!.fullName,
      batchSize: 25,
      ignoreBackoff: true,
    });
    res.json(summary);
  } catch (err) {
    sendErrorResponse(res, err, req.requestId);
  }
});

async function handleCronReconcile(req: AuthenticatedRequest, res: import('express').Response) {
  const cronSecret = (process.env.CRON_SECRET || '').trim();
  const authHeader = String(req.headers.authorization || '').trim();
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

  let isAuthorizedCron = false;
  if (cronSecret && token) {
    const a = Buffer.from(cronSecret);
    const b = Buffer.from(token);
    isAuthorizedCron = a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  if (!isAuthorizedCron) {
    // Allow authenticated finance staff manual check as fallback if not invoked by Vercel Cron
    if (token) {
      await new Promise<void>((resolve) => {
        authenticateMiddleware(req, res, () => resolve());
      });
      if (res.headersSent) return;
    }
    if (!req.user || (!req.user.roles.includes('SUPER_ADMIN') && !req.user.permissions.includes('payment.reconcile'))) {
      res.status(401).json({ error: 'Valid CRON_SECRET or finance officer authorization required.' });
      return;
    }
  }

  try {
    const summary = await paymentReconciliationService.reconcilePendingAttempts({
      triggerSource: 'SCHEDULED_WORKER',
      actorUserId: req.user?.id ?? null,
      actorName: req.user?.fullName ?? 'Vercel Cron Reconciliation Worker',
      batchSize: 30,
      ignoreBackoff: false,
    });
    res.json(summary);
  } catch (err) {
    sendErrorResponse(res, err, req.requestId);
  }
}

paymentsRouter.get('/reconcile/cron', handleCronReconcile);
paymentsRouter.post('/reconcile/cron', handleCronReconcile);

paymentsRouter.get('/admin/remita/billers', authenticateMiddleware, async (req: AuthenticatedRequest, res) => {
  if (!hasFinancialPrivilege(req.user)) {
    res.status(403).json({ error: 'Bursary authorization required.' });
    return;
  }
  try {
    const result = await remitaAdapter.discoverBillers();
    res.json(result);
  } catch (err) {
    sendErrorResponse(res, err, req.requestId);
  }
});

paymentsRouter.get('/admin/remita/service-types', authenticateMiddleware, async (req: AuthenticatedRequest, res) => {
  if (!hasFinancialPrivilege(req.user)) {
    res.status(403).json({ error: 'Bursary authorization required.' });
    return;
  }
  const billerId = String(req.query.billerId || '').trim();
  if (!billerId) {
    res.status(400).json({ error: 'billerId query parameter is required.' });
    return;
  }
  try {
    const serviceTypes = await remitaAdapter.discoverServiceTypes(billerId);
    res.json({ serviceTypes });
  } catch (err) {
    sendErrorResponse(res, err, req.requestId);
  }
});

paymentsRouter.get('/admin/remita/custom-fields', authenticateMiddleware, async (req: AuthenticatedRequest, res) => {
  if (!hasFinancialPrivilege(req.user)) {
    res.status(403).json({ error: 'Bursary authorization required.' });
    return;
  }
  const serviceTypeId = String(req.query.serviceTypeId || '').trim();
  if (!serviceTypeId) {
    res.status(400).json({ error: 'serviceTypeId query parameter is required.' });
    return;
  }
  try {
    const schema = await remitaAdapter.inspectServiceCustomFields(serviceTypeId);
    res.json({ serviceType: schema });
  } catch (err) {
    sendErrorResponse(res, err, req.requestId);
  }
});
