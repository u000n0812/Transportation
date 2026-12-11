import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { moveStop, setStopLocked, unassignStop } from '@/server/modules/dispatch/dispatch.service';

const Body = z.discriminatedUnion('action', [
  z.object({ action: z.literal('unassign') }),
  z.object({ action: z.literal('lock'), locked: z.boolean() }),
  z.object({ action: z.literal('move'), direction: z.enum(['up', 'down']) }),
]);
export const POST = apiRoute<z.infer<typeof Body>, undefined, { id: string }>({ permission: 'dispatch.manage', body: Body }, async ({ actor, body, params }) => {
  if (body.action === 'unassign') return unassignStop(actor, params.id);
  if (body.action === 'lock') return setStopLocked(actor, params.id, body.locked);
  return moveStop(actor, params.id, body.direction);
});
