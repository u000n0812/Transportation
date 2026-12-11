import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { createOrder, listMerchantShipments, OrderInputSchema } from '@/server/modules/merchants/merchant.service';
import { forbidden } from '@/server/lib/errors';

export const GET = apiRoute({ permission: 'merchant.order.read', query: z.object({ status: z.string().optional() }) }, async ({ actor, query }) => {
  if (!actor.merchantId) throw forbidden();
  return listMerchantShipments(actor.merchantId, { status: query.status });
});

export const POST = apiRoute({ permission: 'merchant.order.write', roles: ['ROLE_MERCHANT'], body: OrderInputSchema }, async ({ actor, body }) => createOrder(actor, body));
