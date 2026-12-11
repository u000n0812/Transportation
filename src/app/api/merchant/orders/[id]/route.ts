import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { getMerchantOrderForActor, updateMerchantOrder } from '@/server/modules/merchants/merchant.service';

export const GET = apiRoute<undefined, undefined, { id: string }>({ permission: 'merchant.order.read' }, async ({ actor, params }) => getMerchantOrderForActor(actor, params.id));

export const PATCH = apiRoute<{ specialNotes?: string | null; requestedDate?: string | null }, undefined, { id: string }>(
  {
    permission: 'merchant.order.write',
    body: z.object({ specialNotes: z.string().trim().max(500).nullable().optional(), requestedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional() }),
  },
  async ({ actor, params, body }) => updateMerchantOrder(actor, params.id, body),
);
