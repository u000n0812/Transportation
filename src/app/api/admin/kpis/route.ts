import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { getKpis } from '@/server/modules/kpi/kpi.service';

const d = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const GET = apiRoute({ permission: 'admin.dashboard', query: z.object({ from: d.optional(), to: d.optional() }) }, async ({ query }) => getKpis(query.from, query.to));
