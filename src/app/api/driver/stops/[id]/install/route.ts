import { apiRoute } from '@/server/http/api';
import { startInstall } from '@/server/modules/driver/driver.service';

export const POST = apiRoute<undefined, undefined, { id: string }>({ permission: 'driver.route.execute' }, async ({ actor, params }) => startInstall(actor, params.id));
