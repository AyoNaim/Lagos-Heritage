import crypto from 'node:crypto';
import { RemitaGatewayError } from './remita-errors.ts';
import type { RemitaGenerateRrrRequest } from './remita-types.ts';

const NIGERIAN_MOBILE_LOCAL_REGEX = /^0(70|71|80|81|90|91)\d{8}$/;
const PLACEHOLDER_PHONE_REGEX = /^0(70|71|80|81|90|91)0{8}$/;

/**
 * Normalizes Nigerian customer phone numbers into 11-digit local format (e.g. 08012345678),
 * matching Remita Checkout / Inline schema expectations.
 * Supports: 08012345678, 2348012345678, +2348012345678, and spaced/dashed variants.
 * Rejects missing, malformed, non-Nigerian, or dummy placeholder numbers cleanly.
 */
export function normalizeNigerianPhoneNumber(rawPhone: string | null | undefined): string {
  const trimmed = typeof rawPhone === 'string' ? rawPhone.trim() : '';
  if (!trimmed) {
    throw new RemitaGatewayError(
      'REMITA_VALIDATION_ERROR',
      'A valid Nigerian customer phone number (e.g. 08012345678 or +2348012345678) is required before initiating payment.',
      400
    );
  }

  const compact = trimmed.replace(/[\s\-().]/g, '');
  if (!/^\+?\d+$/.test(compact)) {
    throw new RemitaGatewayError(
      'REMITA_VALIDATION_ERROR',
      'Customer phone number contains invalid characters. Provide a valid Nigerian number such as 08012345678 or +2348012345678.',
      400
    );
  }

  let local = compact;
  if (compact.startsWith('+234')) {
    const rest = compact.slice(4);
    if (/^0\d{10}$/.test(rest)) {
      local = rest;
    } else if (/^\d{10}$/.test(rest)) {
      local = `0${rest}`;
    } else {
      throw new RemitaGatewayError(
        'REMITA_VALIDATION_ERROR',
        'Invalid Nigerian international phone number format. Expected +234 followed by 10 digits (e.g. +2348012345678).',
        400
      );
    }
  } else if (compact.startsWith('234') && compact.length >= 13) {
    const rest = compact.slice(3);
    if (/^0\d{10}$/.test(rest)) {
      local = rest;
    } else if (/^\d{10}$/.test(rest)) {
      local = `0${rest}`;
    } else {
      throw new RemitaGatewayError(
        'REMITA_VALIDATION_ERROR',
        'Invalid Nigerian phone number format. Expected 234 followed by 10 digits (e.g. 2348012345678).',
        400
      );
    }
  }

  if (!NIGERIAN_MOBILE_LOCAL_REGEX.test(local)) {
    throw new RemitaGatewayError(
      'REMITA_VALIDATION_ERROR',
      'Customer phone number must be a valid 11-digit Nigerian number (e.g. 08012345678, 2348012345678, or +2348012345678).',
      400
    );
  }

  if (PLACEHOLDER_PHONE_REGEX.test(local) || /^(\d)\1{10}$/.test(local)) {
    throw new RemitaGatewayError(
      'REMITA_VALIDATION_ERROR',
      'Placeholder phone numbers are not permitted. Update the account with a real Nigerian customer phone number before initiating payment.',
      400
    );
  }

  return local;
}

export function validateGenerateRrrPayload(req: RemitaGenerateRrrRequest): string {
  if (!req.internalTransactionReference || req.internalTransactionReference.trim().length < 6) {
    throw new RemitaGatewayError(
      'REMITA_VALIDATION_ERROR',
      'Internal transaction reference is required before calling Remita.',
      400
    );
  }
  if (!req.invoiceNumber || req.invoiceNumber.trim().length < 4) {
    throw new RemitaGatewayError(
      'REMITA_VALIDATION_ERROR',
      'Internal invoice number is required before calling Remita.',
      400
    );
  }
  if (!Number.isInteger(req.amountKobo) || req.amountKobo <= 0) {
    throw new RemitaGatewayError(
      'REMITA_VALIDATION_ERROR',
      'Payment amount must be a positive integer in minor currency units (kobo).',
      400
    );
  }
  if (req.currency !== 'NGN') {
    throw new RemitaGatewayError(
      'REMITA_VALIDATION_ERROR',
      'Only Nigerian Naira (NGN) transactions are supported.',
      400
    );
  }
  if (!req.payerName || req.payerName.trim().length < 2) {
    throw new RemitaGatewayError(
      'REMITA_VALIDATION_ERROR',
      'Payer full name is required.',
      400
    );
  }
  if (!req.payerEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(req.payerEmail.trim())) {
    throw new RemitaGatewayError(
      'REMITA_VALIDATION_ERROR',
      'Valid payer email address is required.',
      400
    );
  }
  if (!req.description || req.description.trim().length < 3) {
    throw new RemitaGatewayError(
      'REMITA_VALIDATION_ERROR',
      'Payment description is required.',
      400
    );
  }

  const normalizedPhone = normalizeNigerianPhoneNumber(req.payerPhone);
  req.payerPhone = normalizedPhone;
  return normalizedPhone;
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
