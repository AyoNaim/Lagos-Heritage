import crypto from 'node:crypto';

export type InvoiceStatus =
  | 'DRAFT'
  | 'UNPAID'
  | 'INITIATING'
  | 'PENDING'
  | 'VERIFYING'
  | 'PARTIALLY_PAID'
  | 'PAID'
  | 'FAILED'
  | 'EXPIRED'
  | 'CANCELLED'
  | 'REFUNDED'
  | 'REVERSED';

export type PaymentAttemptStatus =
  | 'INITIATING'
  | 'PENDING'
  | 'VERIFYING'
  | 'VERIFIED'
  | 'FAILED'
  | 'EXPIRED'
  | 'CANCELLED'
  | 'VERIFICATION_UNAVAILABLE';

export type InvoiceType =
  | 'ADMISSION_FEE'
  | 'ACCEPTANCE_FEE'
  | 'TUITION'
  | 'ADDITIONAL_CHARGE';

export type AdjustmentType =
  | 'DISCOUNT'
  | 'SCHOLARSHIP'
  | 'WAIVER'
  | 'CORRECTION'
  | 'REFUND'
  | 'REVERSED';

export interface InvoiceRecord {
  id: number;
  invoiceNumber: string;
  applicantId: number | null;
  studentId: number | null;
  feeObligationId: number | null;
  admissionPeriodId: number | null;
  academicSessionId: number | null;
  academicPeriodId: number | null;
  payerUserId: number | null;
  payerName: string;
  payerEmail: string | null;
  feeCategory: string;
  invoiceType: InvoiceType;
  description: string;
  subtotalKobo: number;
  discountKobo: number;
  adjustmentKobo: number;
  totalKobo: number;
  amountPaidKobo: number;
  balanceDueKobo: number;
  subtotal: number;
  discount: number;
  adjustmentAmount: number;
  totalAmount: number;
  amountPaid: number;
  balanceDue: number;
  currency: 'NGN';
  issuedAt: string;
  dueAt: string;
  status: InvoiceStatus;
  activeAttempt?: {
    id: number;
    internalTransactionReference: string;
    remitaRrr: string | null;
    expectedAmount: number;
    status: PaymentAttemptStatus;
    checkoutMode: string | null;
    rrrExpiresAt: string | null;
  } | null;
}

export interface InitiatePaymentOutput {
  invoiceId: number;
  invoiceNumber: string;
  attemptId: number;
  transactionId: number;
  internalRef: string;
  rrr: string | null;
  reusedExistingRrr: boolean;
  amount: number;
  amountKobo: number;
  currency: 'NGN';
  paymentCategory: string;
  checkoutMode: string;
  status: string;
  expiresAt: string | null;
  instructions: string;
  supportsInlineCheckout: boolean;
  inlineConfig: {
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

/**
 * Authoritative financial math in integer minor currency units (kobo).
 * 1 NGN = 100 kobo. Avoids IEEE-754 floating-point drift.
 */
export function nairaToKobo(naira: number | string): number {
  const str = String(naira ?? '0').trim();
  if (!/^-?\d+(\.\d+)?$/.test(str)) {
    throw new Error(`Invalid monetary amount format: "${str}"`);
  }
  const negative = str.startsWith('-');
  const unsigned = negative ? str.slice(1) : str;
  const [wholePart, fracPart = ''] = unsigned.split('.');
  const paddedFrac = (fracPart + '00').slice(0, 2);
  const kobo = Number(wholePart) * 100 + Number(paddedFrac);
  if (!Number.isSafeInteger(kobo)) {
    throw new Error('Monetary amount exceeds safe integer kobo bounds.');
  }
  return negative ? -kobo : kobo;
}

export function koboToNaira(kobo: number): number {
  return Number((kobo / 100).toFixed(2));
}

export function generateInternalTransactionReference(): string {
  const stamp = Date.now().toString(36).toUpperCase();
  const entropy = crypto.randomBytes(4).toString('hex').toUpperCase();
  return `LHC-TX-${stamp}-${entropy}`;
}

export function generateInvoiceNumber(prefix: 'ADM' | 'ACC' | 'TUI' | 'ADD'): string {
  const year = new Date().getFullYear();
  const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `INV-${year}-${prefix}-${suffix}`;
}

export function generateReceiptNumber(verifiedPaymentId: number): string {
  const year = new Date().getFullYear();
  return `LHC-RCP-${year}-${String(verifiedPaymentId).padStart(6, '0')}`;
}

export function calculateBalanceKobo(totalKobo: number, paidKobo: number): number {
  return Math.max(0, totalKobo - paidKobo);
}

const VALID_ATTEMPT_TRANSITIONS: Record<PaymentAttemptStatus, PaymentAttemptStatus[]> = {
  INITIATING: ['PENDING', 'FAILED', 'CANCELLED', 'VERIFICATION_UNAVAILABLE'],
  PENDING: ['VERIFYING', 'VERIFIED', 'FAILED', 'EXPIRED', 'CANCELLED', 'VERIFICATION_UNAVAILABLE'],
  VERIFYING: ['VERIFIED', 'PENDING', 'FAILED', 'EXPIRED', 'VERIFICATION_UNAVAILABLE'],
  VERIFICATION_UNAVAILABLE: ['VERIFYING', 'VERIFIED', 'PENDING', 'FAILED', 'EXPIRED'],
  VERIFIED: ['VERIFIED'],
  FAILED: ['FAILED'],
  EXPIRED: ['EXPIRED'],
  CANCELLED: ['CANCELLED'],
};

export function canTransitionAttemptStatus(
  fromStatus: PaymentAttemptStatus,
  toStatus: PaymentAttemptStatus
): boolean {
  return (VALID_ATTEMPT_TRANSITIONS[fromStatus] || []).includes(toStatus);
}

export function computeNextBackoffDate(retryCount: number): string {
  // Exponential backoff: 2m, 4m, 8m, 16m, 32m, 64m (capped at 120 minutes)
  const minutes = Math.min(120, Math.pow(2, Math.max(1, retryCount)));
  return new Date(Date.now() + minutes * 60_000).toISOString();
}
