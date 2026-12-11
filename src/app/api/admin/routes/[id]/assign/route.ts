import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { getDb } from '@/server/db/client';
import { routes } from '@/server/db/schema';
import { assignShipmentToTeam } from '@/server/modules/dispatch/dispatch.service';

/** 수동 배차. :id 는 route id 또는 delivery team id (route 가 아직 없는 팀) */
const Body = z.object({ shipmentId: z.string().uuid(), force: z.boolean().default(false) });
export const POST = apiRoute<z.infer<typeof Body>, undefined, { id: string }>({ permission: 'dispatch.manage', body: Body }, async ({ actor, body, params }) => {
  const [r] = await getDb().select({ teamId: routes.teamId }).from(routes).where(eq(routes.id, params.id));
  return assignShipmentToTeam(actor, body.shipmentId, r?.teamId ?? params.id, body.force);
});
