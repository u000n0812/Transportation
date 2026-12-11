import { createHmac, timingSafeEqual } from 'node:crypto';
import { randomToken } from '../../lib/crypto';
import { env } from '../../config/env';

/**
 * 결제 provider 추상화 (ADR-004).
 * 실서비스 후보: 국내 PG (토스페이먼츠, KG이니시스, NICE페이 등) — 선택 시 공식 API 문서를 재검토한다.
 * 어떤 provider 든 최종 결제 금액은 서버가 DB 기준으로 재검증한다.
 */
export interface PaymentProvider {
  readonly name: string;
  createPayment(args: { paymentId: string; amountKrw: number; orderName: string }): Promise<{ providerPaymentId: string; checkoutUrl: string | null }>;
  confirmPayment(args: { providerPaymentId: string; amountKrw: number; simulateFailure?: boolean }): Promise<{ status: 'CONFIRMED' | 'FAILED'; raw: Record<string, unknown> }>;
  cancelPayment(args: { providerPaymentId: string; reason: string }): Promise<{ ok: boolean }>;
  refundPayment(args: { providerPaymentId: string; amountKrw: number; reason: string; idempotencyKey: string }): Promise<{ ok: boolean; refundId: string }>;
  verifyWebhook(rawBody: string, headers: Headers): boolean;
  parseWebhook(body: unknown): { eventId: string; type: 'PAYMENT_CONFIRMED' | 'PAYMENT_FAILED' | 'PAYMENT_CANCELLED'; providerPaymentId: string; amountKrw: number };
}

export class MockPaymentProvider implements PaymentProvider {
  readonly name = 'mock';
  async createPayment(args: { paymentId: string }) {
    return { providerPaymentId: 'mockpay_' + args.paymentId.replace(/-/g, '').slice(0, 20), checkoutUrl: null };
  }
  async confirmPayment(args: { providerPaymentId: string; amountKrw: number; simulateFailure?: boolean }) {
    if (args.simulateFailure) return { status: 'FAILED' as const, raw: { mock: true, code: 'MOCK_DECLINED' } };
    return { status: 'CONFIRMED' as const, raw: { mock: true, approvedAt: new Date().toISOString(), amount: args.amountKrw } };
  }
  async cancelPayment() {
    return { ok: true };
  }
  async refundPayment() {
    return { ok: true, refundId: 'mockrefund_' + randomToken(8) };
  }
  static sign(rawBody: string, secret = env().PAYMENT_WEBHOOK_SECRET): string {
    return createHmac('sha256', secret).update(rawBody).digest('hex');
  }
  verifyWebhook(rawBody: string, headers: Headers): boolean {
    const sig = headers.get('x-mock-signature') ?? '';
    const expected = MockPaymentProvider.sign(rawBody);
    return sig.length === expected.length && timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  }
  parseWebhook(body: unknown) {
    const b = body as { eventId: string; type: 'PAYMENT_CONFIRMED' | 'PAYMENT_FAILED' | 'PAYMENT_CANCELLED'; providerPaymentId: string; amountKrw: number };
    return { eventId: String(b.eventId), type: b.type, providerPaymentId: String(b.providerPaymentId), amountKrw: Number(b.amountKrw) };
  }
}

export const paymentProvider: PaymentProvider = new MockPaymentProvider();
