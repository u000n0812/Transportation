import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { AccessSchema } from '@/server/modules/booking/booking.service';
import { decideExtraCharge } from '@/server/modules/extras/extra-charge.service';

const Body = z.object({ access: AccessSchema, approve: z.boolean() });
export const POST = apiRoute<z.infer<typeof Body>, undefined, { id: string }>({ auth: 'optional', body: Body }, async ({ body, user, params, ip }) => {
  const e = await decideExtraCharge(body.access, user, params.id, body.approve, ip);
  return { status: e.status };
});
