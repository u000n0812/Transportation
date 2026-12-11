import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { generateMonthlyDrafts, generateSettlement, listSettlements, PERIOD_RE } from '@/server/modules/settlements/settlement.service';

const Period = z.string().regex(PERIOD_RE, 'YYYY-MM');
export const GET = apiRoute({ permission: 'finance.settle', query: z.object({ period: Period.optional(), merchantId: z.string().uuid().optional() }) }, async ({ actor, query }) =>
  listSettlements(actor, query),
);
/** 정산서 초안 생성/재계산. merchantId 생략 시 전체 판매사 */
export const POST = apiRoute({ permission: 'finance.settle', body: z.object({ period: Period, merchantId: z.string().uuid().optional() }) }, async ({ actor, body }) =>
  body.merchantId ? generateSettlement(actor, body.merchantId, body.period) : generateMonthlyDrafts(actor, body.period),
);
