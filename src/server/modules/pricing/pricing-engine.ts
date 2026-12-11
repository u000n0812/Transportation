import { hhmmToMinutes, isWeekend } from '../../lib/clock';

/**
 * 가격 엔진 (순수 함수). 금액은 모두 KRW 정수.
 * 가격 숫자는 코드에 하드코딩하지 않고 PricingRule(관리자 수정 가능)에서 읽는다.
 */
export type PricingRuleLite = {
  code: string;
  label: string;
  amountKrw: number;
  threshold: number;
  unitLabel: string;
  fieldVariable: boolean;
  isSample: boolean;
  active: boolean;
};

export const PRICING_RULE_CODES = [
  'BASE_DELIVERY',
  'DISTANCE',
  'SIZE_CLASS',
  'WEIGHT',
  'TIME_WINDOW',
  'EVENING',
  'WEEKEND',
  'NO_ELEVATOR_STAIRS',
  'LADDER_TRUCK',
  'EXTRA_WORKER',
  'INSTALLATION',
  'WALL_MOUNT',
  'FURNITURE_MOVE',
  'FURNITURE_DISPOSAL',
  'STORAGE',
  'REMOTE_AREA',
  'SPECIAL_HANDLING',
  'MERCHANT_SUBSIDY',
] as const;
export type PricingRuleCode = (typeof PRICING_RULE_CODES)[number];

export type QuoteGroup = 'BASE' | 'TIME_WINDOW' | 'INSTALLATION' | 'STAIRS' | 'EXTRA_WORKER' | 'OTHER';
export const QUOTE_GROUP_LABELS: Record<QuoteGroup, string> = {
  BASE: '기본 배송비',
  TIME_WINDOW: '시간대 지정비',
  INSTALLATION: '설치비',
  STAIRS: '계단 작업 예상비',
  EXTRA_WORKER: '추가 인력비',
  OTHER: '기타',
};

const GROUP_OF: Record<PricingRuleCode, QuoteGroup> = {
  BASE_DELIVERY: 'BASE',
  DISTANCE: 'BASE',
  SIZE_CLASS: 'BASE',
  WEIGHT: 'BASE',
  REMOTE_AREA: 'BASE',
  TIME_WINDOW: 'TIME_WINDOW',
  EVENING: 'TIME_WINDOW',
  WEEKEND: 'TIME_WINDOW',
  INSTALLATION: 'INSTALLATION',
  WALL_MOUNT: 'INSTALLATION',
  NO_ELEVATOR_STAIRS: 'STAIRS',
  LADDER_TRUCK: 'STAIRS',
  EXTRA_WORKER: 'EXTRA_WORKER',
  FURNITURE_MOVE: 'OTHER',
  FURNITURE_DISPOSAL: 'OTHER',
  STORAGE: 'OTHER',
  SPECIAL_HANDLING: 'OTHER',
  MERCHANT_SUBSIDY: 'OTHER',
};

export type QuoteInput = {
  items: Array<{ name: string; quantity: number; capacityUnits: number; weightKg: number; requiresInstallation: boolean; fragile: boolean }>;
  distanceKm: number;
  remoteArea: boolean;
  site: {
    floor: number;
    hasElevator: boolean;
    elevatorUsable: boolean;
    stairsWork: boolean;
    ladderTruckLikely: boolean;
    moveExistingFurniture: boolean;
    disposeExistingFurniture: boolean;
    installationRequested: boolean;
    wallMount: boolean;
  };
  workerCount: number;
  timeWindow: { start: string; end: string } | null;
  date: string | null;
  storageDays: number;
  merchantContract: { subsidyKrwPerOrder: number } | null;
};

export type QuoteLineItem = {
  code: PricingRuleCode;
  label: string;
  group: QuoteGroup;
  quantity: number;
  unitAmountKrw: number;
  amountKrw: number;
  fieldVariable: boolean;
  isSample: boolean;
};

export type QuoteResult = {
  baseFeeKrw: number;
  lineItems: QuoteLineItem[];
  discounts: QuoteLineItem[];
  groups: Array<{ group: QuoteGroup; label: string; amountKrw: number }>;
  subtotalKrw: number;
  discountKrw: number;
  totalKrw: number;
  fieldVariableKrw: number;
  currency: 'KRW';
  assumptions: string[];
  containsSamplePrices: boolean;
};

const EVENING_START_MIN = 18 * 60;

export function calculateQuote(input: QuoteInput, rules: PricingRuleLite[]): QuoteResult {
  const byCode = new Map<string, PricingRuleLite>();
  for (const r of rules) if (r.active) byCode.set(r.code, r);

  const lines: QuoteLineItem[] = [];
  const discounts: QuoteLineItem[] = [];
  const assumptions: string[] = [];

  const add = (code: PricingRuleCode, quantity: number) => {
    const r = byCode.get(code);
    if (!r || quantity <= 0) return;
    const qty = Math.ceil(quantity);
    const amount = r.amountKrw * qty;
    if (amount === 0) return;
    lines.push({ code, label: r.label, group: GROUP_OF[code], quantity: qty, unitAmountKrw: r.amountKrw, amountKrw: amount, fieldVariable: r.fieldVariable, isSample: r.isSample });
  };
  const threshold = (code: PricingRuleCode) => byCode.get(code)?.threshold ?? 0;

  const totalUnits = input.items.reduce((s, i) => s + i.capacityUnits * i.quantity, 0);
  const totalWeight = input.items.reduce((s, i) => s + i.weightKg * i.quantity, 0);
  const installQty = input.items.filter((i) => i.requiresInstallation).reduce((s, i) => s + i.quantity, 0);
  const fragile = input.items.some((i) => i.fragile);

  add('BASE_DELIVERY', 1);
  add('DISTANCE', Math.max(0, input.distanceKm - threshold('DISTANCE')));
  add('SIZE_CLASS', Math.max(0, totalUnits - threshold('SIZE_CLASS')));
  add('WEIGHT', Math.max(0, Math.floor(totalWeight) - threshold('WEIGHT')));
  if (input.remoteArea) add('REMOTE_AREA', 1);

  if (input.timeWindow) {
    add('TIME_WINDOW', 1);
    if (hhmmToMinutes(input.timeWindow.start) >= EVENING_START_MIN) add('EVENING', 1);
  }
  if (input.date && isWeekend(input.date)) add('WEEKEND', 1);

  const noLift = !input.site.hasElevator || !input.site.elevatorUsable || input.site.stairsWork;
  if (noLift) {
    add('NO_ELEVATOR_STAIRS', Math.max(0, input.site.floor - threshold('NO_ELEVATOR_STAIRS')));
    assumptions.push('계단 작업비는 입력한 층수 기준 예상치이며, 현장 상황에 따라 변경될 수 있습니다.');
  }
  if (input.site.ladderTruckLikely) {
    add('LADDER_TRUCK', 1);
    assumptions.push('사다리차 비용은 예상치이며 현장 확인 후 확정됩니다.');
  }

  add('EXTRA_WORKER', Math.max(0, input.workerCount - Math.max(1, threshold('EXTRA_WORKER'))));
  if (input.site.installationRequested || installQty > 0) add('INSTALLATION', Math.max(installQty, input.site.installationRequested ? 1 : 0));
  if (input.site.wallMount) add('WALL_MOUNT', 1);
  if (input.site.moveExistingFurniture) add('FURNITURE_MOVE', 1);
  if (input.site.disposeExistingFurniture) add('FURNITURE_DISPOSAL', 1);
  add('STORAGE', Math.max(0, input.storageDays - threshold('STORAGE')));
  if (fragile) add('SPECIAL_HANDLING', 1);

  const subtotal = lines.reduce((s, l) => s + l.amountKrw, 0);

  const subsidyRule = byCode.get('MERCHANT_SUBSIDY');
  const subsidy = Math.min(subtotal, Math.max(0, input.merchantContract?.subsidyKrwPerOrder ?? 0));
  if (subsidyRule && subsidy > 0) {
    discounts.push({ code: 'MERCHANT_SUBSIDY', label: subsidyRule.label, group: 'OTHER', quantity: 1, unitAmountKrw: -subsidy, amountKrw: -subsidy, fieldVariable: false, isSample: subsidyRule.isSample });
  }
  const discountKrw = discounts.reduce((s, d) => s - d.amountKrw, 0);
  const total = Math.max(0, subtotal - discountKrw);

  const groups = (Object.keys(QUOTE_GROUP_LABELS) as QuoteGroup[]).map((g) => ({
    group: g,
    label: QUOTE_GROUP_LABELS[g],
    amountKrw: lines.filter((l) => l.group === g).reduce((s, l) => s + l.amountKrw, 0),
  }));

  const containsSamplePrices = [...lines, ...discounts].some((l) => l.isSample);
  if (containsSamplePrices) assumptions.push('표시된 금액은 실제 요금이 아닌 SAMPLE 가격 규칙으로 계산되었습니다.');
  assumptions.push(`이동거리 ${input.distanceKm.toFixed(1)}km 는 지도 provider 의 추정값입니다.`);

  return {
    baseFeeKrw: lines.filter((l) => l.code === 'BASE_DELIVERY').reduce((s, l) => s + l.amountKrw, 0),
    lineItems: lines,
    discounts,
    groups,
    subtotalKrw: subtotal,
    discountKrw,
    totalKrw: total,
    fieldVariableKrw: lines.filter((l) => l.fieldVariable).reduce((s, l) => s + l.amountKrw, 0),
    currency: 'KRW',
    assumptions,
    containsSamplePrices,
  };
}

export function formatKrw(n: number): string {
  return new Intl.NumberFormat('ko-KR').format(n) + '원';
}
