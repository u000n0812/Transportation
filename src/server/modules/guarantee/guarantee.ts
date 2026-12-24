import { and, eq, inArray } from 'drizzle-orm';
import type { DbOrTx, Tx } from '../../db/client';
import { payments, type PolicySnapshot } from '../../db/schema';
import type { SettingsShape } from '../../config/defaults';
import { addDays, now, seoulDate, seoulDateTime } from '../../lib/clock';
import type { Actor } from '../audit/audit.service';
import { getSetting } from '../settings/settings.service';

/** 지금 신청하면 적용될 취소·반품·보상 조건. 예약에 저장해 이후 설정 변경이 고객에게 불리하게 소급되지 않게 한다 */
export async function buildPolicySnapshot(db: DbOrTx): Promise<PolicySnapshot> {
  const cancel = await getSetting('cancellation_policy', db);
  const returns = await getSetting('return_policy', db);
  const g = await getSetting('service_guarantee', db);
  return { cancelStages: cancel.stages, returns, failedDeliveryFeeKrw: g.customerFaultFeeKrw, lateGraceMinutes: g.lateGraceMinutes, lateCompensationRate: g.lateCompensationRate };
}

/** 예약에 적용되는 조건: 신청 시점 조건, 없으면(이전 데이터) 현재 설정 */
export async function guaranteeOf(db: DbOrTx, b: { policySnapshot: PolicySnapshot | null }): Promise<PolicySnapshot> {
  return b.policySnapshot ?? (await buildPolicySnapshot(db));
}

/**
 * 예약 배송비 환불 (이미 환불한 금액을 뺀 범위에서). 실제 환불액을 반환하고, 결제가 없거나 남은 금액이 없으면 0.
 * includeExtras: 배송 실패처럼 서비스 자체가 제공되지 않은 경우 승인된 현장 추가비도 함께 환불
 */
export async function refundBookingInTx(tx: Tx, actor: Actor, bookingId: string, amountKrw: number, reason: string, key: string, opts: { includeExtras?: boolean } = {}): Promise<number> {
  const { refundPaymentInTx } = await import('../payments/payment.service');
  const rows = await tx.select().from(payments).where(and(eq(payments.bookingId, bookingId), inArray(payments.status, ['CONFIRMED', 'PARTIALLY_REFUNDED'])));
  let total = 0;
  for (const p of rows) {
    if (p.purpose !== 'BOOKING' && !opts.includeExtras) continue;
    const want = p.purpose === 'BOOKING' ? amountKrw : p.amountKrw;
    const amt = Math.min(want, p.amountKrw - p.refundedKrw);
    if (amt <= 0) continue;
    total += (await refundPaymentInTx(tx, actor, p.id, amt, reason, `${key}-${p.id}`)).amountKrw;
  }
  return total;
}

/** 이 날짜까지의 "기사 미확정" 신청은 더 기다리지 않는다. 전날 마감 시각이 지나면 내일, 아니면 오늘 */
export function noDriverCutoffDate(cfg: Pick<SettingsShape['service_guarantee'], 'noDriverDecisionTime'>): string {
  const today = seoulDate();
  return now() >= seoulDateTime(today, cfg.noDriverDecisionTime) ? addDays(today, 1) : today;
}

export async function claimDueAt(db: DbOrTx): Promise<Date> {
  const sla = await getSetting('support_sla', db);
  return new Date(now().getTime() + sla.claimHours * 3_600_000);
}
