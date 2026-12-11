/** 슬롯 표시 상태 계산 (순수 함수) */
export type SlotDisplayStatus = 'OPEN' | 'LOW' | 'FULL' | 'CLOSED';

export function computeSlotStatus(s: { capacityUnits: number; reservedUnits: number; softHoldUnits: number; closed: boolean }, lowThresholdRatio: number): SlotDisplayStatus {
  if (s.closed) return 'CLOSED';
  const remaining = s.capacityUnits - s.reservedUnits - s.softHoldUnits;
  if (remaining <= 0) return 'FULL';
  if (s.capacityUnits > 0 && remaining / s.capacityUnits <= lowThresholdRatio) return 'LOW';
  return 'OPEN';
}

export function remainingUnits(s: { capacityUnits: number; reservedUnits: number; softHoldUnits: number }): number {
  return Math.max(0, s.capacityUnits - s.reservedUnits - s.softHoldUnits);
}

export function utilization(s: { capacityUnits: number; reservedUnits: number }): number {
  return s.capacityUnits > 0 ? s.reservedUnits / s.capacityUnits : 0;
}

export const SLOT_STATUS_LABELS: Record<SlotDisplayStatus, string> = { OPEN: '가능', LOW: '잔여 적음', FULL: '마감', CLOSED: '마감' };
