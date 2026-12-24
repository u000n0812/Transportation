import type { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { proposeExtraCharge, ProposeExtraSchema } from '@/server/modules/extras/extra-charge.service';

export const POST = apiRoute<z.infer<typeof ProposeExtraSchema>, undefined, { id: string }>({ permission: 'driver.route.execute', body: ProposeExtraSchema }, async ({ actor, body, params }) =>
  proposeExtraCharge(actor, params.id, body),
);
