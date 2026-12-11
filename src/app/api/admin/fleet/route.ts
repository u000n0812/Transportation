import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { getDb } from '@/server/db/client';
import { drivers, vehicles } from '@/server/db/schema';
import { audit } from '@/server/modules/audit/audit.service';

/** 차량 고장/기사 결근 등 가용 상태 토글 */
const Body = z.object({ kind: z.enum(['vehicle', 'driver']), id: z.string().uuid(), active: z.boolean() });
export const POST = apiRoute({ permission: 'fleet.manage', body: Body }, async ({ actor, body }) => {
  const db = getDb();
  if (body.kind === 'vehicle') await db.update(vehicles).set({ active: body.active }).where(eq(vehicles.id, body.id));
  else await db.update(drivers).set({ active: body.active }).where(eq(drivers.id, body.id));
  await audit(db, actor, `fleet.${body.kind}_${body.active ? 'activate' : 'deactivate'}`, body.kind, body.id);
  return { ok: true };
});
