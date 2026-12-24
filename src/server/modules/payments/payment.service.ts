import { and, eq } from 'drizzle-orm';
import { getDb, type Tx } from '../../db/client';
import { bookings, paymentWebhookEvents, payments, refunds } from '../../db/schema';
import { AppError, forbidden, notFound } from '../../lib/errors';
import { now } from '../../lib/clock';
import type { SessionUser } from '../../auth/session';
import { audit, SYSTEM_ACTOR, type Actor } from '../audit/audit.service';
import { analytics } from '../analytics/analytics.service';
import { notify } from '../notifications/notification.service';
import { confirmBookingInTx, resolveCustomerAccess, type CustomerAccess } from '../booking/booking.service';
import { paymentProvider } from './payment-provider';

/**
 * 결제 생성. 금액은 서버의 booking.total_krw 를 사용한다.
 * 클라이언트가 금액을 보내면 비교만 하고, 다르면 거절한다.
 * idempotencyKey 가 같으면 기존 결제를 그대로 반환한다.
 */
export async function createPayment(access: CustomerAccess, user: SessionUser | null, input: { bookingId: string; idempotencyKey: string; clientAmountKrw?: number }, ip?: string | null) {
  const db = getDb();
  return db.transaction(async (tx) => {
    const { shipment, actor } = await resolveCustomerAccess(tx, access, user, ip);
    const [existing] = await tx.select().from(payments).where(eq(payments.idempotencyKey, input.idempotencyKey));
    if (existing) {
      if (existing.bookingId !== input.bookingId) throw new AppError('CONFLICT', 'idempotency key 가 다른 예약에 사용되었습니다.');
      return existing;
    }
    const [b] = await tx.select().from(bookings).where(eq(bookings.id, input.bookingId)).for('update');
    if (!b || b.shipmentId !== shipment.id) throw notFound('예약');
    if (b.status !== 'PENDING_PAYMENT') throw new AppError('CONFLICT', '결제 대기 상태의 예약이 아닙니다.');
    // 결제는 기사·차량·재고가 확정된 뒤에만, 확정 후 결제 기한 안에서만 가능
    if (!b.driverConfirmedAt) throw new AppError('CONFLICT', '아직 기사·차량이 확정되지 않았습니다. 확정되면 결제 안내를 드립니다.');
    if (b.paymentDueAt && b.paymentDueAt < now()) throw new AppError('CONFLICT', '결제 기한이 지났습니다. 다시 날짜를 선택해 주세요.');
    if (input.clientAmountKrw !== undefined && input.clientAmountKrw !== b.totalKrw) {
      await audit(tx, actor, 'payment.amount_mismatch', 'booking', b.id, { client: input.clientAmountKrw, server: b.totalKrw });
      throw new AppError('PAYMENT_FAILED', '결제 금액이 일치하지 않습니다. 견적을 다시 확인해 주세요.');
    }
    const [p] = await tx.insert(payments).values({ bookingId: b.id, provider: paymentProvider.name, amountKrw: b.totalKrw, idempotencyKey: input.idempotencyKey }).returning();
    const created = await paymentProvider.createPayment({ paymentId: p!.id, amountKrw: b.totalKrw, orderName: `배송 예약 ${b.code}` });
    const [u] = await tx.update(payments).set({ providerPaymentId: created.providerPaymentId }).where(eq(payments.id, p!.id)).returning();
    await audit(tx, actor, 'payment.create', 'payment', p!.id, { amountKrw: b.totalKrw });
    return u!;
  });
}

/** 결제 승인 → 예약 확정. 이미 승인된 결제면 그대로 반환 (멱등) */
export async function confirmPayment(paymentId: string, opts: { access?: CustomerAccess; user?: SessionUser | null; actor?: Actor; simulateFailure?: boolean; ip?: string | null }) {
  const db = getDb();
  let capacityFailure = false;
  const res = await db
    .transaction(async (tx) => {
      const [p] = await tx.select().from(payments).where(eq(payments.id, paymentId)).for('update');
      if (!p) throw notFound('결제');
      let actor: Actor = opts.actor ?? SYSTEM_ACTOR;
      if (opts.access) {
        const r = await resolveCustomerAccess(tx, opts.access, opts.user ?? null, opts.ip);
        const [b0] = await tx.select().from(bookings).where(eq(bookings.id, p.bookingId));
        if (b0?.shipmentId !== r.shipment.id) throw forbidden();
        actor = r.actor;
      }
      if (p.status === 'CONFIRMED') return { payment: p, booking: (await tx.select().from(bookings).where(eq(bookings.id, p.bookingId)))[0]! };
      if (p.status !== 'READY' && p.status !== 'FAILED') throw new AppError('CONFLICT', `승인할 수 없는 결제 상태입니다: ${p.status}`);
      const r = await paymentProvider.confirmPayment({ providerPaymentId: p.providerPaymentId!, amountKrw: p.amountKrw, simulateFailure: opts.simulateFailure });
      if (r.status === 'FAILED') {
        await tx.update(payments).set({ status: 'FAILED', raw: r.raw }).where(eq(payments.id, p.id));
        await audit(tx, actor, 'payment.failed', 'payment', p.id);
        return { payment: { ...p, status: 'FAILED' as const }, booking: null, failed: true };
      }
      const [up] = await tx.update(payments).set({ status: 'CONFIRMED', confirmedAt: now(), raw: r.raw }).where(eq(payments.id, p.id)).returning();
      const booking = await confirmBookingInTx(tx, p.bookingId, actor, p.id);
      await notify(tx, 'PAYMENT_CONFIRMED', { shipmentId: booking.shipmentId, bookingId: booking.id, vars: { amount: p.amountKrw.toLocaleString('ko-KR') } });
      await analytics.track('payment_confirmed', { shipmentId: booking.shipmentId, userId: actor.userId, properties: { amountKrw: p.amountKrw } }, tx);
      await audit(tx, actor, 'payment.confirm', 'payment', p.id, { amountKrw: p.amountKrw });
      return { payment: up!, booking };
    })
    .catch((e) => {
      if (e instanceof AppError && e.code === 'CAPACITY_EXCEEDED') {
        capacityFailure = true;
        return null;
      }
      throw e;
    });
  if (capacityFailure) {
    // 결제는 승인되었으나 capacity 확보 실패 → 결제 취소 + 예약 실패 처리
    await db.transaction(async (tx) => {
      const [p] = await tx.select().from(payments).where(eq(payments.id, paymentId)).for('update');
      await paymentProvider.cancelPayment({ providerPaymentId: p!.providerPaymentId!, reason: 'capacity 부족' });
      await tx.update(payments).set({ status: 'CANCELLED' }).where(eq(payments.id, p!.id));
      await tx.update(bookings).set({ status: 'FAILED', updatedAt: now() }).where(eq(bookings.id, p!.bookingId));
      await audit(tx, SYSTEM_ACTOR, 'payment.cancel_capacity', 'payment', p!.id);
    });
    throw new AppError('CAPACITY_EXCEEDED', '결제 처리 중 시간대가 마감되어 결제가 취소되었습니다. 다른 시간대를 선택해 주세요.');
  }
  if (res && 'failed' in res && res.failed) throw new AppError('PAYMENT_FAILED', '결제가 승인되지 않았습니다. 다시 시도해 주세요.');
  return res!;
}

/** 결제 webhook: 서명 검증 + event id 중복 제거(멱등) */
export async function handlePaymentWebhook(rawBody: string, headers: Headers) {
  if (!paymentProvider.verifyWebhook(rawBody, headers)) throw new AppError('FORBIDDEN', 'webhook 서명이 올바르지 않습니다.');
  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    throw new AppError('BAD_REQUEST', 'JSON 형식 오류');
  }
  const evt = paymentProvider.parseWebhook(body);
  const db = getDb();
  const inserted = await db
    .insert(paymentWebhookEvents)
    .values({ provider: paymentProvider.name, eventId: evt.eventId, payload: body as Record<string, unknown> })
    .onConflictDoNothing()
    .returning();
  if (!inserted[0]) return { duplicate: true };
  try {
    const [p] = await db.select().from(payments).where(and(eq(payments.provider, paymentProvider.name), eq(payments.providerPaymentId, evt.providerPaymentId)));
    if (!p) throw notFound('결제');
    if (evt.amountKrw !== p.amountKrw) throw new AppError('PAYMENT_FAILED', 'webhook 금액 불일치');
    if (evt.type === 'PAYMENT_CONFIRMED' && p.purpose === 'BOOKING') await confirmPayment(p.id, { actor: SYSTEM_ACTOR });
    await db.update(paymentWebhookEvents).set({ processedAt: now() }).where(eq(paymentWebhookEvents.id, inserted[0].id));
    return { duplicate: false };
  } catch (e) {
    // 처리 실패한 이벤트는 기록을 지워 PG 의 재전송이 다시 처리될 수 있게 한다
    await db.delete(paymentWebhookEvents).where(eq(paymentWebhookEvents.id, inserted[0].id));
    throw e;
  }
}

export async function refundPayment(actor: Actor, paymentId: string, amountKrw: number, reason: string, idempotencyKey: string) {
  return getDb().transaction((tx) => refundPaymentInTx(tx, actor, paymentId, amountKrw, reason, idempotencyKey));
}

/** 업무 트랜잭션 안에서 환불 (배송 실패·지연 보상·반품). 같은 key 는 한 번만 환불한다 */
export async function refundPaymentInTx(tx: Tx, actor: Actor, paymentId: string, amountKrw: number, reason: string, idempotencyKey: string) {
  const [dup] = await tx.select().from(refunds).where(eq(refunds.idempotencyKey, idempotencyKey));
  if (dup) return dup;
  const [p] = await tx.select().from(payments).where(eq(payments.id, paymentId)).for('update');
  if (!p) throw notFound('결제');
  if (!['CONFIRMED', 'PARTIALLY_REFUNDED'].includes(p.status)) throw new AppError('CONFLICT', '환불할 수 없는 결제 상태입니다.');
  const refundable = p.amountKrw - p.refundedKrw;
  const amt = Math.min(amountKrw, refundable);
  if (amt <= 0) throw new AppError('CONFLICT', '환불 가능 금액이 없습니다.');
  await paymentProvider.refundPayment({ providerPaymentId: p.providerPaymentId!, amountKrw: amt, reason, idempotencyKey });
  const [r] = await tx.insert(refunds).values({ paymentId: p.id, amountKrw: amt, reason, idempotencyKey }).returning();
  const total = p.refundedKrw + amt;
  await tx.update(payments).set({ refundedKrw: total, status: total >= p.amountKrw ? 'REFUNDED' : 'PARTIALLY_REFUNDED' }).where(eq(payments.id, p.id));
  await audit(tx, actor, 'payment.refund', 'payment', p.id, { amountKrw: amt, reason });
  return r!;
}
