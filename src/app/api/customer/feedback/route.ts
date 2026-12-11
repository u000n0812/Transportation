import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { AccessSchema, submitFeedback } from '@/server/modules/booking/booking.service';

const Body = z.object({ access: AccessSchema, score: z.number().int().min(0).max(10), comment: z.string().trim().max(500).nullable().optional() });
export const POST = apiRoute({ auth: 'optional', body: Body }, async ({ body, user }) => submitFeedback(body.access, user, body.score, body.comment ?? null));
