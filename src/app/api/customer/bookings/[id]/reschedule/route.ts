import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { AccessSchema, rescheduleBooking } from '@/server/modules/booking/booking.service';

const Body = z.object({ access: AccessSchema, holdId: z.string().uuid() });
export const POST = apiRoute<z.infer<typeof Body>, undefined, { id: string }>({ auth: 'optional', body: Body }, async ({ body, user, params, ip }) =>
  rescheduleBooking(body.access, user, { bookingId: params.id, holdId: body.holdId }, ip),
);
