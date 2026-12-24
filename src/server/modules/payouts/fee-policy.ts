import { and, asc, desc, eq, gt, lte } from 'drizzle-orm';
import { z } from 'zod';
import { getDb, type DbOrTx } from '../../db/client';
import { feePolicies } from '../../db/schema';
import { AppError, forbidden } from '../../lib/errors';
import { now } from '../../lib/clock';
import { audit, type Actor } from '../audit/audit.service';
import { getSetting } from '../settings/settings.service';

/**
 * 기사 수수료·보상 단가 정책.
 *
 * 보상 단가를 지키는 장치
 * 1) 상한: 수수료율은 설정 상한(payout.maxFeeRate)을 넘을 수 없다 (정책 등록 시 거절).
 * 2) 사전 고지: 새 정책은 고지 기간(payout.noticeDays) 이후에만 효력이 생긴다. 기사 보드에 예정 변경을 공개한다.
 * 3) 소급 금지: 기사가 운행을 확정하는 순간의 수수료율·보상액을 예약에 고정한다 (DB 트리거로도 변경 차단).
 * 4) 최저 보상: 건당·시간당 최저 보상에 못 미치면 수수료를 먼저 깎는다(0까지). 그래도 모자라면 '단가 미달'로 표시해 가격 조정 대상으로 올린다.
 *
 * 수수료를 낮추는 요인 (플랫폼 비용이 실제로 줄어드는 행동에만 할인)
 * - 조기 확정: 배송일 N일 전 확정 → 운영자 대리 배차·긴급 섭외 비용 감소
 * - 왕복(귀로 집하 결합): 같은 운행에서 집하 물량을 처리 → 집하 전용 차량 비용 감소
 *
 * 모든 숫자는 가정값. 실제 요율은 사업 결정 + 법률 검토(운송주선업 해당 여부) 후 정한다.
 */

export type FeePolicy = typeof feePolicies.$inferSelect;

/** DB 에 정책이 없을 때 쓰는 기본값 (가정값) */
export const DEFAULT_FEE_POLICY: Omit<FeePolicy, 'id' | 'createdAt' | 'createdBy'> = {
  effectiveFrom: new Date(0),
  mode: 'RATE',
  baseRate: 0.1,
  earlyConfirmDays: 2,
  earlyConfirmDiscount: 0.02,
  roundTripDiscount: 0.01,
  minPayPerJobKrw: 40000,
  minPayPerHourKrw: 25000,
  subscriptionMonthlyKrw: 0,
  note: '기본 정책 (가정값)',
};

export async function getFeePolicyAt(at: Date, db: DbOrTx = getDb()): Promise<FeePolicy & { isDefault: boolean }> {
  const [row] = await db.select().from(feePolicies).where(lte(feePolicies.effectiveFrom, at)).orderBy(desc(feePolicies.effectiveFrom)).limit(1);
  if (row) return { ...row, isDefault: false };
  return { ...DEFAULT_FEE_POLICY, id: null as unknown as string, createdAt: new Date(0), createdBy: null, isDefault: true };
}

export async function upcomingFeePolicies(db: DbOrTx = getDb()) {
  return db.select().from(feePolicies).where(gt(feePolicies.effectiveFrom, now())).orderBy(asc(feePolicies.effectiveFrom));
}

export type PayBreakdown = {
  grossKrw: number;
  feeRate: number;
  feeKrw: number;
  driverPayKrw: number;
  /** 최저 보상 때문에 수수료를 깎았는지 */
  floorApplied: boolean;
  /** 수수료 0 으로도 최저 보상에 못 미침 → 가격 조정 필요 */
  belowFloor: boolean;
  estMinutes: number;
  perHourKrw: number;
  discounts: string[];
};

/** 건별 기사 보상 계산 (순수 함수) */
export function computeDriverPay(
  policy: Pick<FeePolicy, 'mode' | 'baseRate' | 'earlyConfirmDays' | 'earlyConfirmDiscount' | 'roundTripDiscount' | 'minPayPerJobKrw' | 'minPayPerHourKrw'>,
  input: { grossKrw: number; leadDays: number; roundTrip: boolean; estMinutes: number; maxFeeRate: number },
): PayBreakdown {
  const discounts: string[] = [];
  let rate = policy.mode === 'SUBSCRIPTION' ? 0 : policy.baseRate;
  if (policy.mode !== 'SUBSCRIPTION') {
    if (input.leadDays >= policy.earlyConfirmDays && policy.earlyConfirmDiscount > 0) {
      rate -= policy.earlyConfirmDiscount;
      discounts.push(`조기 확정(${policy.earlyConfirmDays}일 전) -${Math.round(policy.earlyConfirmDiscount * 1000) / 10}%p`);
    }
    if (input.roundTrip && policy.roundTripDiscount > 0) {
      rate -= policy.roundTripDiscount;
      discounts.push(`왕복(귀로 집하) -${Math.round(policy.roundTripDiscount * 1000) / 10}%p`);
    }
  }
  rate = Math.min(Math.max(0, rate), input.maxFeeRate);
  const minutes = Math.max(1, Math.round(input.estMinutes));
  const floor = Math.max(policy.minPayPerJobKrw, Math.ceil((policy.minPayPerHourKrw * minutes) / 60));
  let fee = Math.round(input.grossKrw * rate);
  let floorApplied = false;
  if (input.grossKrw - fee < floor) {
    // 최저 보상 우선: 수수료를 줄여 맞춘다
    fee = Math.max(0, input.grossKrw - floor);
    floorApplied = true;
  }
  const pay = input.grossKrw - fee;
  return {
    grossKrw: input.grossKrw,
    feeRate: input.grossKrw > 0 ? Math.round((fee / input.grossKrw) * 10000) / 10000 : 0,
    feeKrw: fee,
    driverPayKrw: pay,
    floorApplied,
    belowFloor: pay < floor,
    estMinutes: minutes,
    perHourKrw: Math.round((pay * 60) / minutes),
    discounts,
  };
}

export const FeePolicyInputSchema = z.object({
  effectiveFrom: z.coerce.date(),
  mode: z.enum(['RATE', 'SUBSCRIPTION']),
  baseRate: z.number().min(0).max(1),
  earlyConfirmDays: z.number().int().min(0).max(14),
  earlyConfirmDiscount: z.number().min(0).max(1),
  roundTripDiscount: z.number().min(0).max(1),
  minPayPerJobKrw: z.number().int().min(0).max(1_000_000),
  minPayPerHourKrw: z.number().int().min(0).max(200_000),
  subscriptionMonthlyKrw: z.number().int().min(0).max(1_000_000),
  note: z.string().trim().max(200).optional().nullable(),
});
export type FeePolicyInput = z.infer<typeof FeePolicyInputSchema>;

/** 정책 예약: 상한·고지 기간·최저 보상 축소 금지를 서버에서 강제 */
export async function scheduleFeePolicy(actor: Actor, input: FeePolicyInput) {
  if (actor.role !== 'ROLE_ADMIN') throw forbidden('관리자만 수수료 정책을 변경할 수 있습니다.');
  return getDb().transaction(async (tx) => {
    const cfg = await getSetting('payout', tx);
    if (input.baseRate > cfg.maxFeeRate) throw new AppError('VALIDATION_ERROR', `기본 수수료율은 상한 ${Math.round(cfg.maxFeeRate * 100)}% 를 넘을 수 없습니다.`);
    const earliest = new Date(now().getTime() + cfg.noticeDays * 86_400_000);
    if (input.effectiveFrom < earliest) throw new AppError('VALIDATION_ERROR', `정책 변경은 ${cfg.noticeDays}일 이상 사전 고지 후 적용됩니다.`);
    const current = await getFeePolicyAt(input.effectiveFrom, tx);
    if (input.minPayPerJobKrw < current.minPayPerJobKrw || input.minPayPerHourKrw < current.minPayPerHourKrw)
      throw new AppError('VALIDATION_ERROR', '최저 보상 단가는 낮출 수 없습니다 (보상 단가 유지 원칙).');
    const [row] = await tx
      .insert(feePolicies)
      .values({ ...input, note: input.note ?? null, createdBy: actor.userId })
      .returning();
    await audit(tx, actor, 'fee_policy.schedule', 'fee_policy', row!.id, { ...input, effectiveFrom: input.effectiveFrom.toISOString() });
    return row!;
  });
}

/** 아직 효력이 생기기 전의 예약 정책만 취소 가능 */
export async function cancelScheduledFeePolicy(actor: Actor, id: string) {
  if (actor.role !== 'ROLE_ADMIN') throw forbidden();
  return getDb().transaction(async (tx) => {
    const [row] = await tx.select().from(feePolicies).where(eq(feePolicies.id, id)).for('update');
    if (!row) throw new AppError('NOT_FOUND', '정책이 없습니다.');
    if (row.effectiveFrom <= now()) throw new AppError('CONFLICT', '이미 적용된 정책은 취소할 수 없습니다. 새 정책을 예약해 주세요.');
    await tx.delete(feePolicies).where(and(eq(feePolicies.id, id)));
    await audit(tx, actor, 'fee_policy.cancel', 'fee_policy', id);
    return { ok: true };
  });
}
