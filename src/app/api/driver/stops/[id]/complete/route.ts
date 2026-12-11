import type { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { completeStop, CompleteStopSchema } from '@/server/modules/driver/driver.service';

export const POST = apiRoute<z.infer<typeof CompleteStopSchema>, undefined, { id: string }>({ permission: 'driver.route.execute', body: CompleteStopSchema }, async ({ actor, body, params }) =>
  completeStop(actor, params.id, body),
);
