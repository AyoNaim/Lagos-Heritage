import { centralPaymentService } from './payment-service.ts';

// Backward-compatible wrapper delegating cleanly to CentralPaymentService
export const paymentService = {
  async initiateFeePayment(params: {
    purposeType: 'STUDENT_FEE' | 'ADMISSION_FEE' | 'ACCEPTANCE_FEE';
    obligationId?: number;
    applicationId?: number;
    invoiceId?: number;
    initiatedByUserId: number;
    payerName: string;
    payerEmail: string;
    payerPhone: string;
    requestedAmount?: number;
  }) {
    return centralPaymentService.initiatePayment(params);
  },

  async verifyAndSettlePayment(params: {
    rrr?: string;
    internalRef?: string;
    actorUserId: number | null;
    actorName: string;
    simulateOutcome?: 'SUCCESS' | 'FAILED' | 'PENDING';
    idempotencyKey?: string;
  }) {
    return centralPaymentService.verifyPayment(params);
  },
};
