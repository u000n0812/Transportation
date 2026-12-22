import { describe, expect, it } from 'vitest';
import { evaluateDesiredDate } from '@/shared/desired-date';

const dates = [
  { date: '2026-03-10', fits: true },
  { date: '2026-03-11', fits: false },
  { date: '2026-03-12', fits: true },
  { date: '2026-03-14', fits: true },
  { date: '2026-03-15', fits: true },
];
const base = { today: '2026-03-08', earliestDate: '2026-03-10', horizonEnd: '2026-03-22', dates };

describe('희망 수령일 판정', () => {
  it('가능한 날짜면 AVAILABLE, 대안 없음', () => {
    const r = evaluateDesiredDate({ ...base, desired: '2026-03-12' });
    expect(r.status).toBe('AVAILABLE');
    expect(r.alternatives).toEqual([]);
  });
  it('마감된 날짜면 FULL + 가까운 날짜 3개 (같은 거리면 이후 날짜 우선)', () => {
    const r = evaluateDesiredDate({ ...base, desired: '2026-03-11' });
    expect(r.status).toBe('FULL');
    expect(r.alternatives).toEqual(['2026-03-10', '2026-03-12', '2026-03-14']);
    const r2 = evaluateDesiredDate({ ...base, desired: '2026-03-13', maxAlternatives: 1 });
    expect(r2.alternatives).toEqual(['2026-03-14']);
  });
  it('입고 전 날짜는 TOO_EARLY 로 이유를 설명한다', () => {
    const r = evaluateDesiredDate({ ...base, desired: '2026-03-09' });
    expect(r.status).toBe('TOO_EARLY');
    expect(r.message).toContain('2026-03-10');
    expect(r.alternatives[0]).toBe('2026-03-10');
  });
  it('예약 오픈 범위를 넘으면 BEYOND_HORIZON', () => {
    expect(evaluateDesiredDate({ ...base, desired: '2026-04-01' }).status).toBe('BEYOND_HORIZON');
  });
  it('오늘/과거는 PAST, 입고일 미정이면 대안 없이 TOO_EARLY', () => {
    expect(evaluateDesiredDate({ ...base, desired: '2026-03-08' }).status).toBe('PAST');
    const r = evaluateDesiredDate({ ...base, earliestDate: null, desired: '2026-03-12' });
    expect(r.status).toBe('TOO_EARLY');
    expect(r.alternatives).toEqual([]);
  });
});
