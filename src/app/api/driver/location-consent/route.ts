import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { getLocationConsent, setLocationConsent } from '@/server/modules/driver/driver.service';

export const GET = apiRoute({ permission: 'driver.route.execute' }, async ({ actor }) => getLocationConsent(actor));
export const POST = apiRoute({ permission: 'driver.route.execute', body: z.object({ consent: z.boolean() }) }, async ({ actor, body }) => setLocationConsent(actor, body.consent));
