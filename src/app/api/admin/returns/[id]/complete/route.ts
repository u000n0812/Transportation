import { apiRoute } from '@/server/http/api';
import { completeReturn } from '@/server/modules/returns/return.service';

export const POST = apiRoute<undefined, undefined, { id: string }>({ permission: 'shipment.warehouse_transition' }, async ({ actor, params }) => completeReturn(actor, params.id));
