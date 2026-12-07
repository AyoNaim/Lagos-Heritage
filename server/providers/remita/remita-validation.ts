import crypto from 'node:crypto';
import type { RemitaGenerateRrrRequest } from './remita-types.ts';

export function validateGenerateRrrPayload(req: RemitaGenerateRrrRequest): void {
  if (!req.internalTransactionReference || req.internalTransactionReference.trim().length < 6) {
    throw new Error('Internal transaction reference is required before calling Remita.');
  }
  if (!req.invoiceNumber || req.invoiceNumber.trim().length < 4) {
    throw new Error('Internal invoice number is required before calling Remita.');
  }
  if (!Number.isInteger(req.amountKobo) || req.amountKobo <= 0) {
    throw new Error('Payment amount must be a positive integer in minor currency units (kobo).');
  }
  if (req.currency !== 'NGN') {
    throw new Error('Only Nigerian Naira (NGN) transactions are supported.');
  }
  if (!req.payerName || req.payerName.trim().length < 2) {
    throw new Error('Payer full name is required.');
  }
  if (!req.payerEmail || !req.payerEmail.includes('@')) {
    throw new Error('Valid payer email address is required.');
  }
  if (!req.description || req.description.trim().length < 3) {
    throw new Error('Payment description is required.');
  }
}

export function verifyWebhookSignature(
  rawBodyOrPayload: Record<string, unknown>,
  headers: Record<string, string | string[] | undefined>,
  webhookSecret: string,
  allowUnverifiedInDemo: boolean
): { authenticated: boolean; method: string; reason: string } {
  const sigHeader = String(
    headers['x-remita-signature'] ||
      headers['remita-signature'] ||
      headers['x-webhook-signature'] ||
      ''
  ).trim();

  if (webhookSecret) {
    if (!sigHeader) {
      return {
        authenticated: false,
        method: 'HMAC_SHA256',
        reason: 'Missing webhook signature header while REMITA_WEBHOOK_SECRET is configured.',
      };
    }
    const serialized = JSON.stringify(rawBodyOrPayload);
    const expectedHmac = crypto
      .createHmac('sha256', webhookSecret)
      .update(serialized)
      .digest('hex');

    const sigBuf = Buffer.from(sigHeader.toLowerCase());
    const expBuf = Buffer.from(expectedHmac.toLowerCase());
    if (sigBuf.length === expBuf.length && crypto.timingSafeEqual(sigBuf, expBuf)) {
      return {
        authenticated: true,
        method: 'HMAC_SHA256',
        reason: 'Signature matched server webhook secret.',
      };
    }

    // Also support Remita E-Channel SHA-512 order/rrr verification digest if configured with webhookSecret
    const rrr = String(rawBodyOrPayload.rrr || '');
    const orderId = String(rawBodyOrPayload.orderId || rawBodyOrPayload.transactionRef || '');
    const expectedSha512 = crypto
      .createHash('sha512')
      .update(`${rrr}${orderId}${webhookSecret}`)
      .digest('hex');
    const shaBuf = Buffer.from(expectedSha512.toLowerCase());
    if (sigBuf.length === shaBuf.length && crypto.timingSafeEqual(sigBuf, shaBuf)) {
      return {
        authenticated: true,
        method: 'SHA512_TXN_DIGEST',
        reason: 'Remita SHA-512 transaction digest matched.',
      };
    }

    return {
      authenticated: false,
      method: 'SIGNATURE_MISMATCH',
      reason: 'Webhook cryptographic signature did not match.',
    };
  }

  // Without webhook secret, never trust webhook body on its own:
  // Caller MUST independently re-verify RRR via Remita Status API before accepting payment.
  return {
    authenticated: allowUnverifiedInDemo,
    method: 'INDEPENDENT_API_REVERIFICATION',
    reason:
      'Webhook notification received; payment will only be confirmed after independent Remita status API check.',
  };
}
