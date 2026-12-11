import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { hasPermission } from '@/server/auth/rbac';
import type { Role } from '@/server/db/schema';
import { forbidden } from '@/server/lib/errors';
import { cancelReturnPickup, markPickedUp } from '@/server/modules/returns/return.service';

const Body = z.object({ action: z.enum(['cancel', 'picked_up']) });
export const POST = apiRoute<z.infer<typeof Body>, undefined, { id: string }>({ permission: ['return.manage', 'merchant.return.request'], body: Body }, async ({ actor, body, params }) => {
  if (body.action === 'cancel') return cancelReturnPickup(actor, params.id);
  if (!hasPermission(actor.role as Role, 'return.manage')) throw forbidden('운영팀만 처리할 수 있습니다.');
  return markPickedUp(actor, params.id);
});
