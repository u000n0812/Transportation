import { describe, expect, it } from 'vitest';
import { computeDriverPay, DEFAULT_FEE_POLICY } from '@/server/modules/payouts/fee-policy';

const P = { ...DEFAULT_FEE_POLICY, baseRate: 0.1, earlyConfirmDays: 2, earlyConfirmDiscount: 0.02, roundTripDiscount: 0.01, minPayPerJobKrw: 40000, minPayPerHourKrw: 25000 };
const base = { grossKrw: 100000, leadDays: 1, roundTrip: false, estMinutes: 60, maxFeeRate: 0.15 };

describe('기사 보상 계산', () => {
  it('기본 수수료율 적용', () => {
    const r = computeDriverPay(P, base);
    expect(r.feeKrw).toBe(10000);
    expect(r.driverPayKrw).toBe(90000);
    expect(r.perHourKrw).toBe(90000);
    expect(r.floorApplied).toBe(false);
  });
  it('조기 확정·왕복이면 수수료가 내려간다', () => {
    const r = computeDriverPay(P, { ...base, leadDays: 3, roundTrip: true });
    expect(r.feeKrw).toBe(7000);
    expect(r.discounts).toHaveLength(2);
  });
  it('수수료율은 상한을 넘지 않는다', () => {
    const r = computeDriverPay({ ...P, baseRate: 0.4 }, { ...base, maxFeeRate: 0.15 });
    expect(r.feeKrw).toBe(15000);
  });
  it('최저 보상(건당·시간당)에 못 미치면 수수료를 먼저 줄인다', () => {
    // 50,000원 · 2시간 → 시간당 최저 25,000 × 2 = 50,000 → 수수료 0
    const r = computeDriverPay(P, { ...base, grossKrw: 50000, estMinutes: 120 });
    expect(r.feeKrw).toBe(0);
    expect(r.driverPayKrw).toBe(50000);
    expect(r.floorApplied).toBe(true);
    expect(r.belowFloor).toBe(false);
  });
  it('수수료 0 으로도 모자라면 단가 미달로 표시한다 (기사 몫은 깎지 않음)', () => {
    const r = computeDriverPay(P, { ...base, grossKrw: 30000 });
    expect(r.feeKrw).toBe(0);
    expect(r.driverPayKrw).toBe(30000);
    expect(r.belowFloor).toBe(true);
  });
  it('정액제(SUBSCRIPTION)는 건당 수수료 0', () => {
    const r = computeDriverPay({ ...P, mode: 'SUBSCRIPTION' }, base);
    expect(r.feeKrw).toBe(0);
    expect(r.driverPayKrw).toBe(100000);
  });
});
