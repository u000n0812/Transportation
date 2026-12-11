import { apiRoute } from '@/server/http/api';
import { listReturnPickupSlots } from '@/server/modules/returns/return.service';

export const GET = apiRoute<undefined, undefined, { shipmentId: string }>({ permission: ['return.manage', 'merchant.return.request'] }, async ({ actor, params }) =>
  listReturnPickupSlots(actor, params.shipmentId),
);
