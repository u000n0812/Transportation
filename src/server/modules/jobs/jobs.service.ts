import { and, eq, inArray } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { bookings } from '../../db/schema';
import { addDays, seoulDate } from '../../lib/clock';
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

export async function runAllJobs() {
  const expired = await expireHoldsJob();
  const dayBefore = await dayBeforeNotificationsJob();
  const purged = await purgeOldLocations();
  const unpaidCancelled = await expireUnpaidBookingsJob();
  const payouts = await runPayoutsJob();
  const replacementsEscalated = await escalateReplacementsJob();
  logger.info('jobs done', { expired, dayBefore, purged, unpaidCancelled, replacementsEscalated, ...payouts });
  return { expired, dayBefore, purged, unpaidCancelled, payouts, replacementsEscalated };
}
