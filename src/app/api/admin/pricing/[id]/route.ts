import { apiRoute } from '@/server/http/api';
import { PricingRulePatchSchema, updatePricingRule } from '@/server/modules/pricing/pricing.service';
import type { z } from 'zod';

export const PATCH = apiRoute<z.infer<typeof PricingRulePatchSchema>, undefined, { id: string }>({ permission: 'pricing.manage', body: PricingRulePatchSchema }, async ({ actor, body, params }) =>
  updatePricingRule(actor, params.id, body),
);
