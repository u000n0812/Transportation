import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { AccessSchema, cancelBooking } from '@/server/modules/booking/booking.service';

const Body = z.object({ access: AccessSchema, reason: z.string().trim().min(1).max(200).default('고객 요청') });
export const POST = apiRoute<z.infer<typeof Body>, undefined, { id: string }>({ auth: 'optional', body: Body }, async ({ body, user, params, ip }) =>
  cancelBooking({ access: body.access, user }, params.id, body.reason, ip),
);
