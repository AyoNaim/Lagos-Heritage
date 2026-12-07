import { runInTransaction } from '../../db/supabase.ts';
import { writeAuditLog } from '../../lib/security.ts';
import { remitaAdapter } from '../../providers/remita/remita-adapter.ts';
import {
  canTransitionAttemptStatus,
  computeNextBackoffDate,
  generateReceiptNumber,
  koboToNaira,
  type PaymentAttemptStatus,
} from './payment-types.ts';

export interface VerificationResultPayload {
  status: 'VERIFIED' | 'PENDING' | 'FAILED' | 'EXPIRED' | 'VERIFICATION_UNAVAILABLE';
  alreadySettled?: boolean;
  message: string;
  invoiceId: number;
  invoiceNumber: string;
  attemptId: number;
  rrr: string | null;
  internalRef: string;
  verifiedAmount?: number;
  receipt: {
    id: number;
    receipt_number: string;
    rrr: string | null;
    internal_ref: string;
    amount: number;
    payment_category: string;
    issued_at: string;
  } | null;
}

export class PaymentVerificationService {
  async verifyAttemptWithRemita(params: {
    rrr?: string;
    internalRef?: string;
    actorUserId: number | null;
    actorName: string;
    verificationSource?:
      | 'REMITA_STATUS_API'
      | 'REMITA_WEBHOOK'
      | 'DEMO_SANDBOX_VERIFIED';
    simulateOutcome?: 'SUCCESS' | 'FAILED' | 'PENDING';
    idempotencyKey?: string;
  }): Promise<VerificationResultPayload> {
    if (!params.rrr && !params.internalRef) {
      throw new Error('RRR or Internal Transaction Reference is required for verification.');
    }

    // 1. Check webhook idempotency BEFORE performing gateway verification
    if (params.idempotencyKey) {
      const existingNotif = await runInTransaction(async (tx) =>
        tx.queryOne<{ processed: boolean; invoice_id: number | null }>(
          'SELECT processed, invoice_id FROM payment_notifications WHERE idempotency_key = $1',
          [params.idempotencyKey]
        )
      );
      if (existingNotif?.processed && existingNotif.invoice_id) {
        const snapshot = await this.loadAlreadySettledSnapshot(params.rrr, params.internalRef);
        if (snapshot) {
          return {
            ...snapshot,
            alreadySettled: true,
            message: 'Duplicate notification ignored idempotently; verified payment and receipt preserved.',
          };
        }
      }
    }

    // 2. Locate PaymentAttempt + Invoice before external HTTP call (never hold DB locks over HTTP!)
    const lookup = await runInTransaction(async (tx) => {
      return params.internalRef
        ? tx.queryOne<Record<string, unknown>>(
            `SELECT pa.*, inv.id as inv_id, inv.invoice_number, inv.applicant_id, inv.student_id,
                    inv.fee_obligation_id, inv.fee_category, inv.invoice_type, inv.payer_name,
                    inv.payer_user_id, inv.total_kobo, inv.amount_paid_kobo, inv.status as invoice_status,
                    inv.academic_session_id, inv.academic_period_id,
                    ap_per.name as term_name, ac_sess.name as session_name
             FROM payment_attempts pa
             JOIN invoices inv ON inv.id = pa.invoice_id
             LEFT JOIN academic_periods ap_per ON ap_per.id = inv.academic_period_id
             LEFT JOIN academic_sessions ac_sess ON ac_sess.id = inv.academic_session_id
             WHERE pa.internal_transaction_reference = $1
             LIMIT 1`,
            [params.internalRef]
          )
        : tx.queryOne<Record<string, unknown>>(
            `SELECT pa.*, inv.id as inv_id, inv.invoice_number, inv.applicant_id, inv.student_id,
                    inv.fee_obligation_id, inv.fee_category, inv.invoice_type, inv.payer_name,
                    inv.payer_user_id, inv.total_kobo, inv.amount_paid_kobo, inv.status as invoice_status,
                    inv.academic_session_id, inv.academic_period_id,
                    ap_per.name as term_name, ac_sess.name as session_name
             FROM payment_attempts pa
             JOIN invoices inv ON inv.id = pa.invoice_id
             LEFT JOIN academic_periods ap_per ON ap_per.id = inv.academic_period_id
             LEFT JOIN academic_sessions ac_sess ON ac_sess.id = inv.academic_session_id
             WHERE pa.remita_rrr = $1
             ORDER BY pa.created_at DESC
             LIMIT 1`,
            [params.rrr]
          );
    });

    if (!lookup) {
      throw new Error('Payment attempt record not found for supplied reference.');
    }

    const attemptId = Number(lookup.id);
    const invoiceId = Number(lookup.inv_id);
    const currentAttemptStatus = String(lookup.status) as PaymentAttemptStatus;
    const expectedAmountKobo = Number(lookup.expected_amount_kobo);
    const internalRef = String(lookup.internal_transaction_reference);
    const storedRrr = lookup.remita_rrr ? String(lookup.remita_rrr) : params.rrr || null;

    // 3. Idempotent return if attempt was ALREADY verified earlier
    if (currentAttemptStatus === 'VERIFIED') {
      const existingReceipt = await runInTransaction(async (tx) =>
        tx.queryOne<{
          id: number;
          receipt_number: string;
          rrr: string | null;
          internal_ref: string;
          amount: number;
          payment_category: string;
          issued_at: string;
        }>(
          `SELECT rc.id, rc.receipt_number, rc.rrr, rc.internal_ref, rc.amount::FLOAT8 as amount,
                  rc.payment_category, rc.issued_at::TEXT as issued_at
           FROM receipts rc
           JOIN verified_payments vp ON vp.id = rc.verified_payment_id
           WHERE vp.payment_attempt_id = $1 OR rc.internal_ref = $2
           LIMIT 1`,
          [attemptId, internalRef]
        )
      );

      return {
        status: 'VERIFIED',
        alreadySettled: true,
        message: 'Payment already independently verified; duplicate ledger entry prevented.',
        invoiceId,
        invoiceNumber: String(lookup.invoice_number),
        attemptId,
        rrr: storedRrr,
        internalRef,
        verifiedAmount: koboToNaira(expectedAmountKobo),
        receipt: existingReceipt,
      };
    }

    // 4. Perform independent server-to-server Remita verification
    const normalized = await remitaAdapter.verifyPaymentStatus({
      rrr: storedRrr,
      internalTransactionReference: internalRef,
      expectedAmountKobo,
      simulateOutcome: params.simulateOutcome,
    });

    // 5. Cross-validate response fields (RRR, internalRef, currency, exact/partial amount)
    if (normalized.status === 'VERIFIED') {
      if (normalized.currency !== 'NGN') {
        throw new Error(`Verification currency mismatch (${normalized.currency}). Rejected.`);
      }
      if (
        normalized.rrr &&
        storedRrr &&
        normalized.rrr !== storedRrr
      ) {
        throw new Error('Verification RRR mismatch against server payment attempt. Rejected.');
      }
      if (
        normalized.internalTransactionReference &&
        normalized.internalTransactionReference !== internalRef
      ) {
        throw new Error('Verification internal transaction reference mismatch. Rejected.');
      }
      if (
        normalized.amountVerifiedKobo === null ||
        normalized.amountVerifiedKobo < expectedAmountKobo
      ) {
        throw new Error(
          `Verified Remita amount (${koboToNaira(normalized.amountVerifiedKobo || 0)} NGN) is less than expected payment attempt (${koboToNaira(expectedAmountKobo)} NGN).`
        );
      }
    }

    // 6. Atomically lock attempt & invoice in PostgreSQL and commit state
    const settled = await runInTransaction(async (tx) => {
      const lockedAttempt = await tx.queryOne<{
        id: number;
        status: string;
        retry_count: number;
        transaction_id: number | null;
      }>(
        'SELECT id, status, retry_count, transaction_id FROM payment_attempts WHERE id = $1 FOR UPDATE',
        [attemptId]
      );
      const lockedInvoice = await tx.queryOne<{
        id: number;
        total_kobo: number;
        amount_paid_kobo: number;
        status: string;
      }>(
        'SELECT id, total_kobo, amount_paid_kobo, status FROM invoices WHERE id = $1 FOR UPDATE',
        [invoiceId]
      );

      if (!lockedAttempt || !lockedInvoice) {
        throw new Error('Locked payment records disappeared.');
      }

      // Concurrent worker already settled this attempt while we were calling Remita
      if (lockedAttempt.status === 'VERIFIED') {
        const existingRc = await tx.queryOne<{
          id: number;
          receipt_number: string;
          rrr: string | null;
          internal_ref: string;
          amount: number;
          payment_category: string;
          issued_at: string;
        }>(
          `SELECT id, receipt_number, rrr, internal_ref, amount::FLOAT8 as amount, payment_category, issued_at::TEXT as issued_at
           FROM receipts WHERE internal_ref = $1 LIMIT 1`,
          [internalRef]
        );
        return {
          status: 'VERIFIED' as const,
          alreadySettled: true,
          message: 'Payment already settled concurrently.',
          receipt: existingRc,
        };
      }

      const resolvedRrr = normalized.rrr || storedRrr;
      const nowIso = new Date().toISOString();

      // Record webhook notification audit row if applicable
      if (params.idempotencyKey) {
        await tx.execute(
          `INSERT INTO payment_notifications (
             idempotency_key, transaction_id, invoice_id, payment_attempt_id, rrr,
             status_reported, amount_reported, verified_authenticity, processed, raw_payload, processed_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, TRUE, $9::JSONB, NOW())
           ON CONFLICT (idempotency_key) DO UPDATE
           SET processed = TRUE, invoice_id = EXCLUDED.invoice_id, payment_attempt_id = EXCLUDED.payment_attempt_id, processed_at = NOW()`,
          [
            params.idempotencyKey,
            lockedAttempt.transaction_id,
            invoiceId,
            attemptId,
            resolvedRrr,
            normalized.status,
            koboToNaira(normalized.amountVerifiedKobo || expectedAmountKobo),
            normalized.status === 'VERIFIED',
            JSON.stringify(normalized.rawPayload || {}),
          ]
        );
      }

      if (normalized.status === 'VERIFIED') {
        const receivedKobo = expectedAmountKobo;
        const totalKobo = Number(lockedInvoice.total_kobo);
        const newPaidKobo = Number(lockedInvoice.amount_paid_kobo) + receivedKobo;
        const nextInvStatus = newPaidKobo >= totalKobo ? 'PAID' : 'PARTIALLY_PAID';
        const effectiveSource =
          params.verificationSource ||
          (params.simulateOutcome ? 'DEMO_SANDBOX_VERIFIED' : 'REMITA_STATUS_API');

        await tx.execute(
          `UPDATE payment_attempts
           SET status = 'VERIFIED',
               remita_rrr = COALESCE($1, remita_rrr),
               gateway_status_code = $2,
               provider_response_reference = $3,
               raw_response_payload = $4::JSONB,
               last_checked_at = NOW(),
               verified_at = NOW(),
               next_retry_at = NULL,
               updated_at = NOW()
           WHERE id = $5`,
          [
            resolvedRrr,
            normalized.gatewayStatusCode || '00',
            normalized.providerTransactionReference || resolvedRrr || internalRef,
            JSON.stringify(normalized.rawPayload || {}),
            attemptId,
          ]
        );

        await tx.execute(
          `UPDATE invoices
           SET amount_paid_kobo = $1,
               amount_paid = $2,
               status = $3,
               updated_at = NOW()
           WHERE id = $4`,
          [newPaidKobo, koboToNaira(newPaidKobo), nextInvStatus, invoiceId]
        );

        // Insert immutable verified_payment row
        const vpRow = await tx.queryOne<{ id: number }>(
          `INSERT INTO verified_payments (
             payment_attempt_id, invoice_id, legacy_transaction_id, student_id, applicant_id,
             provider, provider_reference, remita_rrr,
             amount_received, amount_received_kobo, currency,
             payment_channel, payment_date, verification_source, verification_status, verified_by_user_id
           ) VALUES ($1, $2, $3, $4, $5, 'REMITA', $6, $7, $8, $9, 'NGN', $10, $11::TIMESTAMPTZ, $12, 'VERIFIED', $13)
           ON CONFLICT (payment_attempt_id) DO UPDATE SET verification_status = 'VERIFIED'
           RETURNING id`,
          [
            attemptId,
            invoiceId,
            lockedAttempt.transaction_id,
            lookup.student_id ? Number(lookup.student_id) : null,
            lookup.applicant_id ? Number(lookup.applicant_id) : null,
            normalized.providerTransactionReference || `${resolvedRrr || internalRef}`,
            resolvedRrr,
            koboToNaira(receivedKobo),
            receivedKobo,
            normalized.paymentChannel || 'REMITA_ONLINE',
            normalized.paymentDate || nowIso,
            effectiveSource,
            params.actorUserId,
          ]
        );
        const vpId = Number(vpRow!.id);

        // Sync legacy payment_transactions mirror cleanly
        if (lockedAttempt.transaction_id) {
          await tx.execute(
            `UPDATE payment_transactions
             SET status = 'VERIFIED', rrr = COALESCE($1, rrr), gateway_message = $2, verified_at = NOW(), updated_at = NOW()
             WHERE id = $3`,
            [resolvedRrr, normalized.message, Number(lockedAttempt.transaction_id)]
          );
        }

        // Update linked school fee obligation or admission application
        if (lookup.fee_obligation_id) {
          const obStatus = newPaidKobo >= totalKobo ? 'PAID' : 'PARTIALLY_PAID';
          await tx.execute(
            `UPDATE student_fee_obligations
             SET amount_paid = $1, status = $2, updated_at = NOW()
             WHERE id = $3`,
            [koboToNaira(newPaidKobo), obStatus, Number(lookup.fee_obligation_id)]
          );
        } else if (lookup.applicant_id) {
          if (lookup.invoice_type === 'ADMISSION_FEE') {
            await tx.execute(
              `UPDATE admission_applications
               SET application_fee_paid = TRUE,
                   status = CASE WHEN status IN ('DRAFT', 'PAYMENT_PENDING') THEN 'PAYMENT_CONFIRMED' ELSE status END,
                   updated_at = NOW()
               WHERE id = $1`,
              [Number(lookup.applicant_id)]
            );
          } else if (lookup.invoice_type === 'ACCEPTANCE_FEE') {
            await tx.execute(
              `UPDATE admission_applications
               SET acceptance_fee_paid = TRUE, updated_at = NOW()
               WHERE id = $1`,
              [Number(lookup.applicant_id)]
            );
          }
        }

        // Generate Receipt ONLY after verified payment
        const receiptNum = generateReceiptNumber(vpId);
        const periodLabel = [lookup.session_name, lookup.term_name].filter(Boolean).join(' · ') || 'Admissions Cycle';

        const insertedRc = await tx.queryOne<{
          id: number;
          receipt_number: string;
          rrr: string | null;
          internal_ref: string;
          amount: number;
          payment_category: string;
          issued_at: string;
        }>(
          `INSERT INTO receipts (
             receipt_number, transaction_id, verified_payment_id, invoice_id,
             student_id, applicant_id, payer_name, payment_category, amount, rrr, internal_ref,
             payment_channel, academic_period_label, payment_status
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'VERIFIED')
           ON CONFLICT (verified_payment_id) DO UPDATE SET payment_status = 'VERIFIED'
           RETURNING id, receipt_number, rrr, internal_ref, amount::FLOAT8 as amount, payment_category, issued_at::TEXT as issued_at`,
          [
            receiptNum,
            lockedAttempt.transaction_id,
            vpId,
            invoiceId,
            lookup.student_id ? Number(lookup.student_id) : null,
            lookup.applicant_id ? Number(lookup.applicant_id) : null,
            String(lookup.payer_name),
            String(lookup.fee_category),
            koboToNaira(receivedKobo),
            resolvedRrr,
            internalRef,
            normalized.paymentChannel || 'REMITA_ONLINE',
            periodLabel,
          ]
        );

        await tx.execute(
          `UPDATE receipts SET document_location = $1 WHERE id = $2`,
          [`/api/payments/signed-downloads?type=RECEIPT&id=${insertedRc!.id}`, Number(insertedRc!.id)]
        );

        if (lookup.payer_user_id) {
          await tx.execute(
            'INSERT INTO notifications (user_id, title, message, category) VALUES ($1, $2, $3, $4)',
            [
              Number(lookup.payer_user_id),
              'Payment Verified & Receipt Issued',
              `Remita verified NGN ${koboToNaira(receivedKobo).toLocaleString('en-NG')} for ${String(lookup.fee_category)} (Receipt ${receiptNum}).`,
              'FINANCE',
            ]
          );
        }

        return {
          status: 'VERIFIED' as const,
          alreadySettled: false,
          message: `Payment independently verified. Official Receipt ${receiptNum} issued.`,
          receipt: insertedRc,
        };
      }

      // Non-verified outcomes: PENDING, FAILED, EXPIRED, VERIFICATION_UNAVAILABLE
      const nextAttemptStatus: PaymentAttemptStatus = normalized.status;
      if (canTransitionAttemptStatus(lockedAttempt.status as PaymentAttemptStatus, nextAttemptStatus)) {
        const nextRetryCount = Number(lockedAttempt.retry_count || 0) + 1;
        const nextRetryAt =
          nextAttemptStatus === 'PENDING' || nextAttemptStatus === 'VERIFICATION_UNAVAILABLE'
            ? computeNextBackoffDate(nextRetryCount)
            : null;

        await tx.execute(
          `UPDATE payment_attempts
           SET status = $1,
               gateway_status_code = $2,
               failure_reason = $3,
               raw_response_payload = $4::JSONB,
               last_checked_at = NOW(),
               retry_count = $5,
               next_retry_at = $6::TIMESTAMPTZ,
               updated_at = NOW()
           WHERE id = $7`,
          [
            nextAttemptStatus,
            normalized.gatewayStatusCode || null,
            nextAttemptStatus === 'FAILED' || nextAttemptStatus === 'EXPIRED' ? normalized.message : null,
            JSON.stringify(normalized.rawPayload || {}),
            nextRetryCount,
            nextRetryAt,
            attemptId,
          ]
        );

        if (lockedAttempt.transaction_id) {
          await tx.execute(
            `UPDATE payment_transactions
             SET status = $1, gateway_message = $2, updated_at = NOW()
             WHERE id = $3`,
            [nextAttemptStatus, normalized.message, Number(lockedAttempt.transaction_id)]
          );
        }

        // Invoice stays UNPAID / PARTIALLY_PAID if an attempt fails or expires so user can initiate another attempt cleanly!
        if (nextAttemptStatus === 'FAILED' || nextAttemptStatus === 'EXPIRED') {
          const fallbackInvStatus = Number(lockedInvoice.amount_paid_kobo) > 0 ? 'PARTIALLY_PAID' : 'UNPAID';
          await tx.execute(
            'UPDATE invoices SET status = $1, updated_at = NOW() WHERE id = $2',
            [fallbackInvStatus, invoiceId]
          );
        }
      }

      return {
        status: nextAttemptStatus,
        alreadySettled: false,
        message: normalized.message,
        receipt: null,
      };
    });

    await writeAuditLog({
      actorUserId: params.actorUserId,
      actorName: params.actorName,
      action:
        settled.status === 'VERIFIED'
          ? 'REMITA_PAYMENT_VERIFIED'
          : settled.status === 'FAILED'
            ? 'REMITA_PAYMENT_FAILED'
            : settled.status === 'VERIFICATION_UNAVAILABLE'
              ? 'REMITA_VERIFICATION_UNAVAILABLE'
              : 'REMITA_PAYMENT_CHECKED_PENDING',
      entityType: 'payment_attempt',
      entityId: attemptId,
      previousValue: currentAttemptStatus,
      newValue: `${settled.status}${storedRrr ? ` (RRR:${storedRrr})` : ''}`,
      reason: settled.message,
    });

    return {
      status: settled.status,
      alreadySettled: settled.alreadySettled,
      message: settled.message,
      invoiceId,
      invoiceNumber: String(lookup.invoice_number),
      attemptId,
      rrr: storedRrr,
      internalRef,
      verifiedAmount: settled.status === 'VERIFIED' ? koboToNaira(expectedAmountKobo) : undefined,
      receipt: settled.receipt,
    };
  }

  private async loadAlreadySettledSnapshot(
    rrr?: string,
    internalRef?: string
  ): Promise<VerificationResultPayload | null> {
    const row = await runInTransaction(async (tx) =>
      internalRef
        ? tx.queryOne<Record<string, unknown>>(
            `SELECT pa.id as attempt_id, pa.remita_rrr, pa.internal_transaction_reference, pa.expected_amount_kobo,
                    inv.id as invoice_id, inv.invoice_number
             FROM payment_attempts pa JOIN invoices inv ON inv.id = pa.invoice_id
             WHERE pa.internal_transaction_reference = $1 AND pa.status = 'VERIFIED' LIMIT 1`,
            [internalRef]
          )
        : tx.queryOne<Record<string, unknown>>(
            `SELECT pa.id as attempt_id, pa.remita_rrr, pa.internal_transaction_reference, pa.expected_amount_kobo,
                    inv.id as invoice_id, inv.invoice_number
             FROM payment_attempts pa JOIN invoices inv ON inv.id = pa.invoice_id
             WHERE pa.remita_rrr = $1 AND pa.status = 'VERIFIED' LIMIT 1`,
            [rrr || '']
          )
    );
    if (!row) return null;
    const rc = await runInTransaction(async (tx) =>
      tx.queryOne<{
        id: number;
        receipt_number: string;
        rrr: string | null;
        internal_ref: string;
        amount: number;
        payment_category: string;
        issued_at: string;
      }>(
        `SELECT id, receipt_number, rrr, internal_ref, amount::FLOAT8 as amount, payment_category, issued_at::TEXT as issued_at
         FROM receipts WHERE internal_ref = $1 LIMIT 1`,
        [String(row.internal_transaction_reference)]
      )
    );
    return {
      status: 'VERIFIED',
      alreadySettled: true,
      message: 'Already settled.',
      invoiceId: Number(row.invoice_id),
      invoiceNumber: String(row.invoice_number),
      attemptId: Number(row.attempt_id),
      rrr: row.remita_rrr ? String(row.remita_rrr) : null,
      internalRef: String(row.internal_transaction_reference),
      verifiedAmount: koboToNaira(Number(row.expected_amount_kobo || 0)),
      receipt: rc,
    };
  }
}

export const paymentVerificationService = new PaymentVerificationService();
