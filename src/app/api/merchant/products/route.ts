import { apiRoute } from '@/server/http/api';
import { createProduct, listProducts, ProductInputSchema } from '@/server/modules/merchants/merchant.service';
import { forbidden } from '@/server/lib/errors';

export const GET = apiRoute({ permission: 'merchant.order.read' }, async ({ actor }) => {
  if (!actor.merchantId) throw forbidden();
  return listProducts(actor.merchantId);
});

export const POST = apiRoute({ permission: 'merchant.product.write', roles: ['ROLE_MERCHANT'], body: ProductInputSchema }, async ({ actor, body }) => createProduct(actor, body));
