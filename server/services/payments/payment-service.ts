import { db, runInTransaction } from '../../db/supabase.ts';
import { writeAuditLog } from '../../lib/security.ts';
import { remitaAdapter } from '../../providers/remita/remita-adapter.ts';
import { sanitizeRemitaMessage } from '../../providers/remita/remita-errors.ts';
import type { RemitaSafeConfigStatus } from '../../providers/remita/remita-types.ts';
import { normalizeNigerianPhoneNumber } from '../../providers/remita/remita-validation.ts';
import { invoiceService } from './invoice-service.ts';
import {
  generateInternalTransactionReference,
  generateReceiptNumber,
  koboToNaira,
  nairaToKobo,
  type AdjustmentType,
  type InitiatePaymentOutput,
  type InvoiceRecord,
} from './payment-types.ts';
import { paymentVerificationService } from './payment-verification.ts';

export class CentralPaymentService {
  async getSafeGatewayConfigStatus(): Promise<RemitaSafeConfigStatus> {
    const settings = await db.queryOne<{ allow_part_payment: boolean }>(
      'SELECT allow_part_payment FROM school_settings WHERE id = 1'
    );
    return remitaAdapter.getSafeConfig(Boolean(settings?.allow_part_payment ?? true));
  }

  async createOrGetInvoice(params: {
    purposeType: 'STUDENT_FEE' | 'ADMISSION_FEE' | 'ACCEPTANCE_FEE';
    obligationId?: number;
    applicationId?: number;
    actorUserId: number;
  }): Promise<InvoiceRecord> {
    if (params.purposeType === 'STUDENT_FEE') {
      if (!params.obligationId) throw new Error('Fee obligation ID is required.');
      return invoiceService.ensureInvoiceForObligation(params.obligationId, db, params.actorUserId);
    }
    if (!params.applicationId) throw new Error('Admission application ID is required.');
    return invoiceService.ensureInvoiceForAdmission(
      params.applicationId,
      params.purposeType,
      db,
      params.actorUserId
    );
  }

  async initiatePayment(params: {
    invoiceId?: number;
    purposeType?: 'STUDENT_FEE' | 'ADMISSION_FEE' | 'ACCEPTANCE_FEE';
    obligationId?: number;
    applicationId?: number;
    initiatedByUserId: number;
    payerName: string;
    payerEmail: string;
    payerPhone: string;
    requestedAmount?: number;
  }): Promise<InitiatePaymentOutput> {
    // 1. Resolve or idempotently create internal invoice BEFORE payment initiation
    let invoice: InvoiceRecord;
    if (params.invoiceId) {
      const found = await invoiceService.getInvoiceById(params.invoiceId);
      if (!found) throw new Error('Invoice not found.');
      invoice = found;
    } else if (params.purposeType) {
      invoice = await this.createOrGetInvoice({
        purposeType: params.purposeType,
        obligationId: params.obligationId,
        applicationId: params.applicationId,
        actorUserId: params.initiatedByUserId,
      });
    } else {
      throw new Error('Invoice ID or payment purpose is required.');
    }

    if (invoice.status === 'PAID') {
      throw new Error(`Invoice ${invoice.invoiceNumber} is already settled.`);
    }
    if (['CANCELLED', 'REFUNDED', 'REVERSED'].includes(invoice.status)) {
      throw new Error(`Invoice ${invoice.invoiceNumber} is ${invoice.status} and cannot be paid.`);
    }

    const balanceDueKobo = invoice.balanceDueKobo;
    if (balanceDueKobo <= 0) {
      throw new Error('Outstanding balance is already zero.');
    }

    // 2. Enforce authoritative server fee amount & school partial-payment policy
    const settings = await db.queryOne<{ allow_part_payment: boolean; min_part_payment_percent: number }>(
      'SELECT allow_part_payment, min_part_payment_percent FROM school_settings WHERE id = 1'
    );
    const schoolAllowsPartPay = Boolean(settings?.allow_part_payment ?? true);
    const minPercent = Number(settings?.min_part_payment_percent ?? 50);

    let payAmountKobo = balanceDueKobo;
    if (invoice.invoiceType === 'ADMISSION_FEE' || invoice.invoiceType === 'ACCEPTANCE_FEE') {
      if (params.requestedAmount !== undefined) {
        const reqKobo = nairaToKobo(params.requestedAmount);
        if (reqKobo !== balanceDueKobo) {
          throw new Error('Admission and acceptance fees must be paid in full.');
        }
      }
    } else if (params.requestedAmount !== undefined) {
      const reqKobo = nairaToKobo(params.requestedAmount);
      if (reqKobo <= 0 || reqKobo > balanceDueKobo) {
        throw new Error(`Requested amount cannot exceed outstanding invoice balance of NGN ${koboToNaira(balanceDueKobo)}.`);
      }
      if (reqKobo < balanceDueKobo) {
        let allowInstalment = schoolAllowsPartPay;
        if (invoice.feeObligationId) {
          const sched = await db.queryOne<{ allow_instalment: boolean }>(
            `SELECT fs.allow_instalment
             FROM student_fee_obligations o
             JOIN fee_schedules fs ON fs.id = o.fee_schedule_id
             WHERE o.id = $1`,
            [invoice.feeObligationId]
          );
          if (sched && sched.allow_instalment === false) {
            allowInstalment = false;
          }
        }
        if (!allowInstalment) {
          throw new Error('Partial payment is not permitted for this fee schedule.');
        }
        const minKobo = Math.round((balanceDueKobo * minPercent) / 100);
        if (reqKobo < minKobo) {
          throw new Error(`Minimum allowed partial instalment is ${minPercent}% (NGN ${koboToNaira(minKobo)}).`);
        }
        payAmountKobo = reqKobo;
      }
    }

    // Validate & normalize Nigerian phone number BEFORE reusing/persisting attempts or contacting Remita
    const normalizedPhone = normalizeNigerianPhoneNumber(params.payerPhone);

    // 3. Check for existing valid UNPAID / non-expired RRR on this invoice for the same amount (RRR Reuse Rule)
    const reusableAttempt = await db.queryOne<Record<string, unknown>>(
      `SELECT pa.*, pa.transaction_id
       FROM payment_attempts pa
       WHERE pa.invoice_id = $1
         AND pa.status IN ('PENDING', 'VERIFICATION_UNAVAILABLE')
         AND pa.remita_rrr IS NOT NULL
         AND pa.expected_amount_kobo = $2
         AND (pa.rrr_expires_at IS NULL OR pa.rrr_expires_at > NOW() + INTERVAL '10 minutes')
       ORDER BY pa.created_at DESC
       LIMIT 1`,
      [invoice.id, payAmountKobo]
    );

    const safeCfg = await this.getSafeGatewayConfigStatus();
    const [firstName = invoice.payerName, ...restNames] = (params.payerName || invoice.payerName).trim().split(/\s+/);
    const lastName = restNames.join(' ') || 'Parent';

    if (reusableAttempt && reusableAttempt.remita_rrr) {
      const reusedRrr = String(reusableAttempt.remita_rrr);
      const internalRef = String(reusableAttempt.internal_transaction_reference);
      return {
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        attemptId: Number(reusableAttempt.id),
        transactionId: Number(reusableAttempt.transaction_id || reusableAttempt.id),
        internalRef,
        rrr: reusedRrr,
        reusedExistingRrr: true,
        amount: koboToNaira(payAmountKobo),
        amountKobo: payAmountKobo,
        currency: 'NGN',
        paymentCategory: invoice.feeCategory,
        checkoutMode: String(reusableAttempt.checkout_mode || safeCfg.profile),
        status: String(reusableAttempt.status),
        expiresAt: reusableAttempt.rrr_expires_at ? String(reusableAttempt.rrr_expires_at) : null,
        instructions:
          'An active Remita Retrieval Reference (RRR) already exists for this invoice. Use this same RRR to complete your payment without duplicating charges.',
        supportsInlineCheckout: safeCfg.supportsInlineCheckout,
        inlineConfig: safeCfg.publicKeyForInline && safeCfg.inlineScriptUrl
          ? {
              publicKey: safeCfg.publicKeyForInline,
              scriptUrl: safeCfg.inlineScriptUrl,
              transactionId: internalRef,
              amount: koboToNaira(payAmountKobo),
              email: params.payerEmail,
              firstName,
              lastName,
              phoneNumber: normalizedPhone,
              narration: invoice.description,
            }
          : null,
      };
    }

    // 4. Persist internal PaymentAttempt + legacy payment_transaction mirror BEFORE calling Remita
    const internalRef = generateInternalTransactionReference();
    const purposeTypeForLegacy =
      invoice.invoiceType === 'ADMISSION_FEE' || invoice.invoiceType === 'ACCEPTANCE_FEE'
        ? invoice.invoiceType
        : 'STUDENT_FEE';

    const createdAttempt = await runInTransaction(async (tx) => {
      const legacyTx = await tx.queryOne<{ id: number }>(
        `INSERT INTO payment_transactions (
           internal_ref, purpose_type, obligation_id, application_id, student_id,
           initiated_by_user_id, payment_category, amount, currency, gateway, payment_method, status, gateway_message
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'NGN', 'REMITA', 'REMITA_ONLINE', 'INITIATED', 'Initializing Remita attempt')
         RETURNING id`,
        [
          internalRef,
          purposeTypeForLegacy,
          invoice.feeObligationId,
          invoice.applicantId,
          invoice.studentId,
          params.initiatedByUserId,
          invoice.feeCategory,
          koboToNaira(payAmountKobo),
        ]
      );
      const txId = Number(legacyTx!.id);

      const attempt = await tx.queryOne<{ id: number }>(
        `INSERT INTO payment_attempts (
           transaction_id, invoice_id, internal_transaction_reference, provider,
           expected_amount, expected_amount_kobo, currency, status, raw_summary, initiated_by_user_id
         ) VALUES ($1, $2, $3, 'REMITA', $4, $5, 'NGN', 'INITIATING', 'Initiating Remita reference', $6)
         RETURNING id`,
        [
          txId,
          invoice.id,
          internalRef,
          koboToNaira(payAmountKobo),
          payAmountKobo,
          params.initiatedByUserId,
        ]
      );

      await tx.execute(
        `UPDATE invoices SET status = 'INITIATING', updated_at = NOW()
         WHERE id = $1 AND status IN ('UNPAID', 'PARTIALLY_PAID', 'FAILED')`,
        [invoice.id]
      );

      return { attemptId: Number(attempt!.id), transactionId: txId };
    });

    // 5. Request RRR from Remita Adapter (fails closed cleanly & records failure on attempt if gateway rejects)
    let rrrResult;
    try {
      rrrResult = await remitaAdapter.generatePaymentReference({
        internalTransactionReference: internalRef,
        invoiceNumber: invoice.invoiceNumber,
        amountKobo: payAmountKobo,
        currency: 'NGN',
        payerName: params.payerName || invoice.payerName,
        payerEmail: params.payerEmail,
        payerPhone: normalizedPhone,
        description: invoice.description,
      });
    } catch (err) {
      const errMsg = sanitizeRemitaMessage(
        err instanceof Error ? err.message : 'Unable to generate Remita RRR.'
      );
      await runInTransaction(async (tx) => {
        await tx.execute(
          `UPDATE payment_attempts
           SET status = 'FAILED', failure_reason = $1, raw_summary = $1, updated_at = NOW()
           WHERE id = $2`,
          [errMsg, createdAttempt.attemptId]
        );
        await tx.execute(
          `UPDATE payment_transactions SET status = 'FAILED', gateway_message = $1, updated_at = NOW() WHERE id = $2`,
          [errMsg, createdAttempt.transactionId]
        );
        await tx.execute(
          `UPDATE invoices
           SET status = CASE WHEN amount_paid_kobo > 0 THEN 'PARTIALLY_PAID' ELSE 'UNPAID' END, updated_at = NOW()
           WHERE id = $1`,
          [invoice.id]
        );
      });
      await writeAuditLog({
        actorUserId: params.initiatedByUserId,
        actorName: params.payerName,
        action: 'REMITA_RRR_GENERATION_FAILED',
        entityType: 'payment_attempt',
        entityId: createdAttempt.attemptId,
        newValue: errMsg,
      });
      throw err;
    }

    // 6. Save RRR on attempt + legacy mirror & mark invoice PENDING
    await runInTransaction(async (tx) => {
      await tx.execute(
        `UPDATE payment_attempts
         SET remita_rrr = $1,
             provider_transaction_id = $2,
             checkout_mode = $3,
             rrr_expires_at = $4::TIMESTAMPTZ,
             status = 'PENDING',
             gateway_status_code = '021',
             raw_summary = $5,
             raw_response_payload = $6::JSONB,
             updated_at = NOW()
         WHERE id = $7`,
        [
          rrrResult.rrr,
          rrrResult.providerTransactionId,
          rrrResult.checkoutMode,
          rrrResult.expiresAt,
          rrrResult.message,
          JSON.stringify(rrrResult.rawPayload || {}),
          createdAttempt.attemptId,
        ]
      );
      await tx.execute(
        `UPDATE payment_transactions
         SET rrr = $1, status = 'PENDING', gateway_message = $2, updated_at = NOW()
         WHERE id = $3`,
        [rrrResult.rrr, rrrResult.message, createdAttempt.transactionId]
      );
      await tx.execute(
        `UPDATE invoices SET status = CASE WHEN amount_paid_kobo > 0 THEN 'PARTIALLY_PAID' ELSE 'PENDING' END, updated_at = NOW()
         WHERE id = $1`,
        [invoice.id]
      );
    });

    await writeAuditLog({
      actorUserId: params.initiatedByUserId,
      actorName: params.payerName,
      action: 'REMITA_RRR_GENERATED',
      entityType: 'payment_attempt',
      entityId: createdAttempt.attemptId,
      newValue: `Invoice:${invoice.invoiceNumber} RRR:${rrrResult.rrr || 'INLINE'} Amount:NGN ${koboToNaira(payAmountKobo)} Mode:${rrrResult.checkoutMode}`,
    });

    return {
      invoiceId: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      attemptId: createdAttempt.attemptId,
      transactionId: createdAttempt.transactionId,
      internalRef,
      rrr: rrrResult.rrr,
      reusedExistingRrr: false,
      amount: koboToNaira(payAmountKobo),
      amountKobo: payAmountKobo,
      currency: 'NGN',
      paymentCategory: invoice.feeCategory,
      checkoutMode: rrrResult.checkoutMode,
      status: 'PENDING',
      expiresAt: rrrResult.expiresAt,
      instructions:
        rrrResult.rrr
          ? 'Use this Remita Retrieval Reference (RRR) to pay via any Nigerian bank branch, internet banking, USSD, or Remita online portal, then return here to confirm verification.'
          : 'Complete payment inside the Remita checkout window. Verification runs automatically on the server before updating your invoice.',
      supportsInlineCheckout: safeCfg.supportsInlineCheckout,
      inlineConfig: safeCfg.publicKeyForInline && safeCfg.inlineScriptUrl
        ? {
            publicKey: safeCfg.publicKeyForInline,
            scriptUrl: safeCfg.inlineScriptUrl,
            transactionId: internalRef,
            amount: koboToNaira(payAmountKobo),
            email: params.payerEmail,
            firstName,
            lastName,
            phoneNumber: normalizedPhone,
            narration: invoice.description,
          }
        : null,
    };
  }

  async verifyPayment(params: {
    rrr?: string;
    internalRef?: string;
    actorUserId: number | null;
    actorName: string;
    simulateOutcome?: 'SUCCESS' | 'FAILED' | 'PENDING';
    idempotencyKey?: string;
  }) {
    return paymentVerificationService.verifyAttemptWithRemita(params);
  }

  async handleRemitaWebhook(params: {
    payload: Record<string, unknown>;
    headers: Record<string, string | string[] | undefined>;
  }) {
    const authCheck = remitaAdapter.validateWebhook(params.payload, params.headers);
    if (!authCheck.authenticated) {
      await writeAuditLog({
        actorUserId: null,
        actorName: 'Remita Webhook Receiver',
        action: 'REMITA_WEBHOOK_REJECTED',
        entityType: 'payment_notification',
        entityId: String(params.payload.rrr || params.payload.orderId || 'unknown'),
        reason: authCheck.reason,
      });
      throw new Error(authCheck.reason);
    }

    const rrr = String(params.payload.rrr || params.payload.RRR || '').trim() || undefined;
    const internalRef =
      String(params.payload.orderId || params.payload.internalRef || params.payload.transactionId || '').trim() || undefined;
    if (!rrr && !internalRef) {
      throw new Error('Webhook payload missing RRR and orderId.');
    }

    const eventId = String(
      params.payload.eventId ||
        `${rrr || ''}:${internalRef || ''}:${params.payload.status || params.payload.responseCode || 'CB'}`
    );

    const simulateOutcome =
      params.payload.simulateOutcome === 'SUCCESS' ||
      params.payload.simulateOutcome === 'FAILED' ||
      params.payload.simulateOutcome === 'PENDING'
        ? params.payload.simulateOutcome
        : undefined;

    return paymentVerificationService.verifyAttemptWithRemita({
      rrr,
      internalRef,
      actorUserId: null,
      actorName: 'Remita Webhook Callback',
      verificationSource: 'REMITA_WEBHOOK',
      simulateOutcome,
      idempotencyKey: eventId,
    });
  }

  async recordManualBankPayment(params: {
    obligationId: number;
    amount: number;
    method: 'BANK_TRANSFER' | 'BANK_TELLER' | 'POS_BURSARY';
    reference: string;
    evidenceNote: string;
    actorUserId: number;
    actorName: string;
  }): Promise<{ txId: number; invoiceId: number; receiptNumber: string; internalRef: string }> {
    const amountKobo = nairaToKobo(params.amount);
    if (amountKobo <= 0) throw new Error('Manual payment amount must be positive.');

    const invoice = await invoiceService.ensureInvoiceForObligation(
      params.obligationId,
      db,
      params.actorUserId
    );
    if (amountKobo > invoice.balanceDueKobo) {
      throw new Error(
        `Reconciliation amount (NGN ${koboToNaira(amountKobo)}) exceeds invoice outstanding balance (NGN ${invoice.balanceDue}).`
      );
    }

    const result = await runInTransaction(async (tx) => {
      const lockedInv = await tx.queryOne<{ id: number; total_kobo: number; amount_paid_kobo: number }>(
        'SELECT id, total_kobo, amount_paid_kobo FROM invoices WHERE id = $1 FOR UPDATE',
        [invoice.id]
      );
      if (!lockedInv) throw new Error('Invoice not found.');

      const internalRef = `LHC-MAN-${Date.now()}`;
      const txRow = await tx.queryOne<{ id: number }>(
        `INSERT INTO payment_transactions (
           internal_ref, purpose_type, obligation_id, student_id, initiated_by_user_id,
           payment_category, amount, gateway, payment_method, status, gateway_message, verified_at
         ) VALUES ($1, 'STUDENT_FEE', $2, $3, $4, $5, $6, 'MANUAL_RECONCILIATION', $7, 'VERIFIED', $8, NOW())
         RETURNING id`,
        [
          internalRef,
          params.obligationId,
          invoice.studentId,
          params.actorUserId,
          invoice.feeCategory,
          koboToNaira(amountKobo),
          params.method,
          `Manually confirmed (${params.reference}) — Not Remita`,
        ]
      );
      const txId = Number(txRow!.id);

      const attemptRow = await tx.queryOne<{ id: number }>(
        `INSERT INTO payment_attempts (
           transaction_id, invoice_id, internal_transaction_reference, provider,
           expected_amount, expected_amount_kobo, currency, status, checkout_mode,
           gateway_status_code, raw_summary, initiated_by_user_id, verified_at
         ) VALUES ($1, $2, $3, 'MANUAL', $4, $5, 'NGN', 'VERIFIED', $6, 'MAN', $7, $8, NOW())
         RETURNING id`,
        [
          txId,
          invoice.id,
          internalRef,
          koboToNaira(amountKobo),
          amountKobo,
          params.method,
          `Manual bank reconciliation (${params.reference})`,
          params.actorUserId,
        ]
      );
      const attemptId = Number(attemptRow!.id);

      const vpRow = await tx.queryOne<{ id: number }>(
        `INSERT INTO verified_payments (
           payment_attempt_id, invoice_id, legacy_transaction_id, student_id,
           provider, provider_reference, amount_received, amount_received_kobo, currency,
           payment_channel, payment_date, verification_source, verification_status, verified_by_user_id
         ) VALUES ($1, $2, $3, $4, 'MANUAL', $5, $6, $7, 'NGN', $8, NOW(), 'MANUAL_BANK_RECONCILIATION', 'VERIFIED', $9)
         RETURNING id`,
        [
          attemptId,
          invoice.id,
          txId,
          invoice.studentId,
          `${params.method}:${params.reference}`,
          koboToNaira(amountKobo),
          amountKobo,
          params.method,
          params.actorUserId,
        ]
      );
      const vpId = Number(vpRow!.id);

      const newPaidKobo = Number(lockedInv.amount_paid_kobo) + amountKobo;
      const nextStatus = newPaidKobo >= Number(lockedInv.total_kobo) ? 'PAID' : 'PARTIALLY_PAID';

      await tx.execute(
        'UPDATE invoices SET amount_paid_kobo = $1, amount_paid = $2, status = $3, updated_at = NOW() WHERE id = $4',
        [newPaidKobo, koboToNaira(newPaidKobo), nextStatus, invoice.id]
      );

      await tx.execute(
        'UPDATE student_fee_obligations SET amount_paid = $1, status = $2, updated_at = NOW() WHERE id = $3',
        [koboToNaira(newPaidKobo), nextStatus, params.obligationId]
      );

      await tx.execute(
        `INSERT INTO financial_adjustments (
           obligation_id, transaction_id, adjustment_type, amount, method, reference, evidence_note, performed_by_user_id
         ) VALUES ($1, $2, 'MANUAL_RECONCILIATION', $3, $4, $5, $6, $7)`,
        [
          params.obligationId,
          txId,
          koboToNaira(amountKobo),
          params.method,
          params.reference,
          params.evidenceNote,
          params.actorUserId,
        ]
      );

      const receiptNumber = generateReceiptNumber(vpId);
      const insertedRc = await tx.queryOne<{ id: number }>(
        `INSERT INTO receipts (
           receipt_number, transaction_id, verified_payment_id, invoice_id,
           student_id, payer_name, payment_category, amount, internal_ref, payment_channel, payment_status
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'VERIFIED')
         RETURNING id`,
        [
          receiptNumber,
          txId,
          vpId,
          invoice.id,
          invoice.studentId,
          `Bursary Confirmed (${params.actorName})`,
          invoice.feeCategory,
          koboToNaira(amountKobo),
          internalRef,
          params.method,
        ]
      );

      await tx.execute(
        `UPDATE receipts SET document_location = $1 WHERE id = $2`,
        [`/api/payments/signed-downloads?type=RECEIPT&id=${insertedRc!.id}`, Number(insertedRc!.id)]
      );

      return { txId, invoiceId: invoice.id, receiptNumber, internalRef };
    });

    await writeAuditLog({
      actorUserId: params.actorUserId,
      actorName: params.actorName,
      action: 'MANUAL_BANK_PAYMENT_RECONCILED',
      entityType: 'invoice',
      entityId: result.invoiceId,
      newValue: `${params.method} Ref:${params.reference} NGN ${koboToNaira(amountKobo)}`,
      reason: params.evidenceNote,
    });

    return result;
  }

  async applyInvoiceAdjustment(params: {
    invoiceId: number;
    adjustmentType: AdjustmentType;
    amount: number; // positive reduces bill for DISCOUNT/SCHOLARSHIP/WAIVER, or signed for CORRECTION
    reason: string;
    actorUserId: number;
    actorName: string;
  }): Promise<InvoiceRecord> {
    if (!params.reason || params.reason.trim().length < 6) {
      throw new Error('Detailed audit reason (at least 6 characters) is mandatory for financial adjustments.');
    }

    const deltaInputKobo = nairaToKobo(Math.abs(params.amount));
    if (deltaInputKobo <= 0 && params.adjustmentType !== 'WAIVER') {
      throw new Error('Adjustment amount must be greater than zero.');
    }

    const updated = await runInTransaction(async (tx) => {
      const inv = await tx.queryOne<{
        id: number;
        fee_obligation_id: number | null;
        subtotal_kobo: number;
        discount_kobo: number;
        adjustment_kobo: number;
        total_kobo: number;
        amount_paid_kobo: number;
        status: string;
      }>('SELECT * FROM invoices WHERE id = $1 FOR UPDATE', [params.invoiceId]);

      if (!inv) throw new Error('Invoice not found.');

      const previousTotalKobo = Number(inv.total_kobo);
      const paidKobo = Number(inv.amount_paid_kobo);

      let newDiscountKobo = Number(inv.discount_kobo);
      let newAdjKobo = Number(inv.adjustment_kobo);
      let recordedAdjKobo = 0;

      if (params.adjustmentType === 'DISCOUNT' || params.adjustmentType === 'SCHOLARSHIP') {
        newDiscountKobo += deltaInputKobo;
        recordedAdjKobo = -deltaInputKobo;
      } else if (params.adjustmentType === 'WAIVER') {
        const remaining = Math.max(0, previousTotalKobo - paidKobo);
        newDiscountKobo += remaining;
        recordedAdjKobo = -remaining;
      } else if (params.adjustmentType === 'CORRECTION') {
        const signedKobo = nairaToKobo(params.amount);
        newAdjKobo += signedKobo;
        recordedAdjKobo = signedKobo;
      } else {
        // REFUND / REVERSED handled cleanly without silently erasing original subtotal
        recordedAdjKobo = -deltaInputKobo;
        newAdjKobo -= deltaInputKobo;
      }

      const newTotalKobo = Math.max(0, Number(inv.subtotal_kobo) - newDiscountKobo + newAdjKobo);
      if (newTotalKobo < paidKobo && params.adjustmentType !== 'REFUND' && params.adjustmentType !== 'REVERSED') {
        throw new Error(
          `Adjustment cannot reduce invoice total (NGN ${koboToNaira(newTotalKobo)}) below amount already verified paid (NGN ${koboToNaira(paidKobo)}).`
        );
      }

      const nextStatus =
        params.adjustmentType === 'REFUND'
          ? 'REFUNDED'
          : params.adjustmentType === 'REVERSED'
            ? 'REVERSED'
            : newTotalKobo <= paidKobo && paidKobo > 0
              ? 'PAID'
              : newTotalKobo === 0 && params.adjustmentType === 'WAIVER'
                ? 'CANCELLED'
                : paidKobo > 0
                  ? 'PARTIALLY_PAID'
                  : 'UNPAID';

      await tx.execute(
        `INSERT INTO invoice_adjustments (
           invoice_id, obligation_id, adjustment_type,
           previous_total_kobo, adjustment_kobo, new_total_kobo,
           previous_total, adjustment_amount, new_total,
           reason, performed_by_user_id
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          params.invoiceId,
          inv.fee_obligation_id,
          params.adjustmentType,
          previousTotalKobo,
          recordedAdjKobo,
          newTotalKobo,
          koboToNaira(previousTotalKobo),
          koboToNaira(recordedAdjKobo),
          koboToNaira(newTotalKobo),
          params.reason.trim(),
          params.actorUserId,
        ]
      );

      await tx.execute(
        `UPDATE invoices
         SET discount_kobo = $1, adjustment_kobo = $2, total_kobo = $3,
             discount = $4, adjustment_amount = $5, total_amount = $6,
             status = $7, updated_at = NOW()
         WHERE id = $8`,
        [
          newDiscountKobo,
          newAdjKobo,
          newTotalKobo,
          koboToNaira(newDiscountKobo),
          koboToNaira(newAdjKobo),
          koboToNaira(newTotalKobo),
          nextStatus,
          params.invoiceId,
        ]
      );

      if (inv.fee_obligation_id) {
        const obStatus =
          nextStatus === 'CANCELLED' ? 'WAIVED' : paidKobo >= newTotalKobo && newTotalKobo > 0 ? 'PAID' : paidKobo > 0 ? 'PARTIALLY_PAID' : 'UNPAID';
        await tx.execute(
          `UPDATE student_fee_obligations
           SET discount_amount = $1, adjustment_amount = $2, status = $3, updated_at = NOW()
           WHERE id = $4`,
          [koboToNaira(newDiscountKobo), koboToNaira(newAdjKobo), obStatus, Number(inv.fee_obligation_id)]
        );
      }

      return invoiceService.getInvoiceById(params.invoiceId, tx);
    });

    await writeAuditLog({
      actorUserId: params.actorUserId,
      actorName: params.actorName,
      action: `INVOICE_ADJUSTMENT_${params.adjustmentType}`,
      entityType: 'invoice',
      entityId: params.invoiceId,
      newValue: `New Total: NGN ${updated?.totalAmount ?? 0}`,
      reason: params.reason,
    });

    return updated!;
  }
}

export const centralPaymentService = new CentralPaymentService();
