import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { recordLocation } from '@/server/modules/driver/driver.service';

const Body = z.object({ lat: z.number().min(33).max(39), lng: z.number().min(124).max(132), routeId: z.string().uuid().nullable().optional() });
export const POST = apiRoute({ permission: 'driver.route.execute', body: Body, rateLimit: { key: 'loc', limit: 120, windowMs: 60_000 } }, async ({ actor, body }) => recordLocation(actor, body));
