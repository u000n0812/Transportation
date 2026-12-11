import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { hasPermission } from '@/server/auth/rbac';
import type { Role } from '@/server/db/schema';
import { forbidden } from '@/server/lib/errors';
import { completeReturn, requestReturn, scheduleReturnPickup, startHubReturn } from '@/server/modules/returns/return.service';

const Body = z.discriminatedUnion('action', [
  z.object({ action: z.literal('request'), reason: z.string().trim().min(2).max(300) }),
  z.object({ action: z.literal('schedule'), slotId: z.string().uuid(), note: z.string().max(300).nullish() }),
  // 운영 전용
  z.object({ action: z.literal('start_hub') }),
  z.object({ action: z.literal('complete') }),
]);

export const POST = apiRoute<z.infer<typeof Body>, undefined, { shipmentId: string }>(
  { permission: ['return.manage', 'merchant.return.request'], body: Body },
  async ({ actor, body, params }) => {
    const ops = hasPermission(actor.role as Role, 'return.manage');
    if (body.action === 'request') return requestReturn(actor, params.shipmentId, body.reason);
    if (body.action === 'schedule') return scheduleReturnPickup(actor, params.shipmentId, body.slotId, body.note);
    if (!ops) throw forbidden('운영팀만 처리할 수 있습니다.');
    if (body.action === 'start_hub') return startHubReturn(actor, params.shipmentId);
    return completeReturn(actor, params.shipmentId);
  },
);
