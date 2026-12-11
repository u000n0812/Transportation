import { apiRoute } from '@/server/http/api';
import { listSettlements } from '@/server/modules/settlements/settlement.service';

/** 판매사: 본인 정산서 중 확정/청구 상태만 */
export const GET = apiRoute({ permission: 'merchant.settlement.read' }, async ({ actor }) => listSettlements(actor));
