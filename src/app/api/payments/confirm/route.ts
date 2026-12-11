import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { AccessSchema } from '@/server/modules/booking/booking.service';
import { confirmPayment } from '@/server/modules/payments/payment.service';

/** mock 결제 승인. simulateFailure 는 mock provider 에서만 의미가 있다 */
const Body = z.object({ access: AccessSchema, paymentId: z.string().uuid(), simulateFailure: z.boolean().optional() });
export const POST = apiRoute({ auth: 'optional', body: Body, rateLimit: { key: 'pay-confirm', limit: 30, windowMs: 60_000 } }, async ({ body, user, ip }) => {
  const r = await confirmPayment(body.paymentId, { access: body.access, user, simulateFailure: body.simulateFailure, ip });
  return { paymentStatus: r.payment.status, bookingId: r.booking?.id ?? null, bookingStatus: r.booking?.status ?? null, bookingCode: r.booking?.code ?? null };
});
