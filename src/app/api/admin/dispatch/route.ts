import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { getDispatchBoard } from '@/server/modules/dispatch/dispatch.service';
import { seoulDate } from '@/server/lib/clock';

export const GET = apiRoute({ permission: 'dispatch.manage', query: z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }) }, async ({ query }) => getDispatchBoard(query.date ?? seoulDate()));
