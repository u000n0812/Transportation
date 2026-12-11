import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { AccessSchema } from '@/server/modules/booking/booking.service';
import { createPayment } from '@/server/modules/payments/payment.service';

const Body = z.object({ access: AccessSchema, bookingId: z.string().uuid(), idempotencyKey: z.string().min(8).max(100), amountKrw: z.number().int().min(0).optional() });
export const POST = apiRoute({ auth: 'optional', body: Body }, async ({ body, user, ip }) =>
  createPayment(body.access, user, { bookingId: body.bookingId, idempotencyKey: body.idempotencyKey, clientAmountKrw: body.amountKrw }, ip),
);
