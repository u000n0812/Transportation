import { apiRoute } from '@/server/http/api';
import { resolveException } from '@/server/modules/exceptions/exception.service';

export const POST = apiRoute<undefined, undefined, { id: string }>({ permission: 'shipment.read_all' }, async ({ actor, params }) => resolveException(actor, params.id));
