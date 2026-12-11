import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { getDb } from '@/server/db/client';
import { transitionShipment } from '@/server/modules/shipments/transition.service';
import { inspectShipment, InspectSchema, markArrived, previewEtaImpact, updateInboundEta } from '@/server/modules/inbound/inbound.service';
import { advanceAfterStored, cancelBooking, getActiveBooking } from '@/server/modules/booking/booking.service';
import { shipmentStatusEnum } from '@/server/db/schema';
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
      // 반품 상태는 capacity(회수 일정)와 연결되므로 반품 처리 API(/api/returns)로만 변경한다
      if (['RETURN_REQUESTED', 'RETURNING', 'RETURNED'].includes(body.to)) throw new AppError('CONFLICT', '반품 상태 변경은 반품 처리 메뉴를 사용하세요.');
      return getDb().transaction(async (tx) => {
        const s = await transitionShipment(tx, params.id, body.to, actor, { reason: body.reason });
        // 보관(STORED)으로 수동 전환 시 예약 가능/예약 연결까지 자동 진행
        if (s.status === 'STORED') await advanceAfterStored(tx, s.id);
        return { status: s.status };
      });
  }
});
