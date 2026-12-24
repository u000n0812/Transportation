import { desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '../../db/client';
import { bookings, inventoryUnits, merchants, proofsOfDelivery, returnRequests, shipments } from '../../db/schema';
import type { SessionUser } from '../../auth/session';
import { now, seoulDate } from '../../lib/clock';
import { AppError, notFound } from '../../lib/errors';
import { shortCode } from '../../lib/ids';
import { audit, type Actor } from '../audit/audit.service';
import { getActiveBooking, resolveCustomerAccess, type CustomerAccess } from '../booking/booking.service';
import { buildPolicySnapshot, guaranteeOf, refundBookingInTx } from '../guarantee/guarantee';
import { notify } from '../notifications/notification.service';
import { transitionShipment } from '../shipments/transition.service';
import { RETURN_REASON_LABELS, RETURN_REASONS, returnOptions, type ReturnReason } from './return-policy';

export const ReturnRequestSchema = z.object({
  reason: z.enum(RETURN_REASONS),
  description: z.string().trim().max(1000).nullable().optional(),
  desiredPickupDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
  /** 화면에서 본 고객 부담액. 서버 계산과 다르면 거절해 "나중에 알게 된 비용"을 막는다 */
  expectedFeeKrw: z.number().int().min(0),
});

/** 고객 반품 요청: 부담액을 먼저 보여주고 그 금액으로 고정한다 */
export async function requestReturn(access: CustomerAccess, user: SessionUser | null, input: z.infer<typeof ReturnRequestSchema>, ip?: string | null) {
  return getDb().transaction(async (tx) => {
    const { shipment: s, actor } = await resolveCustomerAccess(tx, access, user, ip);
    if (await getActiveBooking(tx, s.id)) throw new AppError('CONFLICT', '진행 중인 배송 예약이 있습니다. 예약을 먼저 취소해 주세요.');
    const [last] = await tx.select().from(bookings).where(eq(bookings.shipmentId, s.id)).orderBy(desc(bookings.createdAt)).limit(1);
    const [pod] = await tx.select().from(proofsOfDelivery).where(eq(proofsOfDelivery.shipmentId, s.id)).limit(1);
    const terms = last ? await guaranteeOf(tx, last) : await buildPolicySnapshot(tx);
    const opt = returnOptions(s.status, pod?.deliveredAt ?? null, terms).find((o) => o.reason === input.reason);
    if (!opt) throw new AppError('CONFLICT', '현재 상태이거나 기간이 지나 이 사유로는 반품을 요청할 수 없습니다. 문의를 남겨 주시면 확인하겠습니다.');
    if (opt.customerFeeKrw !== input.expectedFeeKrw) throw new AppError('CONFLICT', '반품비 안내가 바뀌었습니다. 화면을 새로고침해 다시 확인해 주세요.', { customerFeeKrw: opt.customerFeeKrw });
    if (input.desiredPickupDate && input.desiredPickupDate <= seoulDate()) throw new AppError('VALIDATION_ERROR', '회수 희망일은 내일 이후로 선택해 주세요.');
    const [r] = await tx
      .insert(returnRequests)
      .values({
        code: shortCode('RT'),
        shipmentId: s.id,
        bookingId: last?.id ?? null,
        reason: input.reason,
        description: input.description ?? null,
        costBearer: opt.costBearer,
        customerFeeKrw: opt.customerFeeKrw,
        desiredPickupDate: input.desiredPickupDate ?? null,
        createdByRole: actor.role,
      })
      .returning();
    await transitionShipment(tx, s.id, 'RETURN_REQUESTED', actor, { reason: `반품 요청 ${r!.code}: ${opt.label}` });
    const message = `${opt.label} 사유로 접수되었습니다. 고객 부담액 ${opt.customerFeeKrw.toLocaleString('ko-KR')}원.`;
    await notify(tx, 'RETURN_UPDATED', { shipmentId: s.id, vars: { message } });
    await notify(tx, 'RETURN_UPDATED', { shipmentId: s.id, recipient: 'MERCHANT', vars: { message } });
    await audit(tx, actor, 'return.request', 'return_request', r!.id, { reason: input.reason, customerFeeKrw: opt.customerFeeKrw });
    return r!;
  });
}

export async function listReturns() {
  const rows = await getDb()
    .select({ r: returnRequests, shipmentCode: shipments.code, status: shipments.status, merchantName: merchants.name })
    .from(returnRequests)
    .innerJoin(shipments, eq(shipments.id, returnRequests.shipmentId))
    .innerJoin(merchants, eq(merchants.id, shipments.merchantId))
    .orderBy(desc(returnRequests.createdAt))
    .limit(100);
  return rows.map((x) => ({ ...x, reasonLabel: RETURN_REASON_LABELS[x.r.reason as ReturnReason] }));
}

/** 회수 완료 (운영자). 하자·오배송·파손이면 원래 배송비 전액을 환불한다. 상품 대금 환불은 판매처가 처리 */
export async function completeReturn(actor: Actor, id: string) {
  return getDb().transaction(async (tx) => {
    const [r] = await tx.select().from(returnRequests).where(eq(returnRequests.id, id)).for('update');
    if (!r) throw notFound('반품 요청');
    if (r.status !== 'REQUESTED') throw new AppError('CONFLICT', '이미 처리된 반품입니다.');
    const [s] = await tx.select({ status: shipments.status }).from(shipments).where(eq(shipments.id, r.shipmentId));
    if (s!.status === 'RETURN_REQUESTED') await transitionShipment(tx, r.shipmentId, 'RETURNING', actor, { reason: `회수 ${r.code}` });
    await transitionShipment(tx, r.shipmentId, 'RETURNED', actor, { reason: `회수 완료 ${r.code}` });
    await tx.update(inventoryUnits).set({ status: 'RETURNED', releasedAt: now() }).where(eq(inventoryUnits.shipmentId, r.shipmentId));
    const refunded = r.costBearer === 'SELLER_OR_CARRIER' && r.bookingId ? await refundBookingInTx(tx, actor, r.bookingId, Number.MAX_SAFE_INTEGER, `반품(${RETURN_REASON_LABELS[r.reason as ReturnReason]}) 배송비 환불`, `return-${r.id}`) : 0;
    const [u] = await tx.update(returnRequests).set({ status: 'COMPLETED', completedAt: now(), refundedDeliveryKrw: refunded }).where(eq(returnRequests.id, r.id)).returning();
    const message = `회수가 끝났습니다.${refunded ? ` 배송비 ${refunded.toLocaleString('ko-KR')}원을 환불했습니다.` : ''} 상품 대금 환불은 판매처에서 처리합니다.`;
    await notify(tx, 'RETURN_UPDATED', { shipmentId: r.shipmentId, vars: { message } });
    await notify(tx, 'RETURN_UPDATED', { shipmentId: r.shipmentId, recipient: 'MERCHANT', vars: { message } });
    await audit(tx, actor, 'return.complete', 'return_request', r.id, { refunded });
    return u!;
  });
}
