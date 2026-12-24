import type { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { MerchantResponseSchema, respondToClaim } from '@/server/modules/claims/claim.service';

export const POST = apiRoute<z.infer<typeof MerchantResponseSchema>, undefined, { id: string }>({ permission: 'merchant.order.write', body: MerchantResponseSchema }, async ({ actor, body, params }) => {
  const c = await respondToClaim(actor, params.id, body.response);
  return { status: c.status };
});
