import { and, asc, between, eq, inArray, lt, sql } from 'drizzle-orm';
import { getDb, type DbOrTx, type Tx } from '../../db/client';
import { bookingHolds, deliverySlots, hubs } from '../../db/schema';
import { AppError } from '../../lib/errors';
import { addDays, now, seoulDate } from '../../lib/clock';
import { getSetting } from '../settings/settings.service';
import { audit, type Actor } from '../audit/audit.service';
import { computeSlotStatus } from './slot-status';

/**
 * 시간대 capacity 관리 (ADR-002).
 * 모든 capacity 변경은 "조건부 UPDATE" 한 문장으로 원자적으로 처리한다.
 *   UPDATE delivery_slots SET soft_hold_units = soft_hold_units + :u
 *   WHERE id = :slot AND reserved_units + soft_hold_units + :u <= capacity_units
 * 영향 행이 0 이면 capacity 부족. 추가로 CHECK 제약이 최종 방어선 역할을 한다.
 */

export type SlotRow = typeof deliverySlots.$inferSelect;

const STATUS_SQL = (ratio: number) => sql`CASE
  WHEN ${deliverySlots.status} = 'CLOSED' THEN 'CLOSED'::slot_status
  WHEN ${deliverySlots.capacityUnits} - ${deliverySlots.reservedUnits} - ${deliverySlots.softHoldUnits} <= 0 THEN 'FULL'::slot_status
  WHEN (${deliverySlots.capacityUnits} - ${deliverySlots.reservedUnits} - ${deliverySlots.softHoldUnits})::float / GREATEST(${deliverySlots.capacityUnits}, 1) <= ${ratio} THEN 'LOW'::slot_status
  ELSE 'OPEN'::slot_status END`;

/** UPDATE 후 같은 트랜잭션에서 상태 컬럼 재계산 */
export async function refreshSlotStatus(tx: DbOrTx, slotId: string): Promise<void> {
  const ratio = (await getSetting('booking', tx)).lowThresholdRatio;
  await tx.update(deliverySlots).set({ status: STATUS_SQL(ratio), updatedAt: now() }).where(eq(deliverySlots.id, slotId));
}

/** 만료된 hold 를 EXPIRED 로 바꾸고 soft hold capacity 를 복구 (같은 트랜잭션) */
export async function releaseExpiredHolds(tx: Tx, slotId?: string): Promise<number> {
  const expired = await tx
    .update(bookingHolds)
    .set({ status: 'EXPIRED', releasedAt: now() })
    .where(and(eq(bookingHolds.status, 'ACTIVE'), lt(bookingHolds.expiresAt, now()), slotId ? eq(bookingHolds.slotId, slotId) : undefined))
    .returning({ slotId: bookingHolds.slotId, units: bookingHolds.units });
  const bySlot = new Map<string, number>();
  for (const h of expired) bySlot.set(h.slotId, (bySlot.get(h.slotId) ?? 0) + h.units);
  for (const [sid, units] of bySlot) {
    await tx
      .update(deliverySlots)
      .set({ softHoldUnits: sql`${deliverySlots.softHoldUnits} - ${units}`, version: sql`${deliverySlots.version} + 1` })
      .where(eq(deliverySlots.id, sid));
    await refreshSlotStatus(tx, sid);
  }
  return expired.length;
}

/** soft hold 획득 시도 (원자적 조건부 UPDATE). 성공 시 갱신된 slot, 실패 시 null */
export async function tryAcquireSoftHold(tx: Tx, slotId: string, units: number): Promise<SlotRow | null> {
  const rows = await tx
    .update(deliverySlots)
    .set({ softHoldUnits: sql`${deliverySlots.softHoldUnits} + ${units}`, version: sql`${deliverySlots.version} + 1`, updatedAt: now() })
    .where(
      and(
        eq(deliverySlots.id, slotId),
        sql`${deliverySlots.status} <> 'CLOSED'`,
        sql`${deliverySlots.reservedUnits} + ${deliverySlots.softHoldUnits} + ${units} <= ${deliverySlots.capacityUnits}`,
      ),
    )
    .returning();
  if (!rows[0]) return null;
  await refreshSlotStatus(tx, slotId);
  return rows[0];
}

/** hold → 확정 전환: soft hold 감소 + reserved 증가 (합계 불변이므로 항상 성공) */
export async function convertSoftHoldToReserved(tx: Tx, slotId: string, units: number): Promise<void> {
  const rows = await tx
    .update(deliverySlots)
    .set({
      softHoldUnits: sql`${deliverySlots.softHoldUnits} - ${units}`,
      reservedUnits: sql`${deliverySlots.reservedUnits} + ${units}`,
      version: sql`${deliverySlots.version} + 1`,
      updatedAt: now(),
    })
    .where(and(eq(deliverySlots.id, slotId), sql`${deliverySlots.softHoldUnits} >= ${units}`))
    .returning({ id: deliverySlots.id });
  if (!rows[0]) throw new AppError('CONFLICT', 'hold 상태가 일치하지 않습니다.');
  await refreshSlotStatus(tx, slotId);
}

/** hold 없이 직접 확정 (만료된 hold 의 결제 성공 등). 실패 시 false */
export async function tryReserveDirect(tx: Tx, slotId: string, units: number): Promise<boolean> {
  const rows = await tx
    .update(deliverySlots)
    .set({ reservedUnits: sql`${deliverySlots.reservedUnits} + ${units}`, version: sql`${deliverySlots.version} + 1`, updatedAt: now() })
    .where(
      and(
        eq(deliverySlots.id, slotId),
        sql`${deliverySlots.status} <> 'CLOSED'`,
        sql`${deliverySlots.reservedUnits} + ${deliverySlots.softHoldUnits} + ${units} <= ${deliverySlots.capacityUnits}`,
      ),
    )
    .returning({ id: deliverySlots.id });
  if (!rows[0]) return false;
  await refreshSlotStatus(tx, slotId);
  return true;
}

export async function releaseReserved(tx: Tx, slotId: string, units: number): Promise<void> {
  await tx
    .update(deliverySlots)
    .set({ reservedUnits: sql`GREATEST(${deliverySlots.reservedUnits} - ${units}, 0)`, version: sql`${deliverySlots.version} + 1`, updatedAt: now() })
    .where(eq(deliverySlots.id, slotId));
  await refreshSlotStatus(tx, slotId);
}

export async function releaseSoftHold(tx: Tx, holdId: string, status: 'RELEASED' | 'EXPIRED' = 'RELEASED'): Promise<void> {
  const [h] = await tx
    .update(bookingHolds)
    .set({ status, releasedAt: now() })
    .where(and(eq(bookingHolds.id, holdId), eq(bookingHolds.status, 'ACTIVE')))
    .returning();
  if (!h) return;
  await tx
    .update(deliverySlots)
    .set({ softHoldUnits: sql`GREATEST(${deliverySlots.softHoldUnits} - ${h.units}, 0)`, version: sql`${deliverySlots.version} + 1` })
    .where(eq(deliverySlots.id, h.slotId));
  await refreshSlotStatus(tx, h.slotId);
}

// ------------------------------------------------------------------ admin
/** 앞으로 N일 슬롯 생성 (권역 × 시간대). 이미 있으면 건너뜀 */
export async function generateSlots(actor: Actor, days: number, capacityUnits?: number, db: DbOrTx = getDb()): Promise<number> {
  const windows = await getSetting('time_windows', db);
  const area = await getSetting('service_area', db);
  const booking = await getSetting('booking', db);
  const [hub] = await db.select().from(hubs).where(eq(hubs.active, true)).limit(1);
  if (!hub) throw new AppError('INTERNAL_ERROR', '활성 거점이 없습니다.');
  const today = seoulDate();
  const values: Array<typeof deliverySlots.$inferInsert> = [];
  for (let i = 0; i < days; i++) {
    const date = addDays(today, i);
    for (const zone of Object.keys(area.zones))
      for (const w of windows)
        values.push({ date, windowStart: w.start, windowEnd: w.end, zone, hubId: hub.id, capacityUnits: capacityUnits ?? booking.defaultSlotCapacityUnits });
  }
  if (!values.length) return 0;
  const inserted = await db.insert(deliverySlots).values(values).onConflictDoNothing().returning({ id: deliverySlots.id });
  await audit(db, actor, 'capacity.generate_slots', 'delivery_slot', null, { days, created: inserted.length });
  return inserted.length;
}

export async function updateSlotCapacity(actor: Actor, slotId: string, patch: { capacityUnits?: number; closed?: boolean }): Promise<SlotRow> {
  return getDb().transaction(async (tx) => {
    const [s] = await tx.select().from(deliverySlots).where(eq(deliverySlots.id, slotId)).for('update');
    if (!s) throw new AppError('NOT_FOUND', '슬롯을 찾을 수 없습니다.');
    const cap = patch.capacityUnits ?? s.capacityUnits;
    if (cap < s.reservedUnits + s.softHoldUnits)
      throw new AppError('CONFLICT', `이미 예약/홀드된 ${s.reservedUnits + s.softHoldUnits} units 보다 작게 설정할 수 없습니다. 예약을 먼저 조정하세요.`);
    const status = patch.closed === undefined ? (s.status === 'CLOSED' ? 'CLOSED' : 'OPEN') : patch.closed ? 'CLOSED' : 'OPEN';
    await tx.update(deliverySlots).set({ capacityUnits: cap, status, version: s.version + 1, updatedAt: now() }).where(eq(deliverySlots.id, s.id));
    await refreshSlotStatus(tx, s.id);
    await audit(tx, actor, 'capacity.update_slot', 'delivery_slot', s.id, { from: { cap: s.capacityUnits, status: s.status }, to: { cap, closed: patch.closed } });
    const [u] = await tx.select().from(deliverySlots).where(eq(deliverySlots.id, s.id));
    return u!;
  });
}

export async function listSlotsRange(from: string, to: string, zone?: string) {
  const db = getDb();
  const ratio = (await getSetting('booking', db)).lowThresholdRatio;
  const rows = await db
    .select()
    .from(deliverySlots)
    .where(and(between(deliverySlots.date, from, to), zone ? eq(deliverySlots.zone, zone) : undefined))
    .orderBy(asc(deliverySlots.date), asc(deliverySlots.zone), asc(deliverySlots.windowStart));
  return rows.map((r) => ({ ...r, displayStatus: computeSlotStatus({ ...r, closed: r.status === 'CLOSED' }, ratio) }));
}

/** 날짜별 capacity 요약 (Calendar) */
export async function capacityCalendar(from: string, to: string) {
  const res = await getDb().execute<{ date: string; capacity: number; reserved: number; held: number }>(sql`
    SELECT to_char(date, 'YYYY-MM-DD') AS date, sum(capacity_units)::int AS capacity, sum(reserved_units)::int AS reserved, sum(soft_hold_units)::int AS held
    FROM delivery_slots WHERE date BETWEEN ${from}::date AND ${to}::date AND status <> 'CLOSED'
    GROUP BY date ORDER BY date`);
  return res.rows.map((r) => ({ ...r, remaining: r.capacity - r.reserved - r.held, utilization: r.capacity ? r.reserved / r.capacity : 0 }));
}

export async function activeHoldsForSlots(slotIds: string[]) {
  if (!slotIds.length) return [];
  return getDb().select().from(bookingHolds).where(and(inArray(bookingHolds.slotId, slotIds), eq(bookingHolds.status, 'ACTIVE')));
}
