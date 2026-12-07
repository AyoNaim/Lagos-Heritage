import { useState } from 'react';
import { CheckCircle2, Clock, ShieldCheck, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import { apiFetch, formatNaira } from '../../lib/api.ts';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../ui/dialog.tsx';

export interface ActiveRemitaPayment {
  transactionId: number;
  internalRef: string;
  rrr: string;
  amount: number;
  paymentCategory: string;
  checkoutMode: 'REMITA_LIVE' | 'REMITA_SANDBOX' | 'SERVER_UAT_SANDBOX';
  status: string;
}

interface RemitaCheckoutModalProps {
  payment: ActiveRemitaPayment;
  onClose: () => void;
  onSettled: () => void;
}

export function RemitaCheckoutModal({ payment, onClose, onSettled }: RemitaCheckoutModalProps) {
  const [statusMessage, setStatusMessage] = useState<string>(
    'RRR generated on server. Payment remains PENDING until verified directly with Remita.'
  );
  const [currentStatus, setCurrentStatus] = useState<string>(payment.status);
  const [loading, setLoading] = useState(false);
  const [receiptNumber, setReceiptNumber] = useState<string | null>(null);

  const handleServerVerify = async (simulateOutcome?: 'SUCCESS' | 'FAILED' | 'PENDING') => {
    setLoading(true);
    try {
      const verifyPromise = apiFetch<{
        status: string;
        message: string;
        alreadySettled?: boolean;
        receipt?: { receipt_number: string } | null;
      }>('/api/payments/verify', {
        method: 'POST',
        body: JSON.stringify({
          rrr: payment.rrr,
          internalRef: payment.internalRef,
          simulateOutcome,
        }),
      });

      toast.promise(verifyPromise, {
        loading: 'Verifying Remita RRR status with server...',
        success: (data) =>
          data.status === 'VERIFIED'
            ? `Payment verified! Receipt ${data.receipt?.receipt_number || ''} issued.`
            : `Status updated: ${data.status}`,
        error: (err) => (err instanceof Error ? err.message : 'Verification failed.'),
      });

      const resolved = await verifyPromise;
      setCurrentStatus(resolved.status);
      setStatusMessage(resolved.message);
      if (resolved.receipt?.receipt_number) {
        setReceiptNumber(resolved.receipt.receipt_number);
      }
      if (resolved.status === 'VERIFIED') {
        onSettled();
      }
    } catch {
      // toast handles feedback
    } finally {
      setLoading(false);
    }
  };

  const handleDuplicateWebhookTest = async () => {
    setLoading(true);
    try {
      const webhookPromise = apiFetch<{ message: string; alreadySettled?: boolean; status: string }>(
        '/api/payments/remita/webhook',
        {
          method: 'POST',
          body: JSON.stringify({
            rrr: payment.rrr,
            orderId: payment.internalRef,
            eventId: `UAT-CB-${payment.rrr}`,
            status: 'SUCCESS',
            simulateOutcome: 'SUCCESS',
          }),
        }
      );

      toast.promise(webhookPromise, {
        loading: 'Running idempotent webhook settlement check...',
        success: (data) => data.message,
        error: (err) => (err instanceof Error ? err.message : 'Callback test error.'),
      });

      const resolved = await webhookPromise;
      setCurrentStatus(resolved.status);
      setStatusMessage(resolved.message);
      if (resolved.status === 'VERIFIED') onSettled();
    } catch {
      // toast handles feedback
    } finally {
      setLoading(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <DialogContent className="max-w-lg">
        <DialogHeader className="border-b border-stone-200 pb-3">
          <DialogDescription className="text-xs font-medium text-stone-500">
            Remita Server-Verified Checkout
          </DialogDescription>
          <DialogTitle className="text-lg font-semibold text-stone-900">{payment.paymentCategory}</DialogTitle>
        </DialogHeader>

        <div className="space-y-4 pt-2">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 bg-stone-50 border border-stone-200 rounded-lg p-4">
            <div className="min-w-0">
              <p className="text-xs text-stone-500">Remita Retrieval Ref (RRR)</p>
              <p className="text-base font-mono font-semibold text-stone-900 tabular-nums mt-0.5 break-all">
                {payment.rrr}
              </p>
            </div>
            <div className="min-w-0">
              <p className="text-xs text-[#5F6058]">Verified Fee Amount</p>
              <p className="text-base font-mono font-semibold text-[#14532D] tabular-nums mt-0.5">
                {formatNaira(payment.amount)}
              </p>
            </div>
            <div className="min-w-0">
              <p className="text-xs text-stone-500">Internal Reference</p>
              <p className="text-xs font-mono text-stone-700 mt-0.5 truncate">{payment.internalRef}</p>
            </div>
            <div className="min-w-0">
              <p className="text-xs text-stone-500">Verification Status</p>
              <p className="text-xs font-semibold text-stone-900 mt-0.5 inline-flex items-center gap-1.5">
                {currentStatus === 'VERIFIED' ? (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                    <span className="text-emerald-800">VERIFIED</span>
                  </>
                ) : currentStatus === 'FAILED' ? (
                  <>
                    <XCircle className="w-3.5 h-3.5 text-red-700 shrink-0" />
                    <span className="text-red-800">FAILED</span>
                  </>
                ) : (
                  <>
                    <Clock className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                    <span className="text-amber-800">{currentStatus}</span>
                  </>
                )}
              </p>
            </div>
          </div>

          <div className="text-xs sm:text-sm text-stone-700 leading-relaxed flex items-start gap-2.5 bg-stone-50/60 p-3.5 rounded-lg border border-stone-200">
            <ShieldCheck className="w-4 h-4 text-emerald-800 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <p className="break-words">{statusMessage}</p>
              {receiptNumber && (
                <p className="mt-1 font-mono text-xs text-emerald-800 font-semibold break-all">
                  Official Receipt Issued: {receiptNumber}
                </p>
              )}
            </div>
          </div>

          {payment.checkoutMode === 'SERVER_UAT_SANDBOX' ? (
            <div className="space-y-3 border-t border-[#C8C4BA] pt-4">
              <p className="text-xs text-[#5F6058]">
                Gateway test mode active. Select a settlement response to verify server processing:
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => handleServerVerify('SUCCESS')}
                  className="px-4 py-2.5 bg-[#14532D] text-[#FCFBF8] text-xs sm:text-sm font-medium hover:bg-[#0f3f22] disabled:opacity-50 transition-colors"
                >
                  Confirm Verified Settlement
                </button>
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => handleServerVerify('PENDING')}
                  className="px-4 py-2.5 border border-[#C8C4BA] bg-[#FCFBF8] text-[#292A26] text-xs sm:text-sm font-medium hover:bg-[#EAE5DA] disabled:opacity-50 transition-colors"
                >
                  Check Pending Status
                </button>
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => handleServerVerify('FAILED')}
                  className="px-4 py-2.5 border border-red-300 bg-red-50 text-red-900 text-xs sm:text-sm font-medium hover:bg-red-100 disabled:opacity-50 transition-colors"
                >
                  Simulate Declined Payment
                </button>
                <button
                  type="button"
                  disabled={loading}
                  onClick={handleDuplicateWebhookTest}
                  className="px-4 py-2.5 border border-[#C8C4BA] bg-[#FCFBF8] text-[#292A26] text-xs sm:text-sm font-medium hover:bg-[#EAE5DA] disabled:opacity-50 transition-colors"
                >
                  Verify Receipt Issuance
                </button>
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-end gap-3 border-t border-stone-200 pt-4">
              <button
                type="button"
                disabled={loading}
                onClick={() => handleServerVerify()}
                className="px-4 py-2.5 rounded-lg bg-emerald-900 text-white text-sm font-medium hover:bg-emerald-800 disabled:opacity-50 transition-colors"
              >
                Verify Status with Remita
              </button>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
