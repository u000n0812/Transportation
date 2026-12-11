import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { AccessSchema, createBooking, CreateBookingSchema } from '@/server/modules/booking/booking.service';

const Body = z.object({ access: AccessSchema }).and(CreateBookingSchema);
export const POST = apiRoute({ auth: 'optional', body: Body }, async ({ body, user, ip }) =>
  createBooking(body.access, user, { holdId: body.holdId, quoteId: body.quoteId, expectedTotalKrw: body.expectedTotalKrw }, ip),
);
