import { and, asc, between, eq } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { deliverySlots, deliveryTeams, driverShifts, drivers, vehicles } from '../../db/schema';
import { addDays, hhmmToMinutes, maxDate, seoulDate } from '../../lib/clock';
import { computeSlotStatus } from '../capacity/slot-status';
import { noDriverCutoffDate } from '../guarantee/guarantee';
import { getSetting } from '../settings/settings.service';

export type PublicWindow = { windowStart: string; windowEnd: string; status: 'OPEN' | 'LOW' | 'FULL' };
export type PublicDay = { date: string; windows: PublicWindow[] };

/**
 * 로그인 없이 공개하는 권역별 배송 가능 일정.
 * - 고객/주소/예약 건수/잔여 용량 수치는 노출하지 않고 상태(가능/잔여 적음/마감)만 제공한다.
 * - 시간대를 근무로 커버하는 팀(차량·기사 활성)이 없으면 마감으로 표시한다 (지킬 수 없는 일정 비노출).
 * - 개별 상품의 실제 예약 가능일은 거점 입고 일정·상품 크기에 따라 달라질 수 있다.
 */
export async function getPublicAvailability(district: string | null) {
  const db = getDb();
  const area = await getSetting('service_area', db);
  const booking = await getSetting('booking', db);
  const districts = Object.keys(area.districts);
  const today = seoulDate();
  // 전날 기사 확정 마감이 지난 날짜는 공개하지 않는다
  const from = maxDate(addDays(today, booking.minLeadDays), addDays(noDriverCutoffDate(await getSetting('service_guarantee', db)), 1));
  const to = addDays(today, booking.horizonDays);
  const base = { districts, from, to, bufferDays: booking.buffers.inspected };
  if (!district || !area.districts[district]) return { ...base, district: null, zoneName: null, days: [] as PublicDay[] };
  const zone = area.districts[district]!;

  const rows = await db
    .select()
    .from(deliverySlots)
    .where(and(eq(deliverySlots.zone, zone), between(deliverySlots.date, from, to)))
    .orderBy(asc(deliverySlots.date), asc(deliverySlots.windowStart));
  const teams = await db
    .select({ date: deliveryTeams.date, start: driverShifts.startTime, end: driverShifts.endTime, maxMin: drivers.maxWorkMinutes })
    .from(deliveryTeams)
    .innerJoin(vehicles, and(eq(vehicles.id, deliveryTeams.vehicleId), eq(vehicles.active, true)))
    .innerJoin(drivers, and(eq(drivers.id, deliveryTeams.driverId), eq(drivers.active, true)))
    .innerJoin(driverShifts, and(eq(driverShifts.driverId, deliveryTeams.driverId), eq(driverShifts.date, deliveryTeams.date)))
    .where(and(eq(deliveryTeams.active, true), between(deliveryTeams.date, from, to)));
  const covers = (date: string, ws: string, we: string) =>
    teams.some((t) => t.date === date && hhmmToMinutes(t.start) <= hhmmToMinutes(ws) && Math.min(hhmmToMinutes(t.end), hhmmToMinutes(t.start) + t.maxMin) >= hhmmToMinutes(we));

  const byDate = new Map<string, PublicWindow[]>();
  for (const r of rows) {
    const s = computeSlotStatus({ ...r, closed: r.status === 'CLOSED' }, booking.lowThresholdRatio);
    const status: PublicWindow['status'] = !covers(r.date, r.windowStart, r.windowEnd) || s === 'FULL' || s === 'CLOSED' ? 'FULL' : s;
    byDate.set(r.date, [...(byDate.get(r.date) ?? []), { windowStart: r.windowStart, windowEnd: r.windowEnd, status }]);
  }
  return { ...base, district, zoneName: area.zones[zone] ?? zone, days: [...byDate.entries()].map(([date, windows]) => ({ date, windows })) };
}
