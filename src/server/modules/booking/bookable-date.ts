import type { EtaConfidence, ShipmentStatus } from '../../db/schema';
import { addDays, maxDate, seoulDate } from '../../lib/clock';
import type { SettingsShape } from '../../config/defaults';

/**
 * 예약 가능 최초일 계산 (H5: 예약 가능일을 "부산 거점 입고확정일"과 연동).
 * 순수 함수 — DB/시계 의존성 없이 입력만으로 결정된다.
 */
export type BookabilityInput = {
  status: ShipmentStatus;
  actualArrivalAt: Date | null;
  inboundEta: string | null;
  inboundEtaConfidence: EtaConfidence | null;
  today: string; // 서울 기준 오늘 (YYYY-MM-DD)
  booking: SettingsShape['booking'];
  provisionalBookingEnabled: boolean;
};

export type BookabilityBasis = 'ACTUAL_ARRIVAL_INSPECTED' | 'ARRIVED_PENDING_INSPECTION' | 'ETA_HIGH' | 'ETA_MEDIUM';

export type Bookability =
  | { bookable: true; earliestDate: string; provisional: boolean; basis: BookabilityBasis; reason: string }
  | { bookable: false; earliestDate: null; provisional: false; basis: null; reason: string };

const notBookable = (reason: string): Bookability => ({ bookable: false, earliestDate: null, provisional: false, basis: null, reason });

const INSPECTED_STATES: ShipmentStatus[] = ['INSPECTED_OK', 'STORED', 'BOOKING_AVAILABLE', 'BOOKED', 'ALLOCATED'];
const ARRIVED_UNINSPECTED: ShipmentStatus[] = ['ARRIVED_AT_HUB', 'INSPECTION_PENDING'];
const PRE_ARRIVAL: ShipmentStatus[] = ['INBOUND_PENDING', 'INBOUND_CONFIRMED'];

export function getEarliestBookableDate(input: BookabilityInput): Bookability {
  const { status, booking, today } = input;
  const minDate = addDays(today, booking.minLeadDays);

  if (INSPECTED_STATES.includes(status)) {
    if (!input.actualArrivalAt) return notBookable('실입고 시각이 기록되지 않았습니다.');
    const base = addDays(seoulDate(input.actualArrivalAt), booking.buffers.inspected);
    return { bookable: true, earliestDate: maxDate(base, minDate), provisional: false, basis: 'ACTUAL_ARRIVAL_INSPECTED', reason: '거점 입고 및 검수 완료 기준' };
  }

  if (ARRIVED_UNINSPECTED.includes(status)) {
    if (!input.provisionalBookingEnabled) return notBookable('검수 완료 후 예약할 수 있습니다.');
    const arrival = input.actualArrivalAt ? seoulDate(input.actualArrivalAt) : today;
    const base = addDays(arrival, booking.buffers.arrivedUninspected);
    return { bookable: true, earliestDate: maxDate(base, minDate), provisional: true, basis: 'ARRIVED_PENDING_INSPECTION', reason: '거점 도착, 검수 대기 (검수 결과에 따라 변경될 수 있음)' };
  }

  if (PRE_ARRIVAL.includes(status)) {
    if (!input.provisionalBookingEnabled) return notBookable('거점 입고 후 예약할 수 있습니다.');
    if (!input.inboundEta || !input.inboundEtaConfidence) return notBookable('판매업체의 입고예정일이 아직 등록되지 않았습니다.');
    if (input.inboundEta < today) return notBookable('입고예정일이 지났으나 아직 입고되지 않았습니다. 입고 확정 후 예약할 수 있습니다.');
    if (input.inboundEtaConfidence === 'LOW' && !booking.allowLowConfidence) return notBookable('입고예정일 신뢰도가 낮아 아직 예약할 수 없습니다.');
    const buffer = input.inboundEtaConfidence === 'HIGH' ? booking.buffers.etaHigh : booking.buffers.etaMedium;
    const base = addDays(input.inboundEta, buffer);
    return {
      bookable: true,
      earliestDate: maxDate(base, minDate),
      provisional: true,
      basis: input.inboundEtaConfidence === 'HIGH' ? 'ETA_HIGH' : 'ETA_MEDIUM',
      reason: `입고예정일(${input.inboundEta}, 신뢰도 ${input.inboundEtaConfidence}) + 버퍼 ${buffer}일 기준`,
    };
  }

  const reasons: Partial<Record<ShipmentStatus, string>> = {
    CREATED: '입고 정보가 아직 등록되지 않았습니다.',
    INSPECTED_DAMAGED: '입고 검수에서 이상(파손 또는 다른 상품)이 확인되어 판매업체 확인 중입니다.',
    CANCELLED: '취소된 배송입니다.',
    DELIVERED: '이미 배송이 완료되었습니다.',
    DELIVERY_FAILED: '배송 실패 처리 중입니다. 운영팀이 재배송 일정을 안내합니다.',
  };
  return notBookable(reasons[status] ?? '현재 상태에서는 예약/변경할 수 없습니다.');
}

/** ETA 변경 시 기존 예약이 영향을 받는지 판단 (예약일 < 새 최초 예약가능일) */
export function isBookingImpacted(bookingDate: string, newBookability: Bookability): { impacted: boolean; reason: string } {
  if (!newBookability.bookable) return { impacted: true, reason: newBookability.reason };
  if (bookingDate < newBookability.earliestDate) return { impacted: true, reason: `새 예약가능일 ${newBookability.earliestDate} 이전 예약` };
  return { impacted: false, reason: '영향 없음' };
}
