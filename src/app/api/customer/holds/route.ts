import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { AccessSchema, createHold } from '@/server/modules/booking/booking.service';

const Body = z.object({ access: AccessSchema, slotId: z.string().uuid() });
export const POST = apiRoute({ auth: 'optional', body: Body, rateLimit: { key: 'holds', limit: 60, windowMs: 60_000 } }, async ({ body, user, ip }) => createHold(body.access, user, body.slotId, ip));
