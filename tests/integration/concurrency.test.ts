import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { closeDb, getDb } from '@/server/db/client';
import { bookingHolds, deliverySlots, hubs } from '@/server/db/schema';
import { tryAcquireSoftHold } from '@/server/modules/capacity/capacity.service';
import { createHold } from '@/server/modules/booking/booking.service';
import { addDays, seoulDate } from '@/server/lib/clock';
import { AppError } from '@/server/lib/errors';
import { firstFittingSlot, loginAs, makeBookableShipment, slotRow } from './helpers';

afterAll(async () => {
  await closeDb();
});

describe('동시성: capacity 초과 예약 방지', () => {
  it('capacity=1 슬롯에 10개 동시 hold → 정확히 1건 성공 (조건부 UPDATE)', async () => {
    const db = getDb();
    const [hub] = await db.select().from(hubs).limit(1);
    const [slot] = await db
      .insert(deliverySlots)
      .values({ date: addDays(seoulDate(), 45), windowStart: '09:00', windowEnd: '12:00', zone: 'CONCURRENCY_TEST', hubId: hub!.id, capacityUnits: 1 })
      .returning();
    const results = await Promise.all(Array.from({ length: 10 }, () => db.transaction((tx) => tryAcquireSoftHold(tx, slot!.id, 1))));
    expect(results.filter((r) => r !== null)).toHaveLength(1);
    const after = await slotRow(slot!.id);
    expect(after.softHoldUnits).toBe(1);
    expect(after.reservedUnits + after.softHoldUnits).toBeLessThanOrEqual(after.capacityUnits);
  });

  describe('예약 API 경로 (서로 다른 10개 shipment 가 마지막 1자리를 경쟁)', () => {
    let tokens: string[] = [];
    let shipmentIds: string[] = [];
    let slotId = '';
    let units = 0;
    beforeAll(async () => {
      const merchant = await loginAs('merchant@example.test');
      const admin = await loginAs('admin@example.test');
      const created = [];
      for (let i = 0; i < 10; i++) created.push(await makeBookableShipment(merchant, admin));
      tokens = created.map((c) => c.bookingToken);
      shipmentIds = created.map((c) => c.shipmentId);
      const s = await firstFittingSlot(tokens[0]!);
      slotId = s.id;
      units = 2; // TABLE-4P = 2 units
      const row = await slotRow(slotId);
      // 남은 용량을 정확히 1건 분량으로 맞춘다
      await getDb().update(deliverySlots).set({ capacityUnits: row.reservedUnits + row.softHoldUnits + units }).where(eq(deliverySlots.id, slotId));
    });

    it('10개 동시 요청 중 1건만 성공, 나머지는 CAPACITY_EXCEEDED', async () => {
      const settled = await Promise.allSettled(tokens.map((t) => createHold({ token: t }, null, slotId)));
      const ok = settled.filter((r) => r.status === 'fulfilled');
      const fail = settled.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
      expect(ok).toHaveLength(1);
      expect(fail).toHaveLength(9);
      for (const f of fail) expect((f.reason as AppError).code).toBe('CAPACITY_EXCEEDED');
      const row = await slotRow(slotId);
      expect(row.reservedUnits + row.softHoldUnits).toBe(row.capacityUnits);
      const ours = await getDb().select().from(bookingHolds).where(and(eq(bookingHolds.slotId, slotId), inArray(bookingHolds.shipmentId, shipmentIds)));
      expect(ours.filter((h) => h.status === 'ACTIVE')).toHaveLength(1);
    });
  });
});
