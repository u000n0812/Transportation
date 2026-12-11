import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { exportSettlementCsv } from '@/server/modules/merchants/merchant.service';
import { forbidden } from '@/server/lib/errors';
import { audit } from '@/server/modules/audit/audit.service';
import { getDb } from '@/server/db/client';

const d = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const GET = apiRoute({ permission: 'merchant.export', query: z.object({ from: d, to: d }) }, async ({ actor, query }) => {
  if (!actor.merchantId) throw forbidden();
  const csv = await exportSettlementCsv(actor.merchantId, query.from, query.to);
  await audit(getDb(), actor, 'merchant.export', 'merchant', actor.merchantId, query);
  return new Response('﻿' + csv, { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="settlement_${query.from}_${query.to}.csv"` } });
});
