import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { importOrdersCsv } from '@/server/modules/merchants/merchant.service';

export const POST = apiRoute({ permission: 'merchant.order.write', roles: ['ROLE_MERCHANT'], body: z.object({ csv: z.string().min(1).max(500_000) }) }, async ({ actor, body }) => importOrdersCsv(actor, body.csv));
