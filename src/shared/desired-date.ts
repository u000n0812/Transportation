/**
 * 수령자가 직접 입력한 "희망 수령일"이 예약 가능한지 판정하고, 불가하면 가장 가까운 대안 날짜를 제시한다.
 * 서버/클라이언트 공용 순수 함수 (DB·네트워크 접근 없음).
 */
export type DesiredDateStatus = 'AVAILABLE' | 'PAST' | 'TOO_EARLY' | 'BEYOND_HORIZON' | 'FULL';

export type DesiredDateResult = { status: DesiredDateStatus; message: string; alternatives: string[] };

const DAY = 86_400_000;
const toTime = (d: string) => Date.parse(`${d}T00:00:00Z`);

export function evaluateDesiredDate(args: {
  desired: string;
  today: string;
  /** 상품 입고 일정 등으로 계산된 가장 이른 예약 가능일 (null 이면 아직 예약 불가) */
  earliestDate: string | null;
  horizonEnd: string;
  /** 날짜별로 이 상품이 들어갈 수 있는 시간대가 하나라도 있는지 */
  dates: Array<{ date: string; fits: boolean }>;
  maxAlternatives?: number;
}): DesiredDateResult {
  const { desired, today, earliestDate, horizonEnd } = args;
  const fitting = [...new Set(args.dates.filter((d) => d.fits).map((d) => d.date))].sort();
  const t = toTime(desired);
  const alternatives = fitting
    .map((d) => ({ d, dist: Math.abs(toTime(d) - t) / DAY, after: toTime(d) >= t ? 0 : 1 }))
    // 가까운 날짜 우선, 같은 거리면 희망일 이후 날짜 우선 (늦게 받는 것이 일찍 받는 것보다 대체로 수용 가능)
    .sort((a, b) => a.dist - b.dist || a.after - b.after || a.d.localeCompare(b.d))
    .slice(0, args.maxAlternatives ?? 3)
    .map((x) => x.d)
    .sort();
  if (desired <= today) return { status: 'PAST', message: '오늘 이후 날짜를 선택해 주세요.', alternatives };
  if (!earliestDate) return { status: 'TOO_EARLY', message: '상품 입고 일정이 확정되면 날짜를 고를 수 있습니다.', alternatives: [] };
  if (desired < earliestDate) return { status: 'TOO_EARLY', message: `상품이 부산 거점에 입고된 뒤 배송할 수 있어 ${earliestDate}부터 가능합니다.`, alternatives };
  if (desired > horizonEnd) return { status: 'BEYOND_HORIZON', message: `배송 예약은 ${horizonEnd}까지 열려 있습니다. 일정이 열리면 다시 안내드립니다.`, alternatives };
  if (fitting.includes(desired)) return { status: 'AVAILABLE', message: '희망하신 날짜에 받으실 수 있습니다. 시간대를 골라 주세요.', alternatives: [] };
  return { status: 'FULL', message: '희망하신 날짜는 배송 가능 용량(차량·인력)이 마감되었습니다.', alternatives };
}
