import 'dotenv/config';
import { RemitaAdapter } from '../server/providers/remita/remita-adapter.ts';
import {
  resolveRemitaServerConfig,
  validateRemitaServerConfig,
} from '../server/providers/remita/remita-config.ts';
import { RemitaGatewayError } from '../server/providers/remita/remita-errors.ts';
import { generateInternalTransactionReference } from '../server/services/payments/payment-types.ts';

async function main() {
  const cfg = resolveRemitaServerConfig();

  if (cfg.environment !== 'DEMO') {
    console.error(
      `[Remita Manual DEMO Test] Refusing to run live test script while REMITA_ENVIRONMENT is "${cfg.environment}". Set REMITA_ENVIRONMENT=DEMO.`
    );
    process.exit(1);
  }

  try {
    validateRemitaServerConfig(cfg);
  } catch (err) {
    if (err instanceof RemitaGatewayError) {
      console.error(`[Remita Manual DEMO Test] Configuration error (${err.code}): ${err.safeClientMessage}`);
    } else {
      console.error('[Remita Manual DEMO Test] Configuration error:', err instanceof Error ? err.message : err);
    }
    console.error(
      'Set REMITA_PUBLIC_KEY and REMITA_SECRET_KEY (and REMITA_ENVIRONMENT=DEMO) in your environment or .env before running.'
    );
    process.exit(1);
  }

  const adapter = new RemitaAdapter(cfg);
  const internalTransactionReference = generateInternalTransactionReference();
  const samplePhone = process.env.REMITA_TEST_PAYER_PHONE || '+234 802 555 0144';

  console.info(
    JSON.stringify({
      stage: 'starting',
      environment: cfg.environment,
      profile: cfg.profile,
      internalTransactionReference,
      keyPrefix: cfg.publicKey.slice(0, 8) + '...',
    })
  );

  try {
    const generated = await adapter.generatePaymentReference({
      internalTransactionReference,
      invoiceNumber: `INV-DEMO-${Date.now()}`,
      amountKobo: 150000, // NGN 1,500.00
      currency: 'NGN',
      payerName: 'Lagos Heritage Demo Payer',
      payerEmail: 'demo-payer@lagosheritage.edu.ng',
      payerPhone: samplePhone,
      description: 'Remita DEMO Integration Verification Fee',
    });

    console.info(
      JSON.stringify({
        stage: 'rrr_generated',
        ok: generated.ok,
        rrr: generated.rrr,
        checkoutMode: generated.checkoutMode,
        providerTransactionId: generated.providerTransactionId,
        expiresAt: generated.expiresAt,
      })
    );

    if (!generated.rrr) {
      console.error('[Remita Manual DEMO Test] Failed: Remita responded without an RRR.');
      process.exit(1);
    }

    const verify = await adapter.verifyPaymentStatus({
      rrr: generated.rrr,
      internalTransactionReference,
      expectedAmountKobo: 150000,
    });

    console.info(
      JSON.stringify({
        stage: 'status_checked',
        status: verify.status,
        rrr: verify.rrr,
        gatewayStatusCode: verify.gatewayStatusCode,
        message: verify.message,
      })
    );
  } catch (err) {
    if (err instanceof RemitaGatewayError) {
      console.error(
        JSON.stringify({
          stage: 'failed',
          code: err.code,
          statusCode: err.statusCode,
          message: err.safeClientMessage,
          correlationId: err.diagnostics?.correlationId ?? null,
          endpointPath: err.diagnostics?.endpointPath ?? null,
          upstreamHttpStatus: err.diagnostics?.httpStatus ?? null,
        })
      );
    } else {
      console.error('[Remita Manual DEMO Test] Unexpected failure:', err instanceof Error ? err.message : err);
    }
    process.exit(1);
  }
}

main();
