import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { updateSlotCapacity } from '@/server/modules/capacity/capacity.service';

const Body = z.object({ capacityUnits: z.number().int().min(0).max(500).optional(), closed: z.boolean().optional() });
export const PATCH = apiRoute<z.infer<typeof Body>, undefined, { id: string }>({ permission: 'capacity.manage', body: Body }, async ({ actor, body, params }) => updateSlotCapacity(actor, params.id, body));
