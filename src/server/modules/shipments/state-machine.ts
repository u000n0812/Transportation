import type { ShipmentStatus } from '../../db/schema';

/**
 * Shipment 상태 머신 (명시적 전이 테이블).
 * 전이마다 수행 가능한 actor 역할을 제한한다. 소유 범위(판매사/배정기사)는 transition service 에서 추가 검사한다.
 *
 * 역할 표기:
 *  - ROLE_* : 로그인 사용자
 *  - CUSTOMER_LINK : 예약 링크(토큰)로 접근한 고객
 *  - SYSTEM : 내부 자동 처리 (예약 확정, 자동 진행 등)
 */
export type TransitionActorRole =
  | 'SYSTEM'
  | 'ROLE_ADMIN'
  | 'ROLE_MERCHANT'
  | 'ROLE_DRIVER'
  | 'ROLE_CUSTOMER'
  | 'CUSTOMER_LINK'
  | 'ROLE_WAREHOUSE'
  | 'ROLE_INSTALLER'
  | 'ROLE_SUPPORT';

const OPS: TransitionActorRole[] = ['ROLE_ADMIN', 'ROLE_WAREHOUSE'];
const FIELD: TransitionActorRole[] = ['ROLE_DRIVER', 'ROLE_INSTALLER', 'ROLE_ADMIN'];
const CUSTOMER: TransitionActorRole[] = ['ROLE_CUSTOMER', 'CUSTOMER_LINK'];

type Rule = { from: ShipmentStatus[]; to: ShipmentStatus; roles: TransitionActorRole[]; note?: string };

export const TRANSITION_RULES: Rule[] = [
  { from: ['CREATED'], to: 'INBOUND_PENDING', roles: ['SYSTEM', 'ROLE_MERCHANT', 'ROLE_ADMIN'] },
  { from: ['INBOUND_PENDING'], to: 'INBOUND_CONFIRMED', roles: ['SYSTEM', 'ROLE_MERCHANT', ...OPS] },
  { from: ['INBOUND_CONFIRMED'], to: 'INBOUND_PENDING', roles: ['SYSTEM', 'ROLE_MERCHANT', ...OPS], note: 'ETA 신뢰도 하향' },
  { from: ['INBOUND_PENDING', 'INBOUND_CONFIRMED'], to: 'ARRIVED_AT_HUB', roles: OPS },
  { from: ['ARRIVED_AT_HUB'], to: 'INSPECTION_PENDING', roles: ['SYSTEM', ...OPS] },
  { from: ['INSPECTION_PENDING'], to: 'INSPECTED_OK', roles: OPS },
  { from: ['INSPECTION_PENDING'], to: 'INSPECTED_DAMAGED', roles: OPS },
  { from: ['INSPECTED_OK'], to: 'STORED', roles: ['SYSTEM', ...OPS] },
  { from: ['INSPECTED_DAMAGED'], to: 'STORED', roles: ['ROLE_ADMIN'], note: '판매사가 수용/보수 후 정상 처리' },
  { from: ['STORED'], to: 'BOOKING_AVAILABLE', roles: ['SYSTEM', 'ROLE_ADMIN'] },
  { from: ['BOOKING_AVAILABLE'], to: 'BOOKED', roles: ['SYSTEM', 'ROLE_ADMIN', ...CUSTOMER] },
  { from: ['BOOKED'], to: 'BOOKING_AVAILABLE', roles: ['SYSTEM', 'ROLE_ADMIN', ...CUSTOMER], note: '예약 취소/일정 변경' },
  { from: ['BOOKED'], to: 'ALLOCATED', roles: ['SYSTEM', 'ROLE_ADMIN'] },
  { from: ['ALLOCATED'], to: 'BOOKED', roles: ['SYSTEM', 'ROLE_ADMIN'], note: '배차 해제' },
  { from: ['ALLOCATED'], to: 'BOOKING_AVAILABLE', roles: ['SYSTEM', 'ROLE_ADMIN'], note: '배차 후 예약 취소' },
  { from: ['ALLOCATED'], to: 'LOADING', roles: FIELD },
  { from: ['LOADING'], to: 'OUT_FOR_DELIVERY', roles: FIELD },
  { from: ['OUT_FOR_DELIVERY'], to: 'ARRIVED', roles: FIELD },
  { from: ['OUT_FOR_DELIVERY', 'ARRIVED', 'INSTALLING'], to: 'DELIVERY_FAILED', roles: FIELD },
  { from: ['ARRIVED'], to: 'INSTALLING', roles: FIELD },
  { from: ['ARRIVED', 'INSTALLING'], to: 'DELIVERED', roles: FIELD },
  { from: ['DELIVERY_FAILED'], to: 'BOOKING_AVAILABLE', roles: OPS, note: '거점 재입고 후 재배송 예약' },
  { from: ['DELIVERY_FAILED', 'DELIVERED', 'INSPECTED_DAMAGED', 'STORED', 'BOOKING_AVAILABLE', 'BOOKED', 'CLAIM_RESOLVED', 'CLAIM_OPEN'], to: 'RETURN_REQUESTED', roles: ['ROLE_ADMIN', 'ROLE_MERCHANT', ...CUSTOMER], note: '고객 요청의 상태·기간·부담액 검사는 return.service' },
  { from: ['RETURN_REQUESTED'], to: 'RETURNING', roles: OPS },
  { from: ['RETURNING'], to: 'RETURNED', roles: OPS },
  { from: ['CREATED', 'INBOUND_PENDING', 'INBOUND_CONFIRMED'], to: 'CANCELLED', roles: ['ROLE_MERCHANT', 'ROLE_ADMIN'] },
  { from: ['DELIVERED'], to: 'CLAIM_OPEN', roles: ['SYSTEM', 'ROLE_ADMIN', 'ROLE_MERCHANT', 'ROLE_DRIVER', 'ROLE_SUPPORT', ...CUSTOMER] },
  { from: ['CLAIM_OPEN'], to: 'CLAIM_RESOLVED', roles: ['SYSTEM', 'ROLE_ADMIN', 'ROLE_SUPPORT'] },
  { from: ['CLAIM_RESOLVED'], to: 'CLAIM_OPEN', roles: ['ROLE_ADMIN', 'ROLE_SUPPORT'] },
];

export type TransitionCheck = { allowed: true } | { allowed: false; reason: 'NO_SUCH_TRANSITION' | 'ROLE_NOT_ALLOWED' };

export function checkTransition(from: ShipmentStatus, to: ShipmentStatus, role: string): TransitionCheck {
  const rules = TRANSITION_RULES.filter((r) => r.to === to && r.from.includes(from));
  if (rules.length === 0) return { allowed: false, reason: 'NO_SUCH_TRANSITION' };
  if (!rules.some((r) => r.roles.includes(role as TransitionActorRole))) return { allowed: false, reason: 'ROLE_NOT_ALLOWED' };
  return { allowed: true };
}

export function nextStatuses(from: ShipmentStatus, role?: string): ShipmentStatus[] {
  return TRANSITION_RULES.filter((r) => r.from.includes(from) && (!role || r.roles.includes(role as TransitionActorRole))).map((r) => r.to);
}

export const STATUS_LABELS: Record<ShipmentStatus, string> = {
  CREATED: '주문 생성',
  INBOUND_PENDING: '입고 예정(미확정)',
  INBOUND_CONFIRMED: '입고 예정 확정',
  ARRIVED_AT_HUB: '거점 도착',
  INSPECTION_PENDING: '검수 대기',
  INSPECTED_OK: '검수 정상',
  INSPECTED_DAMAGED: '검수 이상',
  STORED: '보관 중',
  BOOKING_AVAILABLE: '예약 가능',
  BOOKED: '예약 완료',
  ALLOCATED: '배차 완료',
  LOADING: '상차 중',
  OUT_FOR_DELIVERY: '배송 출발',
  ARRIVED: '현장 도착',
  INSTALLING: '설치 중',
  DELIVERED: '배송 완료',
  DELIVERY_FAILED: '배송 실패',
  RETURN_REQUESTED: '반품 요청',
  RETURNING: '반품 중',
  RETURNED: '반품 완료',
  CANCELLED: '취소',
  CLAIM_OPEN: '클레임 접수',
  CLAIM_RESOLVED: '클레임 처리 완료',
};

/** 배송 단계(취소 정책 단계 판단용) */
export function cancellationStage(status: ShipmentStatus, hasActiveBooking: boolean): 'BEFORE_BOOKING' | 'AFTER_BOOKING' | 'AFTER_ALLOCATION' | 'AFTER_DEPARTURE' {
  if (['LOADING', 'OUT_FOR_DELIVERY', 'ARRIVED', 'INSTALLING', 'DELIVERED'].includes(status)) return 'AFTER_DEPARTURE';
  if (status === 'ALLOCATED') return 'AFTER_ALLOCATION';
  if (hasActiveBooking) return 'AFTER_BOOKING';
  return 'BEFORE_BOOKING';
}

/**
 * 운영자가 화면에서 손으로 바꿀 수 있는 상태. 예약·배차·배송·클레임 상태는 전용 기능으로만 바꾼다.
 * 손으로 바꾸면 증빙 사진 확인, 환불, 기사 보상, 용량 반환을 건너뛰기 때문이다.
 */
const MANUAL: Partial<Record<ShipmentStatus, ShipmentStatus[]>> = {
  CREATED: ['INBOUND_PENDING', 'CANCELLED'],
  INBOUND_PENDING: ['INBOUND_CONFIRMED', 'CANCELLED'],
  INBOUND_CONFIRMED: ['INBOUND_PENDING', 'CANCELLED'],
  INSPECTED_OK: ['STORED'],
  INSPECTED_DAMAGED: ['STORED', 'RETURN_REQUESTED'],
  STORED: ['BOOKING_AVAILABLE', 'RETURN_REQUESTED'],
  DELIVERY_FAILED: ['BOOKING_AVAILABLE', 'RETURN_REQUESTED'],
  RETURN_REQUESTED: ['RETURNING'],
  RETURNING: ['RETURNED'],
};
export const canSetManually = (from: ShipmentStatus, to: ShipmentStatus): boolean => MANUAL[from]?.includes(to) ?? false;
