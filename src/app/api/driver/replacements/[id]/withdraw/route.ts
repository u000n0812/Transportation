import { apiRoute } from '@/server/http/api';
import { withdrawReplacement } from '@/server/modules/trips/replacement.service';

export const POST = apiRoute<undefined, undefined, { id: string }>({ permission: 'driver.route.execute' }, async ({ actor, params }) => withdrawReplacement(actor, params.id));
