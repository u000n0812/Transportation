import { eq } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { hubs, type SiteConditions } from '../../db/schema';
import { BUSAN_DISTRICT_CENTROIDS, getMapProvider } from '../maps/map-provider';
import { getSetting } from '../settings/settings.service';
import { calculateQuote } from './pricing-engine';
import { loadPricingRules } from './pricing.service';

type Item = { label: string; capacityUnits: number; weightKg: number; workers: number; install: boolean };
/** 구매 전 미리 보기용 대표 품목 (크기·무게·인원은 가정값) */
export const ESTIMATE_ITEMS: Record<string, Item> = {
  sofa: { label: '3인 소파', capacityUnits: 3, weightKg: 62, workers: 2, install: true },
  bed: { label: '퀸 침대 프레임', capacityUnits: 3, weightKg: 70, workers: 2, install: true },
  mattress: { label: '퀸 매트리스', capacityUnits: 2, weightKg: 45, workers: 1, install: false },
  table: { label: '4인 식탁', capacityUnits: 2, weightKg: 38, workers: 1, install: true },
  wardrobe: { label: '대형 장롱', capacityUnits: 5, weightKg: 140, workers: 2, install: true },
};

/**
 * 가구를 사기 전에 보는 배송비 범위. 결제 견적과 같은 계산식·가격표를 쓴다 (다른 숫자를 보여주지 않기 위해).
 * 아래 = 평일 낮, 위 = 주말 저녁. 날짜를 고르면 그 날짜 기준.
 */
export async function publicEstimate(input: { district: string; itemKey: string; floor: number; hasElevator: boolean; date: string | null }) {
  const item = ESTIMATE_ITEMS[input.itemKey];
  const to = BUSAN_DISTRICT_CENTROIDS[input.district];
  if (!item || !to) return null;
  const db = getDb();
  const [hub] = await db.select().from(hubs).where(eq(hubs.active, true)).limit(1);
  if (!hub) return null;
  const routing = await getSetting('routing', db);
  const { km } = await getMapProvider().travelMatrix([{ lat: hub.lat, lng: hub.lng }, to], { avgSpeedKmh: routing.avgUrbanSpeedKmh, detourFactor: routing.detourFactor });
  const site: SiteConditions = {
    hasElevator: input.hasElevator,
    elevatorUsable: input.hasElevator,
    floor: input.floor,
    stairsWork: !input.hasElevator && input.floor > 1,
    parkingAvailable: true,
    vehicleRestriction: false,
    ladderTruckLikely: false,
    moveExistingFurniture: false,
    disposeExistingFurniture: false,
    installationRequested: item.install,
    wallMount: false,
    accessRestrictedHours: null,
    notes: null,
  };
  const rules = await loadPricingRules(db);
  const quote = (date: string, start: string, end: string) =>
    calculateQuote(
      {
        items: [{ name: item.label, quantity: 1, capacityUnits: item.capacityUnits, weightKg: item.weightKg, requiresInstallation: item.install, fragile: false }],
        distanceKm: km[0]![1]!,
        remoteArea: false,
        site,
        workerCount: item.workers,
        timeWindow: { start, end },
        date,
        storageDays: 0,
        merchantContract: null,
      },
      rules,
    );
  // 2024-01-01(월), 2024-01-06(토): 요일 요금만 보기 위한 기준일
  const low = quote(input.date ?? '2024-01-01', '09:00', '12:00');
  const high = quote(input.date ?? '2024-01-06', '18:00', '21:00');
  const ret = await getSetting('return_policy', db);
  return {
    fromKrw: low.totalKrw,
    toKrw: high.totalKrw,
    lines: low.lineItems.map((l) => ({ label: l.label, amountKrw: l.amountKrw })),
    returnFeeKrw: ret.changeOfMindFeeKrw,
    note: input.date ? '낮~저녁 시간대 범위입니다.' : '평일 낮~주말 저녁 범위입니다.',
  };
}
