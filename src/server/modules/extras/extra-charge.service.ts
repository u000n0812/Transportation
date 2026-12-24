import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '../../db/client';
import { bookings, deliveryTeams, extraCharges, payments, pricingRules, routeStops, routes } from '../../db/schema';
import type { SessionUser } from '../../auth/session';
import { now } from '../../lib/clock';
import { AppError, forbidden, notFound } from '../../lib/errors';
import { audit, type Actor } from '../audit/audit.service';
import { resolveCustomerAccess, type CustomerAccess } from '../booking/booking.service';
import { notify } from '../notifications/notification.service';
import { paymentProvider } from '../payments/payment-provider';
import { addDriverPay } from '../payouts/payout.service';

export const ProposeExtraSchema = z.object({ ruleCode: z.string().max(40), quantity: z.number().int().min(1).max(20), reason: z.string().trim().min(2).max(300) });

/** 기사가 고를 수 있는 현장 추가 작업: 공개 가격표의 "현장 변동 가능" 항목만 */
export async function extraChargeOptions() {
  return getDb().select({ code: pricingRules.code, label: pricingRules.label, amountKrw: pricingRules.amountKrw, unitLabel: pricingRules.unitLabel }).from(pricingRules).where(and(eq(pricingRules.fieldVariable, true), eq(pricingRules.active, true)));
}

/** 기사 제안: 항목·수량만 고르고 금액은 서버가 가격표로 계산한다. 고객이 승인하기 전에는 청구되지 않는다 */
export async function proposeExtraCharge(actor: Actor, stopId: string, input: z.infer<typeof ProposeExtraSchema>) {
  return getDb().transaction(async (tx) => {
    const [x] = await tx.select({ st: routeStops, team: deliveryTeams }).from(routeStops).innerJoin(routes, eq(routes.id, routeStops.routeId)).innerJoin(deliveryTeams, eq(deliveryTeams.id, routes.teamId)).where(eq(routeStops.id, stopId));
    if (!x) throw notFound('배송지(stop)');
    if (actor.role !== 'ROLE_ADMIN' && (!actor.driverId || ![x.team.driverId, x.team.assistantDriverId, x.team.installerDriverId].includes(actor.driverId))) throw forbidden('배정되지 않은 배송지입니다.');
    if (x.st.kind !== 'DELIVERY' || !x.st.bookingId || !['ARRIVED', 'INSTALLING'].includes(x.st.status)) throw new AppError('CONFLICT', '현장 도착 후에만 추가 작업을 제안할 수 있습니다.');
    const [rule] = await tx.select().from(pricingRules).where(and(eq(pricingRules.code, input.ruleCode), eq(pricingRules.active, true), eq(pricingRules.fieldVariable, true)));
    if (!rule || rule.amountKrw <= 0) throw new AppError('VALIDATION_ERROR', '가격표에 있는 현장 추가 항목만 제안할 수 있습니다.');
    const [e] = await tx
      .insert(extraCharges)
      .values({ bookingId: x.st.bookingId, routeStopId: x.st.id, ruleCode: rule.code, label: rule.label, quantity: input.quantity, amountKrw: rule.amountKrw * input.quantity, reason: input.reason, createdBy: actor.userId })
      .onConflictDoNothing()
      .returning();
    if (!e) throw new AppError('CONFLICT', '같은 항목을 이미 제안했습니다.');
    await notify(tx, 'EXTRA_CHARGE', { shipmentId: x.st.shipmentId, bookingId: x.st.bookingId, vars: { label: `${e.label} ${e.quantity}${rule.unitLabel ?? ''}`, amount: e.amountKrw.toLocaleString('ko-KR') } });
    await audit(tx, actor, 'extra_charge.propose', 'extra_charge', e.id, { code: rule.code, quantity: e.quantity, amountKrw: e.amountKrw });
    return e;
  });
}

/** 고객 결정. 승인하면 결제하고, 추가 작업을 한 기사에게 수수료 없이 그대로 지급한다 */
export async function decideExtraCharge(access: CustomerAccess, user: SessionUser | null, id: string, approve: boolean, ip?: string | null) {
  return getDb().transaction(async (tx) => {
    const { shipment: s, actor } = await resolveCustomerAccess(tx, access, user, ip);
    const [x] = await tx.select({ e: extraCharges, shipmentId: bookings.shipmentId }).from(extraCharges).innerJoin(bookings, eq(bookings.id, extraCharges.bookingId)).where(eq(extraCharges.id, id)).for('update', { of: extraCharges });
    if (!x || x.shipmentId !== s.id) throw notFound('추가 비용 요청');
    if (actor.role === 'ROLE_ADMIN') throw forbidden('추가 비용은 고객만 승인할 수 있습니다.');
    if (x.e.status !== 'PROPOSED') throw new AppError('CONFLICT', '이미 처리된 요청입니다.');
    let paymentId: string | null = null;
    if (approve) {
      const [p] = await tx.insert(payments).values({ bookingId: x.e.bookingId, purpose: 'EXTRA', provider: paymentProvider.name, amountKrw: x.e.amountKrw, idempotencyKey: `extra-${x.e.id}` }).returning();
      const created = await paymentProvider.createPayment({ paymentId: p!.id, amountKrw: x.e.amountKrw, orderName: `현장 추가 작업 ${x.e.label}` });
      const r = await paymentProvider.confirmPayment({ providerPaymentId: created.providerPaymentId, amountKrw: x.e.amountKrw });
      if (r.status === 'FAILED') throw new AppError('PAYMENT_FAILED', '결제가 승인되지 않았습니다. 다시 시도해 주세요.');
      await tx.update(payments).set({ providerPaymentId: created.providerPaymentId, status: 'CONFIRMED', confirmedAt: now(), raw: r.raw }).where(eq(payments.id, p!.id));
      paymentId = p!.id;
      const [st] = await tx.select({ routeId: routeStops.routeId }).from(routeStops).where(eq(routeStops.id, x.e.routeStopId));
      await addDriverPay(tx, { kind: 'EXTRA', refId: x.e.id, bookingId: x.e.bookingId, paymentId, routeId: st!.routeId, amountKrw: x.e.amountKrw });
    }
    const [u] = await tx.update(extraCharges).set({ status: approve ? 'APPROVED' : 'REJECTED', paymentId, decidedAt: now() }).where(eq(extraCharges.id, id)).returning();
    await audit(tx, actor, approve ? 'extra_charge.approve' : 'extra_charge.reject', 'extra_charge', id, { amountKrw: x.e.amountKrw });
    return u!;
  });
}
