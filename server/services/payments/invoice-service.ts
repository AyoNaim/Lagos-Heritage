import { db, runInTransaction, type DbSession } from '../../db/supabase.ts';
import {
  calculateBalanceKobo,
  generateInvoiceNumber,
  koboToNaira,
  nairaToKobo,
  type InvoiceRecord,
  type InvoiceStatus,
  type InvoiceType,
  type PaymentAttemptStatus,
} from './payment-types.ts';

function mapInvoiceRow(row: Record<string, unknown>, activeAttempt?: Record<string, unknown> | null): InvoiceRecord {
  const subtotalKobo = Number(row.subtotal_kobo ?? nairaToKobo(String(row.subtotal ?? 0)));
  const discountKobo = Number(row.discount_kobo ?? nairaToKobo(String(row.discount ?? 0)));
  const adjustmentKobo = Number(row.adjustment_kobo ?? nairaToKobo(String(row.adjustment_amount ?? 0)));
  const totalKobo = Number(row.total_kobo ?? nairaToKobo(String(row.total_amount ?? 0)));
  const amountPaidKobo = Number(row.amount_paid_kobo ?? nairaToKobo(String(row.amount_paid ?? 0)));
  const balanceDueKobo = calculateBalanceKobo(totalKobo, amountPaidKobo);

  return {
    id: Number(row.id),
    invoiceNumber: String(row.invoice_number),
    applicantId: row.applicant_id !== null && row.applicant_id !== undefined ? Number(row.applicant_id) : null,
    studentId: row.student_id !== null && row.student_id !== undefined ? Number(row.student_id) : null,
    feeObligationId: row.fee_obligation_id !== null && row.fee_obligation_id !== undefined ? Number(row.fee_obligation_id) : null,
    admissionPeriodId: row.admission_period_id !== null && row.admission_period_id !== undefined ? Number(row.admission_period_id) : null,
    academicSessionId: row.academic_session_id !== null && row.academic_session_id !== undefined ? Number(row.academic_session_id) : null,
    academicPeriodId: row.academic_period_id !== null && row.academic_period_id !== undefined ? Number(row.academic_period_id) : null,
    payerUserId: row.payer_user_id !== null && row.payer_user_id !== undefined ? Number(row.payer_user_id) : null,
    payerName: String(row.payer_name),
    payerEmail: row.payer_email ? String(row.payer_email) : null,
    feeCategory: String(row.fee_category),
    invoiceType: String(row.invoice_type) as InvoiceType,
    description: String(row.description),
    subtotalKobo,
    discountKobo,
    adjustmentKobo,
    totalKobo,
    amountPaidKobo,
    balanceDueKobo,
    subtotal: koboToNaira(subtotalKobo),
    discount: koboToNaira(discountKobo),
    adjustmentAmount: koboToNaira(adjustmentKobo),
    totalAmount: koboToNaira(totalKobo),
    amountPaid: koboToNaira(amountPaidKobo),
    balanceDue: koboToNaira(balanceDueKobo),
    currency: 'NGN',
    issuedAt: String(row.issued_at),
    dueAt: String(row.due_at),
    status: String(row.status) as InvoiceStatus,
    activeAttempt: activeAttempt
      ? {
          id: Number(activeAttempt.id),
          internalTransactionReference: String(activeAttempt.internal_transaction_reference),
          remitaRrr: activeAttempt.remita_rrr ? String(activeAttempt.remita_rrr) : null,
          expectedAmount: koboToNaira(Number(activeAttempt.expected_amount_kobo || 0)),
          status: String(activeAttempt.status) as PaymentAttemptStatus,
          checkoutMode: activeAttempt.checkout_mode ? String(activeAttempt.checkout_mode) : null,
          rrrExpiresAt: activeAttempt.rrr_expires_at ? String(activeAttempt.rrr_expires_at) : null,
        }
      : null,
  };
}

export class InvoiceService {
  async ensureInvoiceForObligation(
    obligationId: number,
    executor: DbSession = db,
    actorUserId: number | null = null
  ): Promise<InvoiceRecord> {
    const existing = await executor.queryOne<Record<string, unknown>>(
      `SELECT * FROM invoices
       WHERE fee_obligation_id = $1 AND status NOT IN ('CANCELLED', 'EXPIRED', 'REFUNDED', 'REVERSED')
       LIMIT 1`,
      [obligationId]
    );

    const ob = await executor.queryOne<Record<string, unknown>>(
      `SELECT o.*, o.amount_due::TEXT as amount_due_str, o.original_amount::TEXT as orig_str,
              o.discount_amount::TEXT as disc_str, o.adjustment_amount::TEXT as adj_str,
              o.amount_paid::TEXT as paid_str, o.due_date::TEXT as due_date_str,
              fc.name as category_name, fc.category_scope,
              ap.session_id,
              s.user_id as student_user_id, s.first_name, s.last_name,
              u.email as student_email
       FROM student_fee_obligations o
       JOIN fee_categories fc ON fc.id = o.fee_category_id
       JOIN academic_periods ap ON ap.id = o.academic_period_id
       JOIN students s ON s.id = o.student_id
       LEFT JOIN users u ON u.id = s.user_id
       WHERE o.id = $1`,
      [obligationId]
    );
    if (!ob) throw new Error('Fee obligation not found.');

    const subtotalKobo = nairaToKobo(String(ob.orig_str || ob.amount_due_str));
    const discountKobo = nairaToKobo(String(ob.disc_str || '0'));
    const adjustmentKobo = nairaToKobo(String(ob.adj_str || '0'));
    const totalKobo = Math.max(0, subtotalKobo - discountKobo + adjustmentKobo);
    const paidKobo = nairaToKobo(String(ob.paid_str || '0'));

    const derivedStatus: InvoiceStatus =
      ob.status === 'WAIVED'
        ? 'CANCELLED'
        : paidKobo >= totalKobo && totalKobo > 0
          ? 'PAID'
          : paidKobo > 0
            ? 'PARTIALLY_PAID'
            : 'UNPAID';

    if (existing) {
      // Synchronize figures cleanly if adjustments or payments changed obligation, without creating duplicates
      const updated = await executor.queryOne<Record<string, unknown>>(
        `UPDATE invoices
         SET subtotal_kobo = $1, discount_kobo = $2, adjustment_kobo = $3, total_kobo = $4, amount_paid_kobo = $5,
             subtotal = $6, discount = $7, adjustment_amount = $8, total_amount = $9, amount_paid = $10,
             status = CASE
               WHEN $11 IN ('PAID', 'PARTIALLY_PAID', 'CANCELLED') THEN $11
               WHEN status IN ('INITIATING', 'PENDING', 'VERIFYING') THEN status
               ELSE $11
             END,
             updated_at = NOW()
         WHERE id = $12
         RETURNING *`,
        [
          subtotalKobo,
          discountKobo,
          adjustmentKobo,
          totalKobo,
          paidKobo,
          koboToNaira(subtotalKobo),
          koboToNaira(discountKobo),
          koboToNaira(adjustmentKobo),
          koboToNaira(totalKobo),
          koboToNaira(paidKobo),
          derivedStatus,
          Number(existing.id),
        ]
      );
      const attempt = await executor.queryOne<Record<string, unknown>>(
        `SELECT * FROM payment_attempts
         WHERE invoice_id = $1 AND status IN ('PENDING', 'VERIFYING', 'VERIFICATION_UNAVAILABLE')
         ORDER BY created_at DESC LIMIT 1`,
        [Number(existing.id)]
      );
      return mapInvoiceRow(updated!, attempt);
    }

    const invoiceType: InvoiceType =
      String(ob.category_scope) === 'TUITION' ? 'TUITION' : 'ADDITIONAL_CHARGE';
    const invNum = generateInvoiceNumber(invoiceType === 'TUITION' ? 'TUI' : 'ADD');
    const payerName = `${String(ob.first_name)} ${String(ob.last_name)}`.trim();

    const inserted = await executor.queryOne<Record<string, unknown>>(
      `INSERT INTO invoices (
        invoice_number, student_id, fee_obligation_id, academic_session_id, academic_period_id,
        payer_user_id, payer_name, payer_email, fee_category, invoice_type, description,
        subtotal_kobo, discount_kobo, adjustment_kobo, total_kobo, amount_paid_kobo,
        subtotal, discount, adjustment_amount, total_amount, amount_paid,
        currency, due_at, status, idempotency_key, created_by_user_id
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11,
        $12, $13, $14, $15, $16,
        $17, $18, $19, $20, $21,
        'NGN', $22::TIMESTAMPTZ, $23, $24, $25
      )
      ON CONFLICT (idempotency_key) DO UPDATE SET updated_at = NOW()
      RETURNING *`,
      [
        invNum,
        Number(ob.student_id),
        obligationId,
        Number(ob.session_id),
        Number(ob.academic_period_id),
        ob.student_user_id ? Number(ob.student_user_id) : null,
        payerName,
        ob.student_email ? String(ob.student_email) : null,
        String(ob.category_name),
        invoiceType,
        String(ob.description),
        subtotalKobo,
        discountKobo,
        adjustmentKobo,
        totalKobo,
        paidKobo,
        koboToNaira(subtotalKobo),
        koboToNaira(discountKobo),
        koboToNaira(adjustmentKobo),
        koboToNaira(totalKobo),
        koboToNaira(paidKobo),
        `${String(ob.due_date_str)}T23:59:59Z`,
        derivedStatus,
        `OBLIGATION:${obligationId}`,
        actorUserId,
      ]
    );
    return mapInvoiceRow(inserted!);
  }

  async ensureInvoiceForAdmission(
    applicationId: number,
    purposeType: 'ADMISSION_FEE' | 'ACCEPTANCE_FEE',
    executor: DbSession = db,
    actorUserId: number | null = null
  ): Promise<InvoiceRecord> {
    const existing = await executor.queryOne<Record<string, unknown>>(
      `SELECT * FROM invoices
       WHERE applicant_id = $1 AND invoice_type = $2
         AND status NOT IN ('CANCELLED', 'EXPIRED', 'REFUNDED', 'REVERSED')
       LIMIT 1`,
      [applicationId, purposeType]
    );

    if (existing) {
      const attempt = await executor.queryOne<Record<string, unknown>>(
        `SELECT * FROM payment_attempts
         WHERE invoice_id = $1 AND status IN ('PENDING', 'VERIFYING', 'VERIFICATION_UNAVAILABLE')
         ORDER BY created_at DESC LIMIT 1`,
        [Number(existing.id)]
      );
      return mapInvoiceRow(existing, attempt);
    }

    const app = await executor.queryOne<Record<string, unknown>>(
      `SELECT a.*, ap.title as period_title, ap.session_id,
              ap.application_fee::TEXT as app_fee_str, ap.acceptance_fee::TEXT as acc_fee_str,
              u.full_name as applicant_name, u.email as applicant_email
       FROM admission_applications a
       JOIN admission_periods ap ON ap.id = a.admission_period_id
       JOIN users u ON u.id = a.applicant_user_id
       WHERE a.id = $1`,
      [applicationId]
    );
    if (!app) throw new Error('Admission application not found.');

    const feeKobo =
      purposeType === 'ADMISSION_FEE'
        ? nairaToKobo(String(app.app_fee_str))
        : nairaToKobo(String(app.acc_fee_str));

    if (feeKobo <= 0) {
      throw new Error(`Configured ${purposeType.replace('_', ' ')} amount is zero or invalid.`);
    }

    const alreadyPaid =
      purposeType === 'ADMISSION_FEE'
        ? Boolean(app.application_fee_paid)
        : Boolean(app.acceptance_fee_paid);

    const status: InvoiceStatus = alreadyPaid ? 'PAID' : 'UNPAID';
    const paidKobo = alreadyPaid ? feeKobo : 0;
    const invNum = generateInvoiceNumber(purposeType === 'ADMISSION_FEE' ? 'ADM' : 'ACC');
    const feeCategory =
      purposeType === 'ADMISSION_FEE' ? 'Admission Application Fee' : 'Admission Acceptance Fee';
    const desc = `${feeCategory} — ${String(app.period_title)} (${String(app.application_ref)})`;
    const dueAt = new Date(Date.now() + 14 * 24 * 3600 * 1000).toISOString();

    const inserted = await executor.queryOne<Record<string, unknown>>(
      `INSERT INTO invoices (
        invoice_number, applicant_id, admission_period_id, academic_session_id,
        payer_user_id, payer_name, payer_email, fee_category, invoice_type, description,
        subtotal_kobo, discount_kobo, adjustment_kobo, total_kobo, amount_paid_kobo,
        subtotal, discount, adjustment_amount, total_amount, amount_paid,
        currency, due_at, status, idempotency_key, created_by_user_id
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
        $11, 0, 0, $11, $12,
        $13, 0, 0, $13, $14,
        'NGN', $15::TIMESTAMPTZ, $16, $17, $18
      )
      ON CONFLICT (idempotency_key) DO UPDATE SET updated_at = NOW()
      RETURNING *`,
      [
        invNum,
        applicationId,
        Number(app.admission_period_id),
        Number(app.session_id),
        Number(app.applicant_user_id),
        String(app.applicant_name),
        app.applicant_email ? String(app.applicant_email) : null,
        feeCategory,
        purposeType,
        desc,
        feeKobo,
        paidKobo,
        koboToNaira(feeKobo),
        koboToNaira(paidKobo),
        dueAt,
        status,
        `APP:${applicationId}:${purposeType}`,
        actorUserId,
      ]
    );
    return mapInvoiceRow(inserted!);
  }

  async ensureStudentInvoices(studentId: number): Promise<InvoiceRecord[]> {
    const obligations = await db.query<{ id: number }>(
      'SELECT id FROM student_fee_obligations WHERE student_id = $1 ORDER BY due_date ASC, id ASC',
      [studentId]
    );
    const invoices: InvoiceRecord[] = [];
    for (const ob of obligations) {
      invoices.push(await this.ensureInvoiceForObligation(Number(ob.id)));
    }
    return invoices;
  }

  async getInvoiceById(invoiceId: number, executor: DbSession = db): Promise<InvoiceRecord | null> {
    const row = await executor.queryOne<Record<string, unknown>>(
      'SELECT * FROM invoices WHERE id = $1',
      [invoiceId]
    );
    if (!row) return null;
    const attempt = await executor.queryOne<Record<string, unknown>>(
      `SELECT * FROM payment_attempts
       WHERE invoice_id = $1 AND status IN ('PENDING', 'VERIFYING', 'VERIFICATION_UNAVAILABLE')
       ORDER BY created_at DESC LIMIT 1`,
      [invoiceId]
    );
    return mapInvoiceRow(row, attempt);
  }

  async assignAdditionalOrTuitionCharge(params: {
    feeCategoryId: number;
    targetScope: 'CLASS' | 'CLASS_ARM' | 'SINGLE_STUDENT' | 'SELECTED_STUDENTS' | 'ALL_ACTIVE';
    classId?: number;
    classArmId?: number;
    studentId?: number;
    studentIds?: number[];
    academicPeriodId: number;
    amount: number;
    dueDate: string;
    description: string;
    isMandatory: boolean;
    actorUserId: number;
  }): Promise<{ assignedCount: number; skippedDuplicates: number; chargeBatchKey: string }> {
    const amountKobo = nairaToKobo(params.amount);
    if (amountKobo <= 0) throw new Error('Charge amount must be positive.');
    const normalizedAmount = koboToNaira(amountKobo);

    return runInTransaction(async (tx) => {
      const periodRow = await tx.queryOne<{ id: number; session_id: number }>(
        'SELECT id, session_id FROM academic_periods WHERE id = $1',
        [params.academicPeriodId]
      );
      if (!periodRow) throw new Error('Selected academic term/period does not exist.');

      const catRow = await tx.queryOne<{ id: number; name: string; category_scope: string }>(
        'SELECT id, name, category_scope FROM fee_categories WHERE id = $1',
        [params.feeCategoryId]
      );
      if (!catRow) throw new Error('Selected fee category does not exist.');

      let scheduleId: number | null = null;
      if (params.targetScope === 'CLASS') {
        if (!params.classId) throw new Error('Class is required when assigning a charge to an entire class.');
        const sched = await tx.queryOne<{ id: number }>(
          `INSERT INTO fee_schedules (
             fee_category_id, class_id, academic_session_id, academic_period_id,
             amount, due_date, description, is_mandatory, created_by_user_id
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (fee_category_id, class_id, academic_period_id)
           DO UPDATE SET amount = EXCLUDED.amount, due_date = EXCLUDED.due_date, description = EXCLUDED.description, updated_at = NOW()
           RETURNING id`,
          [
            params.feeCategoryId,
            params.classId,
            Number(periodRow.session_id),
            params.academicPeriodId,
            normalizedAmount,
            params.dueDate,
            params.description,
            params.isMandatory,
            params.actorUserId,
          ]
        );
        scheduleId = Number(sched!.id);
      }

      let targetStudentIds: number[] = [];
      if (params.targetScope === 'CLASS') {
        const rows = await tx.query<{ student_id: number }>(
          `SELECT se.student_id FROM student_enrollments se
           JOIN class_arms ca ON ca.id = se.class_arm_id
           JOIN students s ON s.id = se.student_id
           WHERE ca.class_id = $1 AND se.academic_period_id = $2 AND se.status = 'ENROLLED' AND s.academic_status = 'ACTIVE'`,
          [params.classId!, params.academicPeriodId]
        );
        targetStudentIds = rows.map((r) => Number(r.student_id));
      } else if (params.targetScope === 'CLASS_ARM') {
        if (!params.classArmId) throw new Error('Class arm is required for class-arm billing.');
        const rows = await tx.query<{ student_id: number }>(
          `SELECT se.student_id FROM student_enrollments se
           JOIN students s ON s.id = se.student_id
           WHERE se.class_arm_id = $1 AND se.academic_period_id = $2 AND se.status = 'ENROLLED' AND s.academic_status = 'ACTIVE'`,
          [params.classArmId, params.academicPeriodId]
        );
        targetStudentIds = rows.map((r) => Number(r.student_id));
      } else if (params.targetScope === 'ALL_ACTIVE') {
        const rows = await tx.query<{ student_id: number }>(
          `SELECT DISTINCT se.student_id FROM student_enrollments se
           JOIN students s ON s.id = se.student_id
           WHERE se.academic_period_id = $1 AND se.status = 'ENROLLED' AND s.academic_status = 'ACTIVE'`,
          [params.academicPeriodId]
        );
        targetStudentIds = rows.map((r) => Number(r.student_id));
      } else if (params.targetScope === 'SINGLE_STUDENT') {
        if (!params.studentId) throw new Error('Student ID is required.');
        targetStudentIds = [params.studentId];
      } else {
        targetStudentIds = Array.from(new Set(params.studentIds || []));
      }

      if (targetStudentIds.length === 0) {
        throw new Error('No eligible active students found for the selected assignment scope.');
      }

      const batchKey = `${params.feeCategoryId}:${params.academicPeriodId}:${params.description.trim().toLowerCase().slice(0, 64)}`;
      let assignedCount = 0;
      let skippedDuplicates = 0;

      for (const sid of targetStudentIds) {
        const existingOb = await tx.queryOne<{ id: number }>(
          `SELECT id FROM student_fee_obligations
           WHERE student_id = $1 AND (charge_batch_key = $2 OR ($3::BIGINT IS NOT NULL AND fee_schedule_id = $3))
           LIMIT 1`,
          [sid, batchKey, scheduleId]
        );
        if (existingOb) {
          skippedDuplicates += 1;
          await this.ensureInvoiceForObligation(Number(existingOb.id), tx, params.actorUserId);
          continue;
        }

        const insertedOb = await tx.queryOne<{ id: number }>(
          `INSERT INTO student_fee_obligations (
             student_id, fee_category_id, fee_schedule_id, academic_session_id, academic_period_id,
             description, original_amount, amount_due, discount_amount, adjustment_amount, amount_paid,
             due_date, status, is_mandatory, charge_batch_key, assigned_by_user_id
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $7, 0, 0, 0, $8, 'UNPAID', $9, $10, $11)
           RETURNING id`,
          [
            sid,
            params.feeCategoryId,
            scheduleId,
            Number(periodRow.session_id),
            params.academicPeriodId,
            params.description,
            normalizedAmount,
            params.dueDate,
            params.isMandatory,
            batchKey,
            params.actorUserId,
          ]
        );

        await this.ensureInvoiceForObligation(Number(insertedOb!.id), tx, params.actorUserId);
        assignedCount += 1;
      }

      return { assignedCount, skippedDuplicates, chargeBatchKey: batchKey };
    });
  }
}

export const invoiceService = new InvoiceService();
