import { useState } from 'react';
import { CheckCircle2, Clock, Copy, Download, ExternalLink, ShieldCheck, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import { apiFetch, downloadSignedResource, formatNaira } from '../../lib/api.ts';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../ui/dialog.tsx';

export interface ActiveRemitaPayment {
  invoiceId?: number;
  invoiceNumber?: string;
  attemptId?: number;
  transactionId: number;
  internalRef: string;
  rrr: string | null;
  reusedExistingRrr?: boolean;
  amount: number;
  amountKobo?: number;
  currency?: string;
  paymentCategory: string;
  checkoutMode: string;
  status: string;
  expiresAt?: string | null;
  instructions?: string;
  supportsInlineCheckout?: boolean;
  inlineConfig?: {
    publicKey: string;
    scriptUrl: string;
    transactionId: string;
    amount: number;
    email: string;
    firstName: string;
    lastName: string;
    phoneNumber?: string;
    narration: string;
  } | null;
}

interface RemitaCheckoutModalProps {
  payment: ActiveRemitaPayment;
  onClose: () => void;
  onSettled: () => void;
}

declare global {
  interface Window {
    RmPaymentEngine?: {
      init: (config: Record<string, unknown>) => { showPaymentWidget: () => void };
    };
  }
}

export function RemitaCheckoutModal({ payment, onClose, onSettled }: RemitaCheckoutModalProps) {
  const [statusMessage, setStatusMessage] = useState<string>(
    payment.instructions ||
      (payment.rrr
        ? 'RRR generated on server. Payment remains PENDING until verified directly with Remita.'
        : 'Click Pay via Remita Inline to launch the checkout window. Verification runs automatically on the server afterwards.')
  );
  const [currentStatus, setCurrentStatus] = useState<string>(payment.status);
  const [currentRrr, setCurrentRrr] = useState<string | null>(payment.rrr);
  const [loading, setLoading] = useState(false);
  const [receiptInfo, setReceiptInfo] = useState<{ id: number; receipt_number: string } | null>(null);

  const isDemoSandbox =
    payment.checkoutMode === 'DEMO_SANDBOX' || payment.checkoutMode === 'SERVER_UAT_SANDBOX';

  const handleCopyRrr = async () => {
    if (!currentRrr) return;
    try {
      await navigator.clipboard.writeText(currentRrr);
      toast.success(`Copied RRR ${currentRrr}`);
    } catch {
      toast.info(`RRR: ${currentRrr}`);
    }
  };

  const handleServerVerify = async (
    simulateOutcome?: 'SUCCESS' | 'FAILED' | 'PENDING',
    rrrHint?: string
  ) => {
    setLoading(true);
    try {
      const verifyPromise = apiFetch<{
        status: string;
        message: string;
        rrr?: string | null;
        alreadySettled?: boolean;
        receipt?: { id: number; receipt_number: string } | null;
      }>('/api/payments/verify', {
        method: 'POST',
        body: JSON.stringify({
          rrr: rrrHint || currentRrr || undefined,
          internalRef: payment.internalRef,
          ...(isDemoSandbox && simulateOutcome ? { simulateOutcome } : {}),
        }),
      });

      toast.promise(verifyPromise, {
        loading: 'Verifying Remita payment status with server...',
        success: (data) =>
          data.status === 'VERIFIED'
            ? `Payment verified! Receipt ${data.receipt?.receipt_number || ''} issued.`
            : `Status checked: ${data.status}`,
        error: (err) => (err instanceof Error ? err.message : 'Verification failed.'),
      });

      const resolved = await verifyPromise;
      setCurrentStatus(resolved.status);
      setStatusMessage(resolved.message);
      if (resolved.rrr) {
        setCurrentRrr(resolved.rrr);
      }
      if (resolved.receipt) {
        setReceiptInfo(resolved.receipt);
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

  const handleLaunchInlineCheckout = async () => {
    if (!payment.inlineConfig) return;
    setLoading(true);
    try {
      const { scriptUrl, publicKey, transactionId, amount, email, firstName, lastName, phoneNumber, narration } =
        payment.inlineConfig;

      await new Promise<void>((resolve, reject) => {
        if (window.RmPaymentEngine) {
          resolve();
          return;
        }
        const existing = document.querySelector(`script[src="${scriptUrl}"]`);
        if (existing) {
          existing.addEventListener('load', () => resolve(), { once: true });
          existing.addEventListener('error', () => reject(new Error('Failed to load Remita widget.')), { once: true });
          return;
        }
        const script = document.createElement('script');
        script.src = scriptUrl;
        script.async = true;
        script.onload = () => resolve();
        script.onerror = () => reject(new Error('Unable to load Remita Inline Checkout script.'));
        document.body.appendChild(script);
      });

      if (!window.RmPaymentEngine) {
        throw new Error('Remita Inline engine did not initialize.');
      }

      const handler = window.RmPaymentEngine.init({
        key: publicKey,
        transactionId,
        paymentIdentifier: transactionId,
        customerId: email,
        firstName,
        lastName,
        email,
        ...(phoneNumber ? { phoneNumber } : {}),
        amount,
        currency: payment.currency || 'NGN',
        narration,
        ...(currentRrr
          ? {
              processRrr: true,
              rrr: currentRrr,
              extraData: {
                rrr: currentRrr,
                customFields: [
                  { name: 'rrr', value: currentRrr },
                  { name: 'RRR', value: currentRrr },
                ],
              },
            }
          : {}),
        onSuccess: (response?: { paymentReference?: string; rrr?: string }) => {
          // NEVER trust client widget callback alone — always verify on server
          const rrrHint = response?.rrr || response?.paymentReference || undefined;
          void handleServerVerify(undefined, rrrHint);
        },
        onError: () => {
          toast.info('Checking Remita server status for payment attempt...');
          void handleServerVerify();
        },
        onClose: () => {
          void handleServerVerify();
        },
      });
      handler.showPaymentWidget();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to launch Remita checkout.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <DialogContent className="max-w-lg">
        <DialogHeader className="border-b border-stone-200 pb-3">
          <DialogDescription className="text-xs font-medium text-stone-500">
            Remita Server-Verified Checkout · {payment.checkoutMode}
          </DialogDescription>
          <DialogTitle className="text-lg font-semibold text-stone-900">{payment.paymentCategory}</DialogTitle>
        </DialogHeader>

        <div className="space-y-4 pt-2">
          {payment.reusedExistingRrr && (
            <div className="text-xs bg-amber-50 border border-amber-200 text-amber-900 rounded-lg px-3.5 py-2.5">
              Existing active RRR reused automatically to prevent duplicate charges on this invoice.
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 bg-stone-50 border border-stone-200 rounded-lg p-4">
            <div className="min-w-0">
              <p className="text-xs text-stone-500">Remita Retrieval Ref (RRR)</p>
              <div className="flex items-center gap-2 mt-0.5">
                <p className="text-sm sm:text-base font-mono font-semibold text-stone-900 tabular-nums break-all">
                  {currentRrr || 'Issued in Inline Checkout'}
                </p>
                {currentRrr && (
                  <button
                    type="button"
                    onClick={handleCopyRrr}
                    className="p-1 rounded hover:bg-stone-200 text-stone-600"
                    title="Copy RRR"
                  >
                    <Copy className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
            <div className="min-w-0">
              <p className="text-xs text-[#5F6058]">Verified Invoice Amount</p>
              <p className="text-base font-mono font-semibold text-[#14532D] tabular-nums mt-0.5">
                {formatNaira(payment.amount)}
              </p>
            </div>
            <div className="min-w-0">
              <p className="text-xs text-stone-500">Invoice / Internal Ref</p>
              <p className="text-xs font-mono text-stone-700 mt-0.5 truncate">
                {payment.invoiceNumber ? `${payment.invoiceNumber} · ` : ''}
                {payment.internalRef}
              </p>
            </div>
            <div className="min-w-0">
              <p className="text-xs text-stone-500">Verification Status</p>
              <p className="text-xs font-semibold text-stone-900 mt-0.5 inline-flex items-center gap-1.5">
                {currentStatus === 'VERIFIED' ? (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                    <span className="text-emerald-800">VERIFIED</span>
                  </>
                ) : currentStatus === 'FAILED' || currentStatus === 'EXPIRED' ? (
                  <>
                    <XCircle className="w-3.5 h-3.5 text-red-700 shrink-0" />
                    <span className="text-red-800">{currentStatus}</span>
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
            <div className="min-w-0 space-y-1">
              <p className="break-words">{statusMessage}</p>
              {receiptInfo && (
                <p className="font-mono text-xs text-emerald-800 font-semibold break-all">
                  Official Receipt Issued: {receiptInfo.receipt_number}
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap gap-2">
              {payment.invoiceId && (
                <button
                  type="button"
                  onClick={() =>
                    toast.promise(
                      downloadSignedResource(
                        'INVOICE',
                        payment.invoiceId!,
                        `${payment.invoiceNumber || 'invoice'}.pdf`
                      ),
                      {
                        loading: 'Preparing Invoice PDF...',
                        success: 'Invoice PDF downloaded.',
                        error: (e) => (e instanceof Error ? e.message : 'Download failed.'),
                      }
                    )
                  }
                  className="px-3 py-1.5 rounded border border-stone-300 text-stone-800 font-medium hover:bg-stone-100 inline-flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" /> Invoice PDF
                </button>
              )}
              {receiptInfo && (
                <button
                  type="button"
                  onClick={() =>
                    toast.promise(
                      downloadSignedResource('RECEIPT', receiptInfo.id, `${receiptInfo.receipt_number}.pdf`),
                      {
                        loading: 'Preparing Official Receipt PDF...',
                        success: 'Official Receipt downloaded.',
                        error: (e) => (e instanceof Error ? e.message : 'Download failed.'),
                      }
                    )
                  }
                  className="px-3 py-1.5 rounded bg-emerald-900 text-white font-medium hover:bg-emerald-800 inline-flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" /> Official Receipt PDF
                </button>
              )}
            </div>
          </div>

          {isDemoSandbox ? (
            <div className="space-y-3 border-t border-[#C8C4BA] pt-4">
              <p className="text-xs text-[#5F6058]">
                Non-production Demo Sandbox mode active. Verify server settlement outcome:
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => handleServerVerify('SUCCESS')}
                  className="px-3 py-2.5 bg-[#14532D] text-[#FCFBF8] text-xs font-medium hover:bg-[#0f3f22] disabled:opacity-50 transition-colors"
                >
                  Verify Paid
                </button>
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => handleServerVerify('PENDING')}
                  className="px-3 py-2.5 border border-[#C8C4BA] bg-[#FCFBF8] text-[#292A26] text-xs font-medium hover:bg-[#EAE5DA] disabled:opacity-50 transition-colors"
                >
                  Check Pending
                </button>
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => handleServerVerify('FAILED')}
                  className="px-3 py-2.5 border border-red-300 bg-red-50 text-red-900 text-xs font-medium hover:bg-red-100 disabled:opacity-50 transition-colors"
                >
                  Simulate Decline
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-stone-200 pt-4">
              {payment.supportsInlineCheckout && payment.inlineConfig && currentStatus !== 'VERIFIED' && (
                <button
                  type="button"
                  disabled={loading}
                  onClick={handleLaunchInlineCheckout}
                  className="px-4 py-2.5 rounded-lg bg-[#14532D] text-white text-xs sm:text-sm font-medium hover:bg-emerald-900 disabled:opacity-50 inline-flex items-center gap-1.5"
                >
                  <ExternalLink className="w-4 h-4" /> Pay via Remita Inline
                </button>
              )}
              <button
                type="button"
                disabled={loading}
                onClick={() => handleServerVerify()}
                className="px-4 py-2.5 rounded-lg border border-emerald-900 text-emerald-900 text-xs sm:text-sm font-medium hover:bg-emerald-50 disabled:opacity-50 transition-colors"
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
