import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { moveStop, reorderStop, setStopLocked, transferStop, unassignStop } from '@/server/modules/dispatch/dispatch.service';

const Body = z.discriminatedUnion('action', [
  z.object({ action: z.literal('unassign') }),
  z.object({ action: z.literal('lock'), locked: z.boolean() }),
  z.object({ action: z.literal('move'), direction: z.enum(['up', 'down']) }),
  // 드래그앤드롭: 같은 route 내 위치 이동 / 다른 팀으로 이동
  z.object({ action: z.literal('reorder'), toIndex: z.number().int().min(0).max(500) }),
  z.object({ action: z.literal('transfer'), teamId: z.string().uuid(), force: z.boolean().default(false) }),
]);
export const POST = apiRoute<z.infer<typeof Body>, undefined, { id: string }>({ permission: 'dispatch.manage', body: Body }, async ({ actor, body, params }) => {
  if (body.action === 'unassign') return unassignStop(actor, params.id);
  if (body.action === 'lock') return setStopLocked(actor, params.id, body.locked);
  if (body.action === 'reorder') return reorderStop(actor, params.id, body.toIndex);
  if (body.action === 'transfer') return transferStop(actor, params.id, body.teamId, body.force);
  return moveStop(actor, params.id, body.direction);
});
