import { describe, expect, it } from 'vitest';
import { getEarliestBookableDate, isBookingImpacted } from '@/server/modules/booking/bookable-date';
import { DEFAULT_SETTINGS } from '@/server/config/defaults';

const booking = { ...DEFAULT_SETTINGS.booking, minLeadDays: 1, buffers: { inspected: 1, arrivedUninspected: 2, etaMedium: 2, etaHigh: 1 }, allowLowConfidence: false };
const base = { today: '2026-12-11', booking, provisionalBookingEnabled: true, actualArrivalAt: null, inboundEta: null, inboundEtaConfidence: null } as const;

describe('getEarliestBookableDate', () => {
  it('검수 완료: 실입고일 + buffer, 최소 리드타임 이상', () => {
    const r = getEarliestBookableDate({ ...base, status: 'STORED', actualArrivalAt: new Date('2026-12-10T01:00:00Z') });
    expect(r).toMatchObject({ bookable: true, earliestDate: '2026-12-12', provisional: false });
  });
  it('ETA HIGH: ETA + 1일, 입고 전 예약(provisional)', () => {
    const r = getEarliestBookableDate({ ...base, status: 'INBOUND_CONFIRMED', inboundEta: '2026-12-15', inboundEtaConfidence: 'HIGH' });
    expect(r).toMatchObject({ bookable: true, earliestDate: '2026-12-16', provisional: true, basis: 'ETA_HIGH' });
  });
  it('ETA MEDIUM: ETA + 2일', () => {
    const r = getEarliestBookableDate({ ...base, status: 'INBOUND_CONFIRMED', inboundEta: '2026-12-15', inboundEtaConfidence: 'MEDIUM' });
    expect(r.earliestDate).toBe('2026-12-17');
  });
  it('ETA LOW 는 기본 설정에서 예약 불가', () => {
    const r = getEarliestBookableDate({ ...base, status: 'INBOUND_PENDING', inboundEta: '2026-12-15', inboundEtaConfidence: 'LOW' });
    expect(r.bookable).toBe(false);
  });
  it('ETA 없음 / ETA 경과 미입고 → 예약 불가', () => {
    expect(getEarliestBookableDate({ ...base, status: 'INBOUND_PENDING' }).bookable).toBe(false);
    expect(getEarliestBookableDate({ ...base, status: 'INBOUND_CONFIRMED', inboundEta: '2026-12-09', inboundEtaConfidence: 'HIGH' }).bookable).toBe(false);
  });
  it('입고 전 예약 기능을 끄면 입고 전에는 예약 불가', () => {
    const r = getEarliestBookableDate({ ...base, provisionalBookingEnabled: false, status: 'INBOUND_CONFIRMED', inboundEta: '2026-12-15', inboundEtaConfidence: 'HIGH' });
    expect(r.bookable).toBe(false);
  });
  it('파손 검수 / 배송완료 상태는 예약 불가', () => {
    expect(getEarliestBookableDate({ ...base, status: 'INSPECTED_DAMAGED' }).bookable).toBe(false);
    expect(getEarliestBookableDate({ ...base, status: 'DELIVERED' }).bookable).toBe(false);
  });
  it('ETA 변경 영향 분석', () => {
    const later = getEarliestBookableDate({ ...base, status: 'INBOUND_CONFIRMED', inboundEta: '2026-12-20', inboundEtaConfidence: 'HIGH' });
    expect(isBookingImpacted('2026-12-16', later).impacted).toBe(true);
    expect(isBookingImpacted('2026-12-22', later).impacted).toBe(false);
  });
});
