import type {
  NormalizedRemitaStatus,
  RemitaNormalizedVerificationResult,
} from './remita-types.ts';

function toKoboSafe(nairaValue: unknown): number | null {
  if (nairaValue === null || nairaValue === undefined || nairaValue === '') return null;
  const num = Number(nairaValue);
  if (!Number.isFinite(num) || num <= 0) return null;
  return Math.round(num * 100);
}

export function normalizeRemitaStatusResponse(
  rawInput: unknown,
  fallbackRef: { rrr?: string | null; internalRef?: string | null }
): RemitaNormalizedVerificationResult {
  if (!rawInput || typeof rawInput !== 'object') {
    return {
      status: 'VERIFICATION_UNAVAILABLE',
      rrr: fallbackRef.rrr ?? null,
      internalTransactionReference: fallbackRef.internalRef ?? null,
      providerTransactionReference: null,
      amountVerifiedKobo: null,
      currency: 'NGN',
      paymentChannel: 'REMITA',
      paymentDate: null,
      gatewayStatusCode: null,
      message: 'Unexpected empty or non-JSON response from Remita verification service.',
      rawPayload: {},
    };
  }

  const raw = rawInput as Record<string, unknown>;
  const nestedData =
    raw.responseData && typeof raw.responseData === 'object'
      ? (Array.isArray(raw.responseData) ? (raw.responseData[0] as Record<string, unknown>) : (raw.responseData as Record<string, unknown>))
      : raw.data && typeof raw.data === 'object'
        ? (raw.data as Record<string, unknown>)
        : raw;

  const hasDistinctNested = nestedData !== raw;
  const statusCode = String(
    (hasDistinctNested
      ? nestedData.paymentState || nestedData.status || nestedData.responseCode
      : '') ||
      raw.status ||
      raw.responseCode ||
      nestedData.status ||
      nestedData.responseCode ||
      nestedData.paymentState ||
      ''
  )
    .trim()
    .toUpperCase();

  const messageText = String(
    raw.message ||
      raw.responseMsg ||
      nestedData.message ||
      nestedData.responseMsg ||
      nestedData.paymentState ||
      ''
  ).trim();

  const lowerMsg = messageText.toLowerCase();

  let status: NormalizedRemitaStatus = 'PENDING';

  // Remita official documented success codes: '00' / '01' or Checkout paymentState === 'APPROVED'
  if (
    statusCode === '00' ||
    statusCode === '01' ||
    statusCode === 'APPROVED' ||
    statusCode === 'COMPLETED' ||
    statusCode === 'PAID' ||
    statusCode === 'SUCCESS' ||
    statusCode === 'SUCCESSFUL'
  ) {
    status = 'VERIFIED';
  } else if (
    statusCode === '021' ||
    statusCode === '02' ||
    statusCode === 'PENDING' ||
    statusCode === 'PROCESSING' ||
    lowerMsg.includes('pending') ||
    lowerMsg.includes('awaiting')
  ) {
    status = 'PENDING';
  } else if (
    statusCode === 'EXPIRED' ||
    lowerMsg.includes('expired')
  ) {
    status = 'EXPIRED';
  } else if (
    statusCode === '022' ||
    statusCode === '023' ||
    statusCode === '025' ||
    statusCode === '03' ||
    statusCode === 'FAILED' ||
    statusCode === 'DECLINED' ||
    statusCode === 'CANCELLED' ||
    lowerMsg.includes('fail') ||
    lowerMsg.includes('declin') ||
    lowerMsg.includes('insufficient')
  ) {
    status = 'FAILED';
  } else if (!statusCode && !messageText) {
    status = 'VERIFICATION_UNAVAILABLE';
  }

  const rrr = String(
    nestedData.RRR ||
      nestedData.rrr ||
      nestedData.rrrNumber ||
      raw.RRR ||
      raw.rrr ||
      raw.rrrNumber ||
      fallbackRef.rrr ||
      ''
  ).trim() || null;

  const internalRef = String(
    nestedData.orderId ||
      nestedData.transactionId ||
      nestedData.paymentIdentifier ||
      raw.orderId ||
      raw.transactionId ||
      raw.paymentIdentifier ||
      fallbackRef.internalRef ||
      ''
  ).trim() || null;

  const providerRef = String(
    nestedData.transactionRef ||
      nestedData.paymentReference ||
      raw.paymentReference ||
      rrr ||
      ''
  ).trim() || null;

  const amountVerifiedKobo = toKoboSafe(
    nestedData.amount ?? raw.amount ?? nestedData.amountPaid ?? raw.amountPaid
  );

  const currency = String(nestedData.currency || raw.currency || 'NGN').trim().toUpperCase();
  const paymentChannel = String(
    nestedData.channel || nestedData.paymentChannel || raw.paymentChannel || 'REMITA_ONLINE'
  ).trim();
  const paymentDate = String(
    nestedData.paymentDate || nestedData.transactiontime || raw.paymentDate || ''
  ).trim() || null;

  return {
    status,
    rrr,
    internalTransactionReference: internalRef,
    providerTransactionReference: providerRef,
    amountVerifiedKobo,
    currency,
    paymentChannel,
    paymentDate,
    gatewayStatusCode: statusCode || null,
    message:
      messageText ||
      (status === 'VERIFIED'
        ? 'Transaction independently verified by Remita.'
        : status === 'FAILED'
          ? 'Remita confirmed this payment attempt failed.'
          : status === 'EXPIRED'
            ? 'Payment reference has expired on Remita.'
            : 'Transaction is still pending completion on Remita.'),
    rawPayload: raw,
  };
}
