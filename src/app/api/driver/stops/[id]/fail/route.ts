import type { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { failStop, FailStopSchema } from '@/server/modules/driver/driver.service';

export const POST = apiRoute<z.infer<typeof FailStopSchema>, undefined, { id: string }>({ permission: 'driver.route.execute', body: FailStopSchema }, async ({ actor, body, params }) => failStop(actor, params.id, body));
