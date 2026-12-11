import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { planRoutes } from '@/server/modules/dispatch/dispatch.service';

export const POST = apiRoute({ permission: 'dispatch.manage', body: z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }) }, async ({ actor, body }) => planRoutes(actor, body.date, 'replan'));
