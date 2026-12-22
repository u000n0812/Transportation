import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { PickupRequestSchema, requestPickup } from '@/server/modules/inbound/pickup.service';

/** 귀로 집하 요청: 판매사 출고지에서 배송 차량이 돌아오는 길에 상품을 싣고 거점으로 입고 */
export const POST = apiRoute<z.infer<typeof PickupRequestSchema>, undefined, { id: string }>({ permission: 'inbound.manage', body: PickupRequestSchema }, async ({ actor, body, params }) =>
  requestPickup(actor, params.id, body),
);
