import type { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { startRoute, StartRouteSchema } from '@/server/modules/driver/driver.service';

export const POST = apiRoute<z.infer<typeof StartRouteSchema>, undefined, { id: string }>({ permission: 'driver.route.execute', body: StartRouteSchema }, async ({ actor, body, params }) =>
  startRoute(actor, params.id, body.loadedShipmentIds),
);
