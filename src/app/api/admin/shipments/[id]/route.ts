import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { getDb } from '@/server/db/client';
import { canSetManually } from '@/server/modules/shipments/state-machine';
import { transitionShipment } from '@/server/modules/shipments/transition.service';
import { inspectShipment, InspectSchema, markArrived, previewEtaImpact, updateInboundEta } from '@/server/modules/inbound/inbound.service';
import { advanceAfterStored, cancelBooking, getActiveBooking } from '@/server/modules/booking/booking.service';
import { inventoryUnits, returnRequests, shipments, shipmentStatusEnum } from '@/server/db/schema';
import { reissueBookingLink } from '@/server/modules/merchants/merchant.service';
import { AppError } from '@/server/lib/errors';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Body = z.discriminatedUnion('action', [
  z.object({ action: z.literal('arrive') }),
  InspectSchema.extend({ action: z.literal('inspect') }),
  z.object({ action: z.literal('transition'), to: z.enum(shipmentStatusEnum.enumValues), reason: z.string().trim().min(1).max(200) }),
  z.object({ action: z.literal('eta'), eta: date, confidence: z.enum(['LOW', 'MEDIUM', 'HIGH']), note: z.string().max(200).nullable().optional() }),
  z.object({ action: z.literal('eta_preview'), eta: date, confidence: z.enum(['LOW', 'MEDIUM', 'HIGH']) }),
  z.object({ action: z.literal('cancel_booking'), reason: z.string().trim().min(1).max(200) }),
  z.object({ action: z.literal('reissue_link') }),
]);

/** 운영자 shipment 조작 (입고/검수/ETA/수동 상태변경/예약취소) — 모든 변경은 상태머신·감사로그를 거친다 */
export const POST = apiRoute<z.infer<typeof Body>, undefined, { id: string }>({ permission: 'shipment.warehouse_transition', body: Body }, async ({ actor, body, params }) => {
  switch (body.action) {
    case 'arrive':
      return markArrived(actor, params.id);
    case 'inspect':
      return inspectShipment(actor, params.id, body);
    case 'eta':
      return updateInboundEta(actor, params.id, body);
    case 'eta_preview':
      return previewEtaImpact(actor, params.id, body.eta, body.confidence);
    case 'reissue_link':
      return reissueBookingLink(actor, params.id);
    case 'cancel_booking': {
      const b = await getActiveBooking(getDb(), params.id);
      if (!b) throw new AppError('NOT_FOUND', '활성 예약이 없습니다.');
      return cancelBooking({ actor }, b.id, body.reason);
    }
    case 'transition':
      return getDb().transaction(async (tx) => {
        const [cur] = await tx.select({ status: shipments.status }).from(shipments).where(eq(shipments.id, params.id)).for('update');
        if (cur && !canSetManually(cur.status, body.to)) throw new AppError('CONFLICT', '이 상태는 손으로 바꿀 수 없습니다. 배송·예약·클레임 화면의 전용 기능을 이용해 주세요.');
        if (body.to === 'RETURNED') {
          const [open] = await tx.select({ code: returnRequests.code }).from(returnRequests).where(and(eq(returnRequests.shipmentId, params.id), eq(returnRequests.status, 'REQUESTED')));
          if (open) throw new AppError('CONFLICT', `고객 반품 요청(${open.code})이 있습니다. Claims 화면에서 "회수 완료"로 처리해야 환불까지 진행됩니다.`);
        }
        const s = await transitionShipment(tx, params.id, body.to, actor, { reason: body.reason });
        // 교환·수리·재입고를 확인하고 다시 내보내는 단계이므로 재고도 정상으로 되돌린다
        if (s.status === 'STORED' || s.status === 'BOOKING_AVAILABLE') await tx.update(inventoryUnits).set({ status: 'IN_STOCK' }).where(eq(inventoryUnits.shipmentId, s.id));
        // 보관(STORED)으로 수동 전환 시 예약 가능/예약 연결까지 자동 진행
        if (s.status === 'STORED') await advanceAfterStored(tx, s.id);
        return { status: s.status };
      });
  }
});
