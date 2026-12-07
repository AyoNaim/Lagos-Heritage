import { db, runInTransaction } from '../../db/supabase.ts';
import { writeAuditLog } from '../../lib/security.ts';
import { paymentVerificationService } from './payment-verification.ts';

const MAX_RECONCILE_RETRIES = 12;

export interface ReconciliationSummary {
  runId: number;
  triggerSource: 'SCHEDULED_WORKER' | 'ADMIN_MANUAL' | 'WEBHOOK_SWEEP';
  checkedCount: number;
  verifiedCount: number;
  failedCount: number;
  pendingOrUnavailableCount: number;
  details: Array<{
    attemptId: number;
    internalRef: string;
    rrr: string | null;
    outcome: string;
    message: string;
  }>;
}

export class PaymentReconciliationService {
  private isRunning = false;

  async reconcilePendingAttempts(params: {
    triggerSource: 'SCHEDULED_WORKER' | 'ADMIN_MANUAL' | 'WEBHOOK_SWEEP';
    actorUserId: number | null;
    actorName: string;
    batchSize?: number;
    ignoreBackoff?: boolean;
  }): Promise<ReconciliationSummary> {
    if (this.isRunning) {
      return {
        runId: 0,
        triggerSource: params.triggerSource,
        checkedCount: 0,
        verifiedCount: 0,
        failedCount: 0,
        pendingOrUnavailableCount: 0,
        details: [],
      };
    }

    this.isRunning = true;
    const limit = Math.min(50, Math.max(1, params.batchSize || 20));

    try {
      const runRow = await db.queryOne<{ id: number }>(
        `INSERT INTO reconciliation_runs (trigger_source, actor_user_id)
         VALUES ($1, $2) RETURNING id`,
        [params.triggerSource, params.actorUserId]
      );
      const runId = Number(runRow!.id);

      // Concurrency-safe candidate claim using FOR UPDATE SKIP LOCKED inside a short transaction
      // Marks selected rows as VERIFYING momentarily so another worker will not double-poll Remita
      const claimed = await runInTransaction(async (tx) => {
        const rows = await tx.query<{
          id: number;
          internal_transaction_reference: string;
          remita_rrr: string | null;
        }>(
          `SELECT id, internal_transaction_reference, remita_rrr
           FROM payment_attempts
           WHERE status IN ('PENDING', 'VERIFICATION_UNAVAILABLE')
             AND retry_count < $1
             AND (
               $2 = TRUE
               OR next_retry_at IS NULL
               OR next_retry_at <= NOW()
             )
           ORDER BY last_checked_at ASC NULLS FIRST, initiated_at ASC
           LIMIT $3
           FOR UPDATE SKIP LOCKED`,
          [MAX_RECONCILE_RETRIES, Boolean(params.ignoreBackoff), limit]
        );

        if (rows.length > 0) {
          const ids = rows.map((r) => Number(r.id));
          await tx.execute(
            `UPDATE payment_attempts
             SET status = 'VERIFYING', last_checked_at = NOW(), updated_at = NOW()
             WHERE id = ANY($1::bigint[])`,
            [ids]
          );
        }
        return rows;
      });

      let verifiedCount = 0;
      let failedCount = 0;
      let pendingOrUnavailableCount = 0;
      const details: ReconciliationSummary['details'] = [];

      for (const candidate of claimed) {
        try {
          const result = await paymentVerificationService.verifyAttemptWithRemita({
            rrr: candidate.remita_rrr || undefined,
            internalRef: candidate.internal_transaction_reference,
            actorUserId: params.actorUserId,
            actorName: params.actorName,
            verificationSource: 'REMITA_STATUS_API',
          });

          if (result.status === 'VERIFIED') verifiedCount += 1;
          else if (result.status === 'FAILED' || result.status === 'EXPIRED') failedCount += 1;
          else pendingOrUnavailableCount += 1;

          details.push({
            attemptId: Number(candidate.id),
            internalRef: candidate.internal_transaction_reference,
            rrr: candidate.remita_rrr,
            outcome: result.status,
            message: result.message,
          });
        } catch (err) {
          // Restore out of VERIFYING cleanly with next backoff if Remita call errored unexpectedly
          const msg = err instanceof Error ? err.message : 'Reconciliation check error';
          await db.execute(
            `UPDATE payment_attempts
             SET status = 'VERIFICATION_UNAVAILABLE',
                 retry_count = retry_count + 1,
                 next_retry_at = NOW() + INTERVAL '5 minutes',
                 failure_reason = $1,
                 updated_at = NOW()
             WHERE id = $2 AND status = 'VERIFYING'`,
            [msg, Number(candidate.id)]
          );
          pendingOrUnavailableCount += 1;
          details.push({
            attemptId: Number(candidate.id),
            internalRef: candidate.internal_transaction_reference,
            rrr: candidate.remita_rrr,
            outcome: 'VERIFICATION_UNAVAILABLE',
            message: msg,
          });
        }
      }

      const summaryText = `Checked ${claimed.length}: ${verifiedCount} verified, ${failedCount} failed, ${pendingOrUnavailableCount} pending/unavailable.`;
      await db.execute(
        `UPDATE reconciliation_runs
         SET completed_at = NOW(),
             checked_count = $1,
             verified_count = $2,
             failed_count = $3,
             unavailable_count = $4,
             summary = $5
         WHERE id = $6`,
        [claimed.length, verifiedCount, failedCount, pendingOrUnavailableCount, summaryText, runId]
      );

      if (claimed.length > 0 || params.triggerSource === 'ADMIN_MANUAL') {
        await writeAuditLog({
          actorUserId: params.actorUserId,
          actorName: params.actorName,
          action: 'PAYMENT_RECONCILIATION_RUN',
          entityType: 'reconciliation_run',
          entityId: runId,
          newValue: summaryText,
        });
      }

      return {
        runId,
        triggerSource: params.triggerSource,
        checkedCount: claimed.length,
        verifiedCount,
        failedCount,
        pendingOrUnavailableCount,
        details,
      };
    } finally {
      this.isRunning = false;
    }
  }
}

export const paymentReconciliationService = new PaymentReconciliationService();
