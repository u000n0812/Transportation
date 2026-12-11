import { describe, expect, it } from 'vitest';
import { computeSlotStatus, remainingUnits } from '@/server/modules/capacity/slot-status';

describe('slot status', () => {
  const s = (capacityUnits: number, reservedUnits: number, softHoldUnits = 0, closed = false) => ({ capacityUnits, reservedUnits, softHoldUnits, closed });
  it('OPEN / LOW / FULL / CLOSED', () => {
    expect(computeSlotStatus(s(10, 2), 0.3)).toBe('OPEN');
    expect(computeSlotStatus(s(10, 7), 0.3)).toBe('LOW');
    expect(computeSlotStatus(s(10, 8, 2), 0.3)).toBe('FULL');
    expect(computeSlotStatus(s(10, 0, 0, true), 0.3)).toBe('CLOSED');
    expect(computeSlotStatus(s(0, 0), 0.3)).not.toBe('OPEN');
  });
  it('remaining 은 soft hold 를 차감한다', () => {
    expect(remainingUnits(s(12, 5, 3))).toBe(4);
  });
});
