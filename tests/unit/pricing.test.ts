import { describe, expect, it } from 'vitest';
import { calculateQuote, type PricingRuleLite, type QuoteInput } from '@/server/modules/pricing/pricing-engine';

// 테스트용 규칙 (금액은 계산 검증용 임의값, 실제 가격 아님)
const rule = (code: string, amountKrw: number, threshold = 0, fieldVariable = false): PricingRuleLite => ({ code, label: code, amountKrw, threshold, unitLabel: '건', fieldVariable, isSample: true, active: true });
const RULES = [
  rule('BASE_DELIVERY', 10000),
  rule('DISTANCE', 100, 10),
  rule('SIZE_CLASS', 1000, 2),
  rule('WEIGHT', 10, 30),
  rule('TIME_WINDOW', 3000),
  rule('EVENING', 2000),
  rule('WEEKEND', 4000),
  rule('NO_ELEVATOR_STAIRS', 5000, 1, true),
  rule('LADDER_TRUCK', 50000, 0, true),
  rule('EXTRA_WORKER', 20000, 1),
  rule('INSTALLATION', 15000),
  rule('WALL_MOUNT', 7000, 0, true),
  rule('FURNITURE_MOVE', 8000),
  rule('FURNITURE_DISPOSAL', 9000),
  rule('STORAGE', 500, 3),
  rule('REMOTE_AREA', 6000),
  rule('SPECIAL_HANDLING', 1500),
  rule('MERCHANT_SUBSIDY', 0),
];

const base: QuoteInput = {
  items: [{ name: '소파', quantity: 1, capacityUnits: 4, weightKg: 50.6, requiresInstallation: false, fragile: false }],
  distanceKm: 12.2,
  remoteArea: false,
  site: { floor: 3, hasElevator: true, elevatorUsable: true, stairsWork: false, ladderTruckLikely: false, moveExistingFurniture: false, disposeExistingFurniture: false, installationRequested: false, wallMount: false },
  workerCount: 1,
  timeWindow: { start: '09:00', end: '12:00' },
  date: '2026-12-14', // 월요일
  storageDays: 0,
  merchantContract: null,
};

describe('pricing engine', () => {
  it('기본 + 거리 + 크기 + 중량 + 시간대 계산, KRW 정수', () => {
    const q = calculateQuote(base, RULES);
    // 10000 + ceil(2.2)*100 + (4-2)*1000 + (50-30)*10 + 3000
    expect(q.totalKrw).toBe(10000 + 300 + 2000 + 200 + 3000);
    expect(Number.isInteger(q.totalKrw)).toBe(true);
    expect(q.groups.find((g) => g.group === 'BASE')!.amountKrw).toBe(12500);
    expect(q.groups.find((g) => g.group === 'TIME_WINDOW')!.amountKrw).toBe(3000);
    expect(q.containsSamplePrices).toBe(true);
  });

  it('저녁/주말 할증', () => {
    const q = calculateQuote({ ...base, timeWindow: { start: '18:00', end: '21:00' }, date: '2026-12-12' }, RULES);
    const codes = q.lineItems.map((l) => l.code);
    expect(codes).toContain('EVENING');
    expect(codes).toContain('WEEKEND');
  });

  it('엘리베이터 불가 시 계단 작업비는 현장 변동 항목으로 표시', () => {
    const q = calculateQuote({ ...base, site: { ...base.site, elevatorUsable: false, floor: 4, ladderTruckLikely: true } }, RULES);
    const stairs = q.lineItems.find((l) => l.code === 'NO_ELEVATOR_STAIRS')!;
    expect(stairs.quantity).toBe(3);
    expect(stairs.fieldVariable).toBe(true);
    expect(q.fieldVariableKrw).toBe(15000 + 50000);
    expect(q.assumptions.some((a) => a.includes('계단'))).toBe(true);
  });

  it('설치/추가 인력/폐기/보관/파손주의', () => {
    const q = calculateQuote(
      {
        ...base,
        items: [{ ...base.items[0]!, requiresInstallation: true, fragile: true, quantity: 2 }],
        workerCount: 2,
        storageDays: 5,
        site: { ...base.site, disposeExistingFurniture: true, moveExistingFurniture: true, wallMount: true },
      },
      RULES,
    );
    const by = Object.fromEntries(q.lineItems.map((l) => [l.code, l.amountKrw]));
    expect(by.INSTALLATION).toBe(30000);
    expect(by.EXTRA_WORKER).toBe(20000);
    expect(by.FURNITURE_DISPOSAL).toBe(9000);
    expect(by.FURNITURE_MOVE).toBe(8000);
    expect(by.STORAGE).toBe(1000);
    expect(by.SPECIAL_HANDLING).toBe(1500);
    expect(by.WALL_MOUNT).toBe(7000);
  });

  it('판매사 보조금은 할인으로 차감되고 총액은 음수가 되지 않는다', () => {
    const q = calculateQuote({ ...base, merchantContract: { subsidyKrwPerOrder: 999999 } }, RULES);
    expect(q.totalKrw).toBe(0);
    expect(q.discountKrw).toBe(q.subtotalKrw);
  });

  it('비활성 규칙은 적용되지 않는다', () => {
    const rules = RULES.map((r) => (r.code === 'TIME_WINDOW' ? { ...r, active: false } : r));
    const q = calculateQuote(base, rules);
    expect(q.lineItems.some((l) => l.code === 'TIME_WINDOW')).toBe(false);
  });
});
