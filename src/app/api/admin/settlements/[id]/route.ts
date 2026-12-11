import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { confirmSettlement, getSettlement, markInvoiced } from '@/server/modules/settlements/settlement.service';

export const GET = apiRoute<undefined, undefined, { id: string }>({ permission: 'finance.settle' }, async ({ actor, params }) => getSettlement(actor, params.id));
const Body = z.discriminatedUnion('action', [z.object({ action: z.literal('confirm'), note: z.string().max(500).nullish() }), z.object({ action: z.literal('invoiced') })]);
export const POST = apiRoute<z.infer<typeof Body>, undefined, { id: string }>({ permission: 'finance.settle', body: Body }, async ({ actor, body, params }) =>
  body.action === 'confirm' ? confirmSettlement(actor, params.id, body.note) : markInvoiced(actor, params.id),
);
