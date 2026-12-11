import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { closeDb, getDb } from '@/server/db/client';
import { deliveryTeams, driverLocations, routes } from '@/server/db/schema';
import { resetEnvCache } from '@/server/config/env';
import { purgeOldLocations, recordLocation, setLocationConsent } from '@/server/modules/driver/driver.service';
import { AppError } from '@/server/lib/errors';
import { loginAs, type Session } from './helpers';

let driver: Session;
const BUSAN = { lat: 35.16, lng: 129.16 };

beforeAll(async () => {
  driver = await loginAs('driver@example.test');
});
afterEach(() => {
  process.env.LOCATION_TRACKING_MODE = 'mock';
  resetEnvCache();
});
afterAll(async () => {
  await setLocationConsent(driver.actor, false);
  await closeDb();
});

async function anyOwnRoute() {
  const teams = await getDb().select({ id: deliveryTeams.id }).from(deliveryTeams).where(eq(deliveryTeams.driverId, driver.actor.driverId!));
  const [r] = await getDb().select().from(routes).where(inArray(routes.teamId, teams.map((t) => t.id))).limit(1);
  return r!;
}

describe('기사 위치정보 (ADR-005)', () => {
  it('동의가 없으면 수집을 거부한다', async () => {
    await setLocationConsent(driver.actor, false);
    await expect(recordLocation(driver.actor, BUSAN)).rejects.toBeInstanceOf(AppError);
  });

  it('mock 모드에서는 동의해도 좌표를 저장하지 않는다', async () => {
    await setLocationConsent(driver.actor, true);
    const before = await getDb().select().from(driverLocations);
    const r = await recordLocation(driver.actor, BUSAN);
    expect(r).toEqual({ stored: false, mode: 'mock' });
    expect((await getDb().select().from(driverLocations)).length).toBe(before.length);
  });

  it('live 모드에서도 진행 중인 본인 route 가 아니면 저장하지 않는다', async () => {
    process.env.LOCATION_TRACKING_MODE = 'live';
    resetEnvCache();
    await setLocationConsent(driver.actor, true);
    await expect(recordLocation(driver.actor, BUSAN)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const route = await anyOwnRoute();
    expect(route).toBeDefined();
    const original = route.status;
    try {
      await getDb().update(routes).set({ status: 'PLANNED' }).where(eq(routes.id, route.id));
      await expect(recordLocation(driver.actor, { ...BUSAN, routeId: route.id })).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await getDb().update(routes).set({ status: 'IN_PROGRESS' }).where(eq(routes.id, route.id));
      const r = await recordLocation(driver.actor, { ...BUSAN, routeId: route.id });
      expect(r.stored).toBe(true);
    } finally {
      await getDb().delete(driverLocations).where(eq(driverLocations.routeId, route.id));
      await getDb().update(routes).set({ status: original }).where(eq(routes.id, route.id));
    }
  });

  it('보존기간(LOCATION_RETENTION_DAYS)이 지난 위치 기록만 삭제한다', async () => {
    const days = Number(process.env.LOCATION_RETENTION_DAYS ?? 7);
    const driverId = driver.actor.driverId!;
    const old = new Date(Date.now() - (days + 1) * 86_400_000);
    const recent = new Date(Date.now() - 60_000);
    const [o] = await getDb().insert(driverLocations).values({ driverId, routeId: null, ...BUSAN, recordedAt: old }).returning();
    const [r] = await getDb().insert(driverLocations).values({ driverId, routeId: null, ...BUSAN, recordedAt: recent }).returning();
    expect(await purgeOldLocations()).toBeGreaterThanOrEqual(1);
    const left = (await getDb().select({ id: driverLocations.id }).from(driverLocations).where(inArray(driverLocations.id, [o!.id, r!.id]))).map((x) => x.id);
    expect(left).toEqual([r!.id]);
    await getDb().delete(driverLocations).where(eq(driverLocations.id, r!.id));
  });
});
