import { apiRoute } from '@/server/http/api';
import { startRoute } from '@/server/modules/driver/driver.service';

export const POST = apiRoute<undefined, undefined, { id: string }>({ permission: 'driver.route.execute' }, async ({ actor, params }) => startRoute(actor, params.id));
