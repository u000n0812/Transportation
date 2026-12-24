import type { PolicySnapshot, ShipmentStatus } from '../../db/schema';
import { now } from '../../lib/clock';

export const RETURN_REASONS = ['CHANGE_OF_MIND', 'DEFECT', 'WRONG_ITEM', 'DAMAGED'] as const;
export type ReturnReason = (typeof RETURN_REASONS)[number];
export const RETURN_REASON_LABELS: Record<ReturnReason, string> = { CHANGE_OF_MIND: '단순 변심', DEFECT: '품질·하자', WRONG_ITEM: '주문과 다른 상품', DAMAGED: '파손' };

export type ReturnOption = { reason: ReturnReason; label: string; customerFeeKrw: number; costBearer: 'CUSTOMER' | 'SELLER_OR_CARRIER'; until: Date | null };

/**
 * 고객이 고를 수 있는 반품 사유와 그때 고객이 내는 금액 (순수 함수).
 * - 하자·오배송·파손: 고객 부담 0원, 배송비도 환불 대상
 * - 단순 변심: 신청 때 안내한 정액. 배송 전이면 0원
 * 기간·금액의 법적 적절성은 전문가 검토 대상 (docs/legal-review.md)
 */
export function returnOptions(status: ShipmentStatus, deliveredAt: Date | null, terms: PolicySnapshot, at: Date = now()): ReturnOption[] {
  const delivered = ['DELIVERED', 'CLAIM_OPEN', 'CLAIM_RESOLVED'].includes(status);
  const before = ['BOOKING_AVAILABLE', 'DELIVERY_FAILED'].includes(status);
  if (!delivered && !before) return [];
  const out: ReturnOption[] = [];
  for (const reason of RETURN_REASONS) {
    const mind = reason === 'CHANGE_OF_MIND';
    if (!mind && !delivered && status !== 'DELIVERY_FAILED') continue;
    const days = mind ? terms.returns.changeOfMindDays : terms.returns.defectDays;
    const until = delivered && deliveredAt ? new Date(deliveredAt.getTime() + days * 86_400_000) : null;
    if (until && at > until) continue;
    out.push({ reason, label: RETURN_REASON_LABELS[reason], customerFeeKrw: mind && delivered ? terms.returns.changeOfMindFeeKrw : 0, costBearer: mind ? 'CUSTOMER' : 'SELLER_OR_CARRIER', until });
  }
  return out;
}
