import crypto from 'node:crypto';
import { afterEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../server/db/supabase.ts';
import { createApp } from '../server/app.ts';
import { resolveRemitaServerConfig } from '../server/providers/remita/remita-config.ts';
import { normalizeRemitaStatusResponse } from '../server/providers/remita/remita-status.ts';
import { validateGenerateRrrPayload, verifyWebhookSignature } from '../server/providers/remita/remita-validation.ts';
import { RemitaAdapter } from '../server/providers/remita/remita-adapter.ts';
import { centralPaymentService } from '../server/services/payments/payment-service.ts';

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

  it('generates a real 12-digit RRR for pk_test_ via Remita Checkout /payment/pre (rrrNumber) and treats pre-payment 400 status=99 as PENDING', async () => {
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

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url === 'https://api-checkout.remitademo.net/api/v1/payment/pre') {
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
        payerPhone: '+2348030001111',
        description: 'Admission Application Fee',
      });
      assert.equal(gen.rrr, '912284104951');
      assert.equal(gen.checkoutMode, 'REMITA_CHECKOUT_DEMO');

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

  it('falls back cleanly across endpoints and fails closed if Remita rejects all', async () => {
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

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/api/v1/payment/pre')) {
        return new Response(
          JSON.stringify({ status: '05', message: 'Temporary checkout fallback' }),
          { status: 403, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/payment/charge')) {
        return new Response(
          JSON.stringify({ status: '401', message: 'Use next connect path' }),
          { status: 401, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/payment-engine/payment/initiate')) {
        return new Response(
          JSON.stringify({
            status: '00',
            message: 'RRR generated',
            data: { rrr: '220799679350', paymentIdentifier: 'PAY-999' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch;

    try {
      const res = await adapter.generatePaymentReference({
        internalTransactionReference: 'LHC-TX-2026-CONNECT-02',
        invoiceNumber: 'INV-2026-ADM-002',
        amountKobo: 1500000,
        currency: 'NGN',
        payerName: 'John Doe',
        payerEmail: 'student@heritage.edu.ng',
        payerPhone: '+2348030001111',
        description: 'Admission Application Fee',
      });
      assert.equal(res.rrr, '220799679350');
      assert.equal(res.checkoutMode, 'REMITA_CONNECT_DEMO');

      // Now simulate all endpoints rejecting credentials
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ responseCode: '04', responseMsg: 'AUTHENTICATION_ERROR' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })) as typeof fetch;

      await assert.rejects(
        () =>
          adapter.generatePaymentReference({
            internalTransactionReference: 'LHC-TX-2026-FAIL-03',
            invoiceNumber: 'INV-2026-ADM-003',
            amountKobo: 1500000,
            currency: 'NGN',
            payerName: 'John Doe',
            payerEmail: 'student@heritage.edu.ng',
            payerPhone: '+2348030001111',
            description: 'Admission Application Fee',
          }),
        /REMITA_RRR_GENERATION_FAILED/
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
