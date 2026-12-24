import { and, eq, inArray, isNull, lte } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { bookings, routeStops, shipmentExceptions } from '../../db/schema';
import { addDays, now, seoulDate, seoulDateTime } from '../../lib/clock';
import { releaseExpiredHolds } from '../capacity/capacity.service';
import { notify } from '../notifications/notification.service';
import { purgeOldLocations } from '../driver/driver.service';
import { logger } from '../../lib/logger';
import { expireUnpaidBookingsJob } from '../trips/trip.service';
import { runPayoutsJob } from '../payouts/payout.service';
import { escalateReplacementsJob } from '../trips/replacement.service';

/**
 * 백그라운드 작업 (MVP: 단순 함수 + `npm run jobs` 1회 실행 / cron 연동).
 * 물량 증가 시 jobs 테이블 기반 워커 또는 Redis/BullMQ 로 교체 (docs/architecture.md).
 */
export async function expireHoldsJob(): Promise<number> {
  return getDb().transaction((tx) => releaseExpiredHolds(tx));
}

/** 배송 전날 알림 (중복 방지: 같은 booking 에 DAY_BEFORE_DELIVERY 알림이 있으면 건너뜀) */
export async function dayBeforeNotificationsJob(): Promise<number> {
  const db = getDb();
  const tomorrow = addDays(seoulDate(), 1);
  const list = await db.select().from(bookings).where(and(eq(bookings.deliveryDate, tomorrow), inArray(bookings.status, ['CONFIRMED'])));
  const { notifications } = await import('../../db/schema');
  let sent = 0;
  for (const b of list) {
    const already = await db.select({ id: notifications.id }).from(notifications).where(and(eq(notifications.bookingId, b.id), eq(notifications.event, 'DAY_BEFORE_DELIVERY')));
    if (already.length) continue;
    await notify(db, 'DAY_BEFORE_DELIVERY', { shipmentId: b.shipmentId, bookingId: b.id, vars: { window: `${b.windowStart}-${b.windowEnd}` } });
    sent++;
  }
  return sent;
}

/** 약속 시간대가 끝났는데 도착 기록이 없는 배송 → 고객에게 먼저 알리고 운영 예외로 올린다 (배송지마다 1회) */
export async function flagLateStopsJob(): Promise<number> {
  const db = getDb();
  const rows = await db
    .select({ stopId: routeStops.id, b: bookings })
    .from(routeStops)
    .innerJoin(bookings, eq(bookings.id, routeStops.bookingId))
    .where(and(eq(routeStops.status, 'PENDING'), eq(bookings.status, 'CONFIRMED'), isNull(routeStops.lateFlaggedAt), lte(bookings.deliveryDate, seoulDate())));
  let n = 0;
  for (const { stopId, b } of rows) {
    if (now() < seoulDateTime(b.deliveryDate, b.windowEnd)) continue;
    await db.transaction(async (tx) => {
      const [hit] = await tx.update(routeStops).set({ lateFlaggedAt: now() }).where(and(eq(routeStops.id, stopId), isNull(routeStops.lateFlaggedAt))).returning({ id: routeStops.id });
      if (!hit) return;
      await tx.insert(shipmentExceptions).values({ shipmentId: b.shipmentId, type: 'DELIVERY_DELAY', severity: 'HIGH', note: `약속 시간대(${b.windowStart}-${b.windowEnd}) 종료, 도착 기록 없음`, createdBy: null });
      await notify(tx, 'ETA_UPDATED', { shipmentId: b.shipmentId, bookingId: b.id, vars: { message: '약속한 시간대가 지났습니다. 늦어지고 있어 운영팀이 확인 중이며, 지연 보상 기준에 해당하면 자동으로 환불됩니다. 문의는 예약 링크에서 남겨 주세요.' } });
      n++;
    });
  }
  return n;
}

export async function runAllJobs() {
  const expired = await expireHoldsJob();
  const dayBefore = await dayBeforeNotificationsJob();
  const purged = await purgeOldLocations();
  const unpaidCancelled = await expireUnpaidBookingsJob();
  const lateFlagged = await flagLateStopsJob();
  const payouts = await runPayoutsJob();
  const replacementsEscalated = await escalateReplacementsJob();
  logger.info('jobs done', { expired, dayBefore, purged, unpaidCancelled, lateFlagged, replacementsEscalated, ...payouts });
  return { expired, dayBefore, purged, unpaidCancelled, lateFlagged, payouts, replacementsEscalated };
}
