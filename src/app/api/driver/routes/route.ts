import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { getDriverRoutes } from '@/server/modules/driver/driver.service';
import { seoulDate } from '@/server/lib/clock';

export const GET = apiRoute({ permission: 'driver.route.execute', query: z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }) }, async ({ actor, query }) =>
  getDriverRoutes(actor, query.date ?? seoulDate()),
);
