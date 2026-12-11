import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { generateSlots, listSlotsRange } from '@/server/modules/capacity/capacity.service';

const d = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const GET = apiRoute({ permission: 'capacity.manage', query: z.object({ from: d, to: d, zone: z.string().optional() }) }, async ({ query }) => listSlotsRange(query.from, query.to, query.zone));
export const POST = apiRoute({ permission: 'capacity.manage', body: z.object({ days: z.number().int().min(1).max(60), capacityUnits: z.number().int().min(0).max(500).optional() }) }, async ({ actor, body }) => ({
  created: await generateSlots(actor, body.days, body.capacityUnits),
}));
