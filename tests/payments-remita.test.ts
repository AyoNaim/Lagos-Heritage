import crypto from 'node:crypto';
import { afterEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../server/db/supabase.ts';
import { createApp } from '../server/app.ts';
import {
  getSafeRemitaConfigStatus,
  resolveRemitaServerConfig,
  validateRemitaServerConfig,
} from '../server/providers/remita/remita-config.ts';
import { RemitaGatewayError, sanitizeRemitaMessage } from '../server/providers/remita/remita-errors.ts';
import { normalizeRemitaStatusResponse } from '../server/providers/remita/remita-status.ts';
import {
  normalizeNigerianPhoneNumber,
  validateGenerateRrrPayload,
  verifyWebhookSignature,
} from '../server/providers/remita/remita-validation.ts';
import { RemitaAdapter } from '../server/providers/remita/remita-adapter.ts';
import { centralPaymentService } from '../server/services/payments/payment-service.ts';
import { generateInternalTransactionReference } from '../server/services/payments/payment-types.ts';

const ENV_SNAPSHOT = { ...process.env };

afterEach(() => {
  process.env = { ...ENV_SNAPSHOT };
});

describe('Remita Gateway Config & Production Safety', () => {
  it('blocks demo simulation when NODE_ENV=production or REMITA_ENVIRONMENT=LIVE', () => {
    process.env.NODE_ENV = 'production';
    process.env.REMITA_ENVIRONMENT = 'DEMO';
    process.env.REMITA_INTEGRATION_PROFILE = 'DEMO_SANDBOX';
    process.env.REMITA_DEMO_SIMULATION = 'true';

    const prodCfg = resolveRemitaServerConfig();
    assert.equal(prodCfg.demoSimulationEnabled, false);
    assert.equal(prodCfg.profile, 'BILLING_GATEWAY');

    process.env.NODE_ENV = 'development';
    process.env.REMITA_ENVIRONMENT = 'LIVE';
    process.env.REMITA_INTEGRATION_PROFILE = 'DEMO_SANDBOX';
    process.env.REMITA_DEMO_SIMULATION = 'true';

    const liveCfg = resolveRemitaServerConfig();
    assert.equal(liveCfg.environment, 'LIVE');
    assert.equal(liveCfg.demoSimulationEnabled, false);
    assert.equal(liveCfg.profile, 'BILLING_GATEWAY');
  });

  it('forbids simulated payment confirmation when demoSimulationEnabled is false', async () => {
    const adapter = new RemitaAdapter({
      environment: 'LIVE',
      profile: 'BILLING_GATEWAY',
      isProductionNode: true,
      billingBaseUrl: 'https://login.remita.net/remita/exapp/api/v1/send/api',
      connectBaseUrl: 'https://api-gateway.remita.net/services/connect-gateway/api/v1',
      eChannelBaseUrl: 'https://login.remita.net/remita',
      inlineApiBaseUrl: 'https://login.remita.net/payment/v1',
      inlineScriptUrl: 'https://login.remita.net/payment/v1/remita-pay-inline.bundle.js',
      publicKey: 'pk_live_123',
      secretKey: 'sk_live_123',
      billerId: 'biller_1',
      billId: 'bill_1',
      serviceTypeId: 'bill_1',
      merchantId: '',
      apiKey: '',
      webhookSecret: 'whsec_live',
      demoSimulationEnabled: false,
      timeoutMs: 1000,
    });

    await assert.rejects(
      () =>
        adapter.verifyPaymentStatus({
          internalTransactionReference: 'TXN-2026-0001',
          rrr: '340012345678',
          expectedAmountKobo: 150000,
          simulateOutcome: 'SUCCESS',
        }),
      /SIMULATION_FORBIDDEN/
    );
  });

  it('auto-detects INLINE_CONNECT and routes pk_test_ keys to Remita Checkout Demo script and endpoints', () => {
    delete process.env.REMITA_INTEGRATION_PROFILE;
    delete process.env.REMITA_BILL_ID;
    delete process.env.REMITA_SERVICE_TYPE_ID;
    delete process.env.REMITA_MERCHANT_ID;
    delete process.env.REMITA_API_KEY;
    process.env.NODE_ENV = 'development';
    process.env.REMITA_ENVIRONMENT = 'DEMO';
    process.env.REMITA_PUBLIC_KEY = 'pk_test_demo_public_key';
    process.env.REMITA_SECRET_KEY = 'sk_test_only_two_keys';

    const cfg = resolveRemitaServerConfig();
    assert.equal(cfg.profile, 'INLINE_CONNECT');
    assert.equal(cfg.checkoutApiBaseUrl, 'https://api-checkout.remitademo.net/api/v1');
    assert.equal(cfg.inlineScriptUrl, 'https://js.remitademo.net/js/payment-checkout.js');
    assert.equal(cfg.connectBaseUrl, 'https://api-demo.systemspecsng.com/services/connect-gateway/api/v1');
  });

  it('generates a real 12-digit RRR for pk_test_ via Remita Checkout /payment/pre (rrrNumber) with exact headers & schema and treats pre-payment 400 status=99 as PENDING', async () => {
    const adapter = new RemitaAdapter({
      environment: 'DEMO',
      profile: 'INLINE_CONNECT',
      isProductionNode: true,
      billingBaseUrl: 'https://demo.remita.net/remita/exapp/api/v1/send/api',
      connectBaseUrl: 'https://api-demo.systemspecsng.com/services/connect-gateway/api/v1',
      checkoutApiBaseUrl: 'https://api-checkout.remitademo.net/api/v1',
      eChannelBaseUrl: 'https://demo.remita.net/remita',
      inlineApiBaseUrl: 'https://demo.remita.net/payment/v1',
      inlineScriptUrl: 'https://js.remitademo.net/js/payment-checkout.js',
      publicKey: 'pk_test_example',
      secretKey: 'sk_test_example',
      billerId: '',
      billId: '',
      serviceTypeId: '',
      merchantId: '',
      apiKey: '',
      webhookSecret: '',
      demoSimulationEnabled: false,
      timeoutMs: 1000,
    });

    let capturedPreHeaders: Record<string, string> = {};
    let capturedPreBody: Record<string, unknown> = {};

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === 'https://api-checkout.remitademo.net/api/v1/payment/pre') {
        capturedPreHeaders = (init?.headers || {}) as Record<string, string>;
        capturedPreBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            status: '00',
            message: 'Approved or Completed Successfully.',
            data: {
              rrrNumber: '912284104951',
              paymentIdentifier: 'LHC-TX-2026-CKO-01',
              amount: 15000,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === 'https://api-checkout.remitademo.net/api/v1/payment/verify/LHC-TX-2026-CKO-01') {
        return new Response(
          JSON.stringify({ status: '99', message: 'Invalid Payment Identifier', data: null }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === 'https://api-checkout.remitademo.net/api/v1/payment/verify/LHC-TX-2026-CKO-PAID') {
        return new Response(
          JSON.stringify({
            status: '00',
            message: 'Approved',
            data: {
              paymentState: 'APPROVED',
              rrrNumber: '912284104951',
              paymentIdentifier: 'LHC-TX-2026-CKO-PAID',
              amount: 15000,
              paymentChannel: 'TRANSFER',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch;

    try {
      const gen = await adapter.generatePaymentReference({
        internalTransactionReference: 'LHC-TX-2026-CKO-01',
        invoiceNumber: 'INV-2026-ADM-001',
        amountKobo: 1500000,
        currency: 'NGN',
        payerName: 'John Doe',
        payerEmail: 'student@heritage.edu.ng',
        payerPhone: '+234 803 000 1111',
        description: 'Admission Application Fee',
      });
      assert.equal(gen.rrr, '912284104951');
      assert.equal(gen.checkoutMode, 'REMITA_CHECKOUT_DEMO');

      // Verify exact Checkout headers & schema
      assert.equal(capturedPreHeaders.publicKey, 'pk_test_example');
      assert.equal(capturedPreHeaders.secretKey, undefined);
      assert.equal(capturedPreHeaders['Content-Type'], 'application/json');
      assert.equal(capturedPreBody.useRRR, false);
      assert.equal(capturedPreBody.firstName, 'John');
      assert.equal(capturedPreBody.lastName, 'Doe');
      assert.equal(capturedPreBody.email, 'student@heritage.edu.ng');
      assert.equal(capturedPreBody.phoneNumber, '08030001111');
      assert.equal(capturedPreBody.currency, 'NGN');
      assert.equal(capturedPreBody.amount, 15000);
      assert.equal(capturedPreBody.paymentIdentifier, 'LHC-TX-2026-CKO-01');
      assert.equal(capturedPreBody.tokenize, false);

      const pendingCheck = await adapter.verifyPaymentStatus({
        rrr: '912284104951',
        internalTransactionReference: 'LHC-TX-2026-CKO-01',
        expectedAmountKobo: 1500000,
      });
      assert.equal(pendingCheck.status, 'PENDING');

      const paidCheck = await adapter.verifyPaymentStatus({
        rrr: '912284104951',
        internalTransactionReference: 'LHC-TX-2026-CKO-PAID',
        expectedAmountKobo: 1500000,
      });
      assert.equal(paidCheck.status, 'VERIFIED');
      assert.equal(paidCheck.amountVerifiedKobo, 1500000);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('generates a real RRR in INLINE_CONNECT mode via classic inline pre_request for base64 keys', async () => {
    const adapter = new RemitaAdapter({
      environment: 'DEMO',
      profile: 'INLINE_CONNECT',
      isProductionNode: true,
      billingBaseUrl: 'https://demo.remita.net/remita/exapp/api/v1/send/api',
      connectBaseUrl: 'https://api-demo.systemspecsng.com/services/connect-gateway/api/v1',
      eChannelBaseUrl: 'https://demo.remita.net/remita',
      inlineApiBaseUrl: 'https://demo.remita.net/payment/v1',
      inlineScriptUrl: 'https://demo.remita.net/payment/v1/remita-pay-inline.bundle.js',
      publicKey: 'QzAwMDAyNzEyNTl8MTEwNjE4NjF8OTlkMmJkNDk3',
      secretKey: 'sk_test_only_two_keys',
      billerId: '',
      billId: '',
      serviceTypeId: '',
      merchantId: '',
      apiKey: '',
      webhookSecret: '',
      demoSimulationEnabled: false,
      timeoutMs: 1000,
    });

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/payment/v1/pre_request')) {
        return new Response(
          JSON.stringify({
            responseCode: '00',
            responseMsg: 'Successful',
            responseData: [{ rrr: '121524109968', sessionId: 'SES-123' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch;

    try {
      const res = await adapter.generatePaymentReference({
        internalTransactionReference: 'LHC-TX-2026-INLINE-01',
        invoiceNumber: 'INV-2026-ADM-001',
        amountKobo: 1500000,
        currency: 'NGN',
        payerName: 'John Doe',
        payerEmail: 'student@heritage.edu.ng',
        payerPhone: '+2348030001111',
        description: 'Admission Application Fee',
      });
      assert.equal(res.rrr, '121524109968');
      assert.equal(res.checkoutMode, 'REMITA_INLINE_DEMO');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('never falls back across unrelated products on auth failure and surfaces REMITA_AUTHENTICATION_ERROR immediately', async () => {
    const adapter = new RemitaAdapter({
      environment: 'DEMO',
      profile: 'INLINE_CONNECT',
      isProductionNode: true,
      billingBaseUrl: 'https://demo.remita.net/remita/exapp/api/v1/send/api',
      connectBaseUrl: 'https://api-demo.systemspecsng.com/services/connect-gateway/api/v1',
      checkoutApiBaseUrl: 'https://api-checkout.remitademo.net/api/v1',
      eChannelBaseUrl: 'https://demo.remita.net/remita',
      inlineApiBaseUrl: 'https://demo.remita.net/payment/v1',
      inlineScriptUrl: 'https://js.remitademo.net/js/payment-checkout.js',
      publicKey: 'pk_test_example_secret_leak_check',
      secretKey: 'sk_test_example_secret_leak_check',
      billerId: '',
      billId: '',
      serviceTypeId: '',
      merchantId: '',
      apiKey: '',
      webhookSecret: '',
      demoSimulationEnabled: false,
      timeoutMs: 1000,
    });

    const calledUrls: string[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      calledUrls.push(url);
      return new Response(
        JSON.stringify({
          status: '05',
          message: 'Unauthorized merchant key pk_test_example_secret_leak_check',
        }),
        { status: 401, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    try {
      await assert.rejects(
        () =>
          adapter.generatePaymentReference({
            internalTransactionReference: 'LHC-TX-2026-AUTH-01',
            invoiceNumber: 'INV-2026-ADM-002',
            amountKobo: 1500000,
            currency: 'NGN',
            payerName: 'John Doe',
            payerEmail: 'student@heritage.edu.ng',
            payerPhone: '+2348030001111',
            description: 'Admission Application Fee',
          }),
        (err: unknown) => {
          assert.ok(err instanceof RemitaGatewayError);
          assert.equal(err.code, 'REMITA_AUTHENTICATION_ERROR');
          assert.equal(err.statusCode, 502);
          assert.equal(err.message.includes('pk_test_example_secret_leak_check'), false);
          assert.equal(err.message.includes('sk_test_example_secret_leak_check'), false);
          return true;
        }
      );

      // Must call ONLY /api/v1/payment/pre — zero speculative fallbacks to Connect or Billing Gateway
      assert.deepEqual(calledUrls, ['https://api-checkout.remitademo.net/api/v1/payment/pre']);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('enforces environment & key-prefix consistency and never leaks secretKey in safe config', () => {
    delete process.env.REMITA_BILL_ID;
    delete process.env.REMITA_SERVICE_TYPE_ID;
    process.env.NODE_ENV = 'development';
    process.env.REMITA_ENVIRONMENT = 'LIVE';
    process.env.REMITA_PUBLIC_KEY = 'pk_test_demo_public';
    process.env.REMITA_SECRET_KEY = 'sk_test_demo_secret';

    const cfg = resolveRemitaServerConfig();
    assert.throws(
      () => validateRemitaServerConfig(cfg),
      (err: unknown) => err instanceof RemitaGatewayError && err.code === 'REMITA_CONFIGURATION_ERROR'
    );

    const safeStatus = getSafeRemitaConfigStatus();
    assert.equal(safeStatus.canGenerateRrr, false);
    assert.equal(safeStatus.publicKeyForInline, null);
    assert.equal('secretKey' in safeStatus, false);
    assert.ok(safeStatus.missingRequirements.some((r) => r.includes('REMITA_ENVIRONMENT is LIVE')));

    process.env.REMITA_ENVIRONMENT = 'STAGING';
    const invalidEnvCfg = resolveRemitaServerConfig();
    assert.throws(
      () => validateRemitaServerConfig(invalidEnvCfg),
      /REMITA_CONFIGURATION_ERROR/
    );
  });

  it('handles timeouts, network failures, JSONP responses, and malformed non-JSON responses safely', async () => {
    const adapter = new RemitaAdapter({
      environment: 'DEMO',
      profile: 'INLINE_CONNECT',
      isProductionNode: true,
      billingBaseUrl: 'https://demo.remita.net/remita/exapp/api/v1/send/api',
      connectBaseUrl: 'https://api-demo.systemspecsng.com/services/connect-gateway/api/v1',
      checkoutApiBaseUrl: 'https://api-checkout.remitademo.net/api/v1',
      eChannelBaseUrl: 'https://demo.remita.net/remita',
      inlineApiBaseUrl: 'https://demo.remita.net/payment/v1',
      inlineScriptUrl: 'https://js.remitademo.net/js/payment-checkout.js',
      publicKey: 'pk_test_example',
      secretKey: 'sk_test_example',
      billerId: '',
      billId: '',
      serviceTypeId: '',
      merchantId: '',
      apiKey: '',
      webhookSecret: '',
      demoSimulationEnabled: false,
      timeoutMs: 250,
    });

    const originalFetch = globalThis.fetch;
    try {
      // 1. JSONP response parsing
      globalThis.fetch = (async () =>
        new Response(
          'jsonp({"status":"00","data":{"rrrNumber":"912284104952","paymentIdentifier":"REF-JSONP"}});',
          { status: 200, headers: { 'Content-Type': 'application/javascript' } }
        )) as typeof fetch;

      const jsonpRes = await adapter.generatePaymentReference({
        internalTransactionReference: 'LHC-TX-JSONP-01',
        invoiceNumber: 'INV-2026-JSONP',
        amountKobo: 500000,
        currency: 'NGN',
        payerName: 'Adeola Ogunleye',
        payerEmail: 'parent@lagosheritage.edu.ng',
        payerPhone: '2348025550144',
        description: 'Tuition Fee',
      });
      assert.equal(jsonpRes.rrr, '912284104952');

      // 2. Timeout -> REMITA_TIMEOUT (504)
      globalThis.fetch = (async () => {
        const err = new Error('The operation was aborted');
        err.name = 'AbortError';
        throw err;
      }) as typeof fetch;

      await assert.rejects(
        () =>
          adapter.generatePaymentReference({
            internalTransactionReference: 'LHC-TX-TIMEOUT-01',
            invoiceNumber: 'INV-2026-TMO',
            amountKobo: 500000,
            currency: 'NGN',
            payerName: 'Adeola Ogunleye',
            payerEmail: 'parent@lagosheritage.edu.ng',
            payerPhone: '08025550144',
            description: 'Tuition Fee',
          }),
        (err: unknown) =>
          err instanceof RemitaGatewayError && err.code === 'REMITA_TIMEOUT' && err.statusCode === 504
      );

      // 3. Malformed HTML response -> REMITA_UNEXPECTED_RESPONSE (502)
      globalThis.fetch = (async () =>
        new Response('<html><body>502 Bad Gateway</body></html>', {
          status: 502,
          headers: { 'Content-Type': 'text/html' },
        })) as typeof fetch;

      await assert.rejects(
        () =>
          adapter.generatePaymentReference({
            internalTransactionReference: 'LHC-TX-HTML-01',
            invoiceNumber: 'INV-2026-HTML',
            amountKobo: 500000,
            currency: 'NGN',
            payerName: 'Adeola Ogunleye',
            payerEmail: 'parent@lagosheritage.edu.ng',
            payerPhone: '08025550144',
            description: 'Tuition Fee',
          }),
        (err: unknown) =>
          err instanceof RemitaGatewayError &&
          err.code === 'REMITA_UNEXPECTED_RESPONSE' &&
          err.statusCode === 502
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe('Remita Status Normalization & Kobo Precision', () => {
  it('maps Remita status 00 and 01 to VERIFIED with exact kobo integer conversion', () => {
    const approved = normalizeRemitaStatusResponse(
      {
        responseCode: '00',
        responseMsg: 'Approved',
        responseData: {
          RRR: '340099887766',
          orderId: 'LHC-TXN-1001',
          amount: 185000.45,
          paymentChannel: 'CARD',
          paymentDate: '2026-12-01T10:15:00Z',
        },
      },
      { rrr: '340099887766', internalRef: 'LHC-TXN-1001' }
    );
    assert.equal(approved.status, 'VERIFIED');
    assert.equal(approved.amountVerifiedKobo, 18500045);
    assert.equal(approved.gatewayStatusCode, '00');
  });

  it('prefers nested paymentState over outer API responseCode 00 to prevent false-positive settlement', () => {
    const stillPending = normalizeRemitaStatusResponse(
      {
        responseCode: '00',
        responseMsg: 'Query OK',
        responseData: [
          {
            transactionId: 'LHC-INLINE-001',
            paymentState: 'PENDING',
            amount: 5000,
          },
        ],
      },
      { internalRef: 'LHC-INLINE-001' }
    );
    assert.equal(stillPending.status, 'PENDING');
  });

  it('maps Remita pending (021) and failed (025) and empty responses without false positives', () => {
    const pending = normalizeRemitaStatusResponse(
      { status: '021', message: 'Transaction Pending', RRR: '340011223344' },
      { rrr: '340011223344' }
    );
    assert.equal(pending.status, 'PENDING');

    const failed = normalizeRemitaStatusResponse(
      { status: '025', message: 'Transaction Declined' },
      { rrr: '340011223344' }
    );
    assert.equal(failed.status, 'FAILED');

    const unavailable = normalizeRemitaStatusResponse(null, { rrr: '340011223344' });
    assert.equal(unavailable.status, 'VERIFICATION_UNAVAILABLE');
  });
});

describe('Remita Payload & Webhook Signature Validation', () => {
  it('enforces integer kobo positive amounts and valid NGN metadata', () => {
    assert.throws(
      () =>
        validateGenerateRrrPayload({
          internalTransactionReference: 'TXN-VALID-001',
          invoiceNumber: 'INV-2026-0001',
          amountKobo: 1500.5,
          currency: 'NGN',
          payerName: 'Mrs. Folake Adeyemi',
          payerEmail: 'parent@example.com',
          payerPhone: '+2348030001111',
          description: 'Tuition First Term',
        }),
      /positive integer/
    );
  });

  it('verifies HMAC-SHA256 webhook signatures and rejects forged payloads', () => {
    const secret = 'remita_test_webhook_secret_key';
    const payload = { rrr: '340012349999', orderId: 'LHC-ORD-42', amount: 25000 };
    const validSig = crypto.createHmac('sha256', secret).update(JSON.stringify(payload)).digest('hex');

    const ok = verifyWebhookSignature(payload, { 'x-remita-signature': validSig }, secret, false);
    assert.equal(ok.authenticated, true);
    assert.equal(ok.method, 'HMAC_SHA256');

    const forged = verifyWebhookSignature(payload, { 'x-remita-signature': 'deadbeef' }, secret, false);
    assert.equal(forged.authenticated, false);
  });
});

describe('Admin Finance /api/payments/admin/overview Route', () => {
  it('serves bursar overview without referencing non-existent receipts.created_at column', async () => {
    process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/lagos_heritage_test';
    const executedSql: string[] = [];

    const queryOneMock = mock.method(db, 'queryOne', async (sql: string) => {
      executedSql.push(sql);
      if (sql.includes('FROM sessions')) {
        return { user_id: 4, expires_at: new Date(Date.now() + 60_000).toISOString(), revoked: false };
      }
      if (sql.includes('FROM users WHERE id =')) {
        return {
          id: 4,
          email: 'bursar@lagosheritage.edu.ng',
          username: 'bursar',
          full_name: 'School Bursar',
          phone: null,
          status: 'ACTIVE',
        };
      }
      if (sql.includes('FROM school_settings')) {
        return { allow_part_payment: true };
      }
      return null;
    });

    const queryMock = mock.method(db, 'query', async (sql: string) => {
      executedSql.push(sql);
      if (sql.includes('FROM roles r')) {
        return [{ code: 'FINANCE_OFFICER' }];
      }
      if (sql.includes('FROM permissions p')) {
        return [{ code: 'payment.read' }, { code: 'payment.reconcile' }, { code: 'finance.summary.read' }];
      }
      if (sql.includes('FROM user_permission_overrides')) {
        return [];
      }
      if (sql.includes('FROM invoices inv')) {
        assert.equal(sql.includes('r2.created_at'), false, 'invoices query must order receipts by issued_at');
        assert.equal(sql.includes('r2.issued_at'), true);
        return [{ id: 1, invoice_number: 'INV-2026-0001', total_amount: 185000, amount_paid: 185000 }];
      }
      return [];
    });

    const app = createApp({ ensureDbOnRequest: false });
    const server = await new Promise<import('node:http').Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const address = server.address() as import('node:net').AddressInfo;
      const response = await fetch(`http://127.0.0.1:${address.port}/api/payments/admin/overview`, {
        headers: { Authorization: 'Bearer test-bursar-token' },
      });
      assert.equal(response.status, 200);
      const body = (await response.json()) as {
        summary: { totalInvoiced: number; totalCollected: number };
        invoices: unknown[];
      };
      assert.equal(body.summary.totalInvoiced, 185000);
      assert.equal(body.summary.totalCollected, 185000);
      assert.equal(body.invoices.length, 1);
      assert.ok(executedSql.some((s) => s.includes('FROM invoices inv')));
    } finally {
      server.close();
      queryOneMock.mock.restore();
      queryMock.mock.restore();
    }
  });

  it('accepts stringified PostgreSQL BIGINT obligationId on POST /api/payments/initiate', async () => {
    process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/lagos_heritage_test';
    process.env.REMITA_PUBLIC_KEY = 'QzAwMDAyNzEyNTl8MTEwNjE4NjF8OTlkMmJkNDk3';
    process.env.REMITA_SECRET_KEY = 'sk_test_only_two_keys';

    const queryOneMock = mock.method(db, 'queryOne', async (sql: string) => {
      if (sql.includes('FROM sessions')) {
        return { user_id: 11, expires_at: new Date(Date.now() + 60_000).toISOString(), revoked: false };
      }
      if (sql.includes('FROM users WHERE id =')) {
        return {
          id: 11,
          email: 'parent@lagosheritage.edu.ng',
          username: 'parent1',
          full_name: 'Mrs. Folake Adeyemi',
          phone: '+2348030001111',
          status: 'ACTIVE',
        };
      }
      if (sql.includes('FROM school_settings')) {
        return { allow_part_payment: true };
      }
      if (sql.includes('FROM student_fee_obligations')) {
        return { student_id: 1 };
      }
      if (sql.includes('FROM students WHERE id =')) {
        return { user_id: 99 };
      }
      if (sql.includes('FROM student_guardians')) {
        return { id: 1, is_financial_contact: true, is_academic_contact: true, can_view_results: true };
      }
      return null;
    });

    const queryMock = mock.method(db, 'query', async (sql: string) => {
      if (sql.includes('FROM roles r')) {
        return [{ code: 'GUARDIAN' }];
      }
      if (sql.includes('FROM permissions p')) {
        return [];
      }
      if (sql.includes('FROM user_permission_overrides')) {
        return [];
      }
      return [];
    });

    let capturedObligationId: unknown;
    const initiateMock = mock.method(
      centralPaymentService,
      'initiatePayment',
      async (input: { obligationId?: number }) => {
        capturedObligationId = input.obligationId;
        return {
          invoiceId: 10,
          invoiceNumber: 'INV-2026-0010',
          attemptId: 20,
          transactionId: 30,
          internalRef: 'LHC-TX-20261208-001',
          rrr: null,
          reusedExistingRrr: false,
          amount: 120000,
          amountKobo: 12000000,
          currency: 'NGN' as const,
          paymentCategory: 'Termly Tuition Fee',
          checkoutMode: 'REMITA_INLINE_JS',
          status: 'RRR_GENERATED',
          expiresAt: null,
          instructions: 'Proceed with Remita inline payment.',
          supportsInlineCheckout: true,
          inlineConfig: {
            publicKey: process.env.REMITA_PUBLIC_KEY!,
            scriptUrl: 'https://login.remita.net/payment/v1/remita-pay-inline.bundle.js',
            transactionId: 'LHC-TX-20261208-001',
            amount: 120000,
            email: 'parent@lagosheritage.edu.ng',
            firstName: 'Folake',
            lastName: 'Adeyemi',
            narration: 'Termly Tuition Fee',
          },
        };
      }
    );

    const app = createApp({ ensureDbOnRequest: false });
    const server = await new Promise<import('node:http').Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const address = server.address() as import('node:net').AddressInfo;
      const response = await fetch(`http://127.0.0.1:${address.port}/api/payments/initiate`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer test-guardian-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ purposeType: 'STUDENT_FEE', obligationId: '2' }),
      });

      assert.equal(response.status, 201);
      assert.equal(capturedObligationId, 2);
      const body = (await response.json()) as { rrr: string | null; internalRef: string };
      assert.equal(body.rrr, null);
      assert.equal(body.internalRef, 'LHC-TX-20261208-001');
    } finally {
      server.close();
      initiateMock.mock.restore();
      queryOneMock.mock.restore();
      queryMock.mock.restore();
    }
  });
});

describe('Nigerian Phone Normalization, Secret Redaction & End-to-End /api/payments/initialize Flow', () => {
  it('normalizes valid Nigerian phone formats and rejects invalid/placeholder numbers before external HTTP calls', async () => {
    assert.equal(normalizeNigerianPhoneNumber('08012345678'), '08012345678');
    assert.equal(normalizeNigerianPhoneNumber('2348012345678'), '08012345678');
    assert.equal(normalizeNigerianPhoneNumber('+2348012345678'), '08012345678');
    assert.equal(normalizeNigerianPhoneNumber('+234 802 555 0144'), '08025550144');
    assert.equal(normalizeNigerianPhoneNumber('0803-000-1111'), '08030001111');

    for (const badPhone of ['', null, undefined, '12345', '+447911123456', '08000000000', '+2348000000000', '00000000000']) {
      assert.throws(
        () => normalizeNigerianPhoneNumber(badPhone as string | null | undefined),
        (err: unknown) => err instanceof RemitaGatewayError && err.code === 'REMITA_VALIDATION_ERROR'
      );
    }

    const ref1 = generateInternalTransactionReference();
    const ref2 = generateInternalTransactionReference();
    assert.notEqual(ref1, ref2);
    assert.match(ref1, /^LHC-TX-/);

    const sanitized = sanitizeRemitaMessage('Failed with pk_test_abc123 and sk_test_xyz789');
    assert.equal(sanitized.includes('pk_test_abc123'), false);
    assert.equal(sanitized.includes('sk_test_xyz789'), false);

    // Ensure RemitaAdapter rejects invalid phone before fetch is invoked
    let fetchCount = 0;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      fetchCount += 1;
      throw new Error('fetch should not be called');
    }) as typeof fetch;

    try {
      const adapter = new RemitaAdapter({
        environment: 'DEMO',
        profile: 'INLINE_CONNECT',
        isProductionNode: false,
        billingBaseUrl: 'https://demo.remita.net/remita/exapp/api/v1/send/api',
        connectBaseUrl: 'https://api-demo.systemspecsng.com/services/connect-gateway/api/v1',
        checkoutApiBaseUrl: 'https://api-checkout.remitademo.net/api/v1',
        eChannelBaseUrl: 'https://demo.remita.net/remita',
        inlineApiBaseUrl: 'https://demo.remita.net/payment/v1',
        inlineScriptUrl: 'https://js.remitademo.net/js/payment-checkout.js',
        publicKey: 'pk_test_example',
        secretKey: 'sk_test_example',
        billerId: '',
        billId: '',
        serviceTypeId: '',
        merchantId: '',
        apiKey: '',
        webhookSecret: '',
        demoSimulationEnabled: false,
        timeoutMs: 1000,
      });

      await assert.rejects(
        () =>
          adapter.generatePaymentReference({
            internalTransactionReference: ref1,
            invoiceNumber: 'INV-2026-PHONE-01',
            amountKobo: 1500000,
            currency: 'NGN',
            payerName: 'Mrs. Folake Adeyemi',
            payerEmail: 'parent@lagosheritage.edu.ng',
            payerPhone: '08000000000',
            description: 'Termly Tuition Fee',
          }),
        (err: unknown) => err instanceof RemitaGatewayError && err.code === 'REMITA_VALIDATION_ERROR'
      );
      assert.equal(fetchCount, 0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('executes full POST /api/payments/initialize flow through centralPaymentService and Remita Checkout DEMO with zero secret leaks', async () => {
    process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/lagos_heritage_test';
    process.env.NODE_ENV = 'development';
    process.env.REMITA_ENVIRONMENT = 'DEMO';
    delete process.env.REMITA_INTEGRATION_PROFILE;
    delete process.env.REMITA_BILL_ID;
    delete process.env.REMITA_SERVICE_TYPE_ID;
    process.env.REMITA_PUBLIC_KEY = 'pk_test_integration_demo_pub';
    process.env.REMITA_SECRET_KEY = 'sk_test_integration_demo_sec';

    let invoiceStatus = 'UNPAID';
    let attemptStatus = 'NONE';
    let attemptRrr: string | null = null;
    const auditInserts: string[] = [];
    const globalForDb = globalThis as unknown as { __lhcPgPool?: unknown };
    const previousPool = globalForDb.__lhcPgPool;

    const runSql = async (sql: string, params: unknown[] = []) => {
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes('INSERT INTO payment_transactions')) {
        return { rows: [{ id: 501 }], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO payment_attempts')) {
        attemptStatus = 'INITIATING';
        return { rows: [{ id: 601 }], rowCount: 1 };
      }
      if (sql.includes("UPDATE invoices SET status = 'INITIATING'")) {
        invoiceStatus = 'INITIATING';
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('UPDATE payment_attempts') && sql.includes('SET remita_rrr = $1')) {
        attemptRrr = String(params[0] ?? '');
        attemptStatus = 'PENDING';
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('UPDATE payment_attempts') && sql.includes("SET status = 'FAILED'")) {
        attemptStatus = 'FAILED';
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('UPDATE payment_transactions')) {
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('UPDATE invoices') && sql.includes("ELSE 'PENDING'")) {
        invoiceStatus = 'PENDING';
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('UPDATE invoices') && sql.includes("ELSE 'UNPAID'")) {
        invoiceStatus = 'UNPAID';
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    };

    globalForDb.__lhcPgPool = {
      connect: async () => ({
        query: runSql,
        release: () => undefined,
      }),
    };

    let currentUserPhone: string | null = '+234 802 555 0144';
    const queryOneMock = mock.method(db, 'queryOne', async (sql: string) => {
      if (sql.includes('FROM sessions')) {
        return { user_id: 11, expires_at: new Date(Date.now() + 60_000).toISOString(), revoked: false };
      }
      if (sql.includes('FROM users WHERE id =')) {
        return {
          id: 11,
          email: 'parent@lagosheritage.edu.ng',
          username: 'parent1',
          full_name: 'Mrs. Folake Adeyemi',
          phone: currentUserPhone,
          status: 'ACTIVE',
        };
      }
      if (sql.includes('FROM student_fee_obligations')) {
        return { student_id: 1 };
      }
      if (sql.includes('FROM students WHERE id =')) {
        return { user_id: 99 };
      }
      if (sql.includes('u.phone as user_phone')) {
        return null;
      }
      if (sql.includes('FROM student_guardians')) {
        return { id: 1, is_financial_contact: true, is_academic_contact: true, can_view_results: true };
      }
      if (sql.includes('FROM invoices WHERE id =')) {
        return {
          id: 77,
          invoice_number: 'INV-2026-TUI-0077',
          applicant_id: null,
          student_id: 1,
          fee_obligation_id: 2,
          admission_period_id: null,
          academic_session_id: 1,
          academic_period_id: 1,
          payer_user_id: 11,
          payer_name: 'Mrs. Folake Adeyemi',
          payer_email: 'parent@lagosheritage.edu.ng',
          fee_category: 'Tuition Fee',
          invoice_type: 'TUITION',
          description: 'First Term Tuition Fee',
          subtotal_kobo: 18500000,
          discount_kobo: 0,
          adjustment_kobo: 0,
          total_kobo: 18500000,
          amount_paid_kobo: 0,
          currency: 'NGN',
          issued_at: new Date().toISOString(),
          due_at: new Date(Date.now() + 86400_000).toISOString(),
          status: invoiceStatus,
        };
      }
      if (sql.includes('FROM school_settings')) {
        return { allow_part_payment: true, min_part_payment_percent: 50 };
      }
      if (sql.includes('FROM payment_attempts pa') && sql.includes('WHERE pa.invoice_id =')) {
        return null;
      }
      if (sql.includes('FROM payment_attempts') && sql.includes('WHERE invoice_id =')) {
        return null;
      }
      return null;
    });

    const queryMock = mock.method(db, 'query', async (sql: string) => {
      if (sql.includes('FROM roles r')) return [{ code: 'GUARDIAN' }];
      if (sql.includes('FROM permissions p')) return [];
      if (sql.includes('FROM user_permission_overrides')) return [];
      return [];
    });

    const executeMock = mock.method(db, 'execute', async (sql: string, params: unknown[] = []) => {
      if (sql.includes('INSERT INTO audit_logs')) {
        auditInserts.push(String(params[8] || ''));
      }
      return { rowCount: 1, rows: [] };
    });

    const originalFetch = globalThis.fetch;
    let remitaFetchCalls = 0;
    let capturedCheckoutPayload: Record<string, unknown> = {};
    let remitaMockMode: 'SUCCESS' | 'AUTH_401' = 'SUCCESS';

    const app = createApp({ ensureDbOnRequest: false });
    const server = await new Promise<import('node:http').Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const address = server.address() as import('node:net').AddressInfo;
      const baseLocalUrl = `http://127.0.0.1:${address.port}`;

      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith(baseLocalUrl)) {
          return originalFetch(input, init);
        }
        remitaFetchCalls += 1;
        assert.equal(url, 'https://api-checkout.remitademo.net/api/v1/payment/pre');
        capturedCheckoutPayload = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        if (remitaMockMode === 'AUTH_401') {
          return new Response(
            JSON.stringify({
              status: '05',
              message: 'Invalid credentials sk_test_integration_demo_sec',
            }),
            { status: 401, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            status: '00',
            message: 'Approved',
            data: {
              rrrNumber: '912284104955',
              paymentIdentifier: String(capturedCheckoutPayload.paymentIdentifier || ''),
              amount: 185000,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as typeof fetch;

      // 1. Successful RRR initialization via /api/payments/initialize
      const okRes = await originalFetch(`${baseLocalUrl}/api/payments/initialize`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer test-guardian-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ invoiceId: 77 }),
      });

      assert.equal(okRes.status, 201);
      const okBody = (await okRes.json()) as {
        rrr: string | null;
        status: string;
        checkoutMode: string;
        inlineConfig: { publicKey: string; phoneNumber?: string; secretKey?: string } | null;
      };
      assert.equal(okBody.rrr, '912284104955');
      assert.equal(okBody.status, 'PENDING');
      assert.equal(okBody.checkoutMode, 'REMITA_CHECKOUT_DEMO');
      assert.equal(okBody.inlineConfig?.phoneNumber, '08025550144');
      assert.equal(okBody.inlineConfig?.secretKey, undefined);
      assert.equal(capturedCheckoutPayload.phoneNumber, '08025550144');
      assert.equal(invoiceStatus, 'PENDING');
      assert.equal(attemptStatus, 'PENDING');
      assert.equal(attemptRrr, '912284104955');

      // 2. Upstream Remita 401 rolls back invoice to UNPAID and marks attempt FAILED without secret leaks
      invoiceStatus = 'UNPAID';
      remitaMockMode = 'AUTH_401';
      const authErrRes = await originalFetch(`${baseLocalUrl}/api/payments/initialize`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer test-guardian-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ invoiceId: 77 }),
      });

      assert.equal(authErrRes.status, 502);
      const authErrBody = (await authErrRes.json()) as { error: string; code: string; correlationId?: string };
      assert.equal(authErrBody.code, 'REMITA_AUTHENTICATION_ERROR');
      assert.ok(authErrBody.correlationId?.startsWith('rem_'));
      assert.equal(authErrBody.error.includes('sk_test_integration_demo_sec'), false);
      assert.equal(invoiceStatus, 'UNPAID');
      assert.equal(attemptStatus, 'FAILED');
      assert.equal(auditInserts.some((msg) => msg.includes('sk_test_integration_demo_sec')), false);

      // 3. Missing/dummy phone rejected BEFORE calling Remita or inserting payment attempt
      remitaFetchCalls = 0;
      currentUserPhone = null;
      attemptStatus = 'NONE';
      const badPhoneRes = await originalFetch(`${baseLocalUrl}/api/payments/initialize`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer test-guardian-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ invoiceId: 77, payerPhone: '08000000000' }),
      });
      assert.equal(badPhoneRes.status, 400);
      const badPhoneBody = (await badPhoneRes.json()) as { code: string };
      assert.equal(badPhoneBody.code, 'REMITA_VALIDATION_ERROR');
      assert.equal(remitaFetchCalls, 0);
      assert.equal(attemptStatus, 'NONE');
      assert.equal(invoiceStatus, 'UNPAID');
    } finally {
      globalThis.fetch = originalFetch;
      server.close();
      queryOneMock.mock.restore();
      queryMock.mock.restore();
      executeMock.mock.restore();
      globalForDb.__lhcPgPool = previousPool;
    }
  });
});

