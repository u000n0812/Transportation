import { apiRoute } from '@/server/http/api';
import { arriveStop } from '@/server/modules/driver/driver.service';

export const POST = apiRoute<undefined, undefined, { id: string }>({ permission: 'driver.route.execute' }, async ({ actor, params }) => arriveStop(actor, params.id));
