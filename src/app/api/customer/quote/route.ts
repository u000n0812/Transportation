import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { AccessSchema, createQuote } from '@/server/modules/booking/booking.service';

const Body = z.object({ access: AccessSchema, slotId: z.string().uuid().nullable().optional() });
export const POST = apiRoute({ auth: 'optional', body: Body }, async ({ body, user }) => createQuote(body.access, user, body.slotId ?? null));
