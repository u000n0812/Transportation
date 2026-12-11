import { describe, expect, it } from 'vitest';
import { checkTransition, nextStatuses, TRANSITION_RULES } from '@/server/modules/shipments/state-machine';

describe('shipment state machine', () => {
  it('정상 흐름 전이 허용', () => {
    expect(checkTransition('INBOUND_CONFIRMED', 'ARRIVED_AT_HUB', 'ROLE_ADMIN').allowed).toBe(true);
    expect(checkTransition('BOOKED', 'ALLOCATED', 'ROLE_ADMIN').allowed).toBe(true);
    expect(checkTransition('ARRIVED', 'DELIVERED', 'ROLE_DRIVER').allowed).toBe(true);
  });
  it('존재하지 않는 전이 거부', () => {
    expect(checkTransition('INBOUND_PENDING', 'DELIVERED', 'ROLE_ADMIN')).toEqual({ allowed: false, reason: 'NO_SUCH_TRANSITION' });
    expect(checkTransition('DELIVERED', 'BOOKED', 'ROLE_ADMIN').allowed).toBe(false);
  });
  it('역할 제한: 판매사/고객은 배송 상태를 바꿀 수 없다', () => {
    expect(checkTransition('ARRIVED', 'DELIVERED', 'ROLE_MERCHANT')).toEqual({ allowed: false, reason: 'ROLE_NOT_ALLOWED' });
    expect(checkTransition('BOOKED', 'ALLOCATED', 'ROLE_DRIVER')).toEqual({ allowed: false, reason: 'ROLE_NOT_ALLOWED' });
    expect(checkTransition('ARRIVED', 'DELIVERED', 'CUSTOMER_LINK').allowed).toBe(false);
  });
  it('모든 규칙은 최소 1개 역할을 가진다', () => {
    for (const r of TRANSITION_RULES) expect(r.roles.length).toBeGreaterThan(0);
  });
  it('nextStatuses 는 역할로 필터링된다', () => {
    expect(nextStatuses('OUT_FOR_DELIVERY', 'ROLE_DRIVER')).toContain('ARRIVED');
    expect(nextStatuses('OUT_FOR_DELIVERY', 'ROLE_MERCHANT')).toEqual([]);
  });
});
