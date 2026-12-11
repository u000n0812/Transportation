import { asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { getDb, type DbOrTx } from '../../db/client';
import { addresses, hubs, inbounds, merchantProducts, merchants, pricingRules, products, shipmentItems, shipments, type SiteConditions } from '../../db/schema';
import { AppError } from '../../lib/errors';
import { daysBetween, now, seoulDate } from '../../lib/clock';
import { getMapProvider } from '../maps/map-provider';
import { getSetting } from '../settings/settings.service';
import { audit, type Actor } from '../audit/audit.service';
import { calculateQuote, type PricingRuleLite, type QuoteInput, type QuoteResult } from './pricing-engine';

export async function loadPricingRules(db: DbOrTx = getDb()): Promise<PricingRuleLite[]> {
  const rows = await db.select().from(pricingRules).orderBy(asc(pricingRules.code));
  return rows.map((r) => ({ code: r.code, label: r.label, amountKrw: r.amountKrw, threshold: r.threshold, unitLabel: r.unitLabel, fieldVariable: r.fieldVariable, isSample: r.isSample, active: r.active }));
}

export async function listPricingRules() {
  return getDb().select().from(pricingRules).orderBy(asc(pricingRules.code));
}

export const PricingRulePatchSchema = z.object({
  amountKrw: z.number().int().min(0).max(10_000_000).optional(),
  threshold: z.number().int().min(0).max(100_000).optional(),
  active: z.boolean().optional(),
  fieldVariable: z.boolean().optional(),
  label: z.string().trim().min(1).max(60).optional(),
  isSample: z.boolean().optional(),
});

export async function updatePricingRule(actor: Actor, id: string, patch: z.infer<typeof PricingRulePatchSchema>) {
  return getDb().transaction(async (tx) => {
    const [r] = await tx.select().from(pricingRules).where(eq(pricingRules.id, id)).for('update');
    if (!r) throw new AppError('NOT_FOUND', '가격 규칙을 찾을 수 없습니다.');
    const [u] = await tx
      .update(pricingRules)
      .set({ ...patch, updatedAt: now(), updatedBy: actor.userId })
      .where(eq(pricingRules.id, id))
      .returning();
    await audit(tx, actor, 'pricing.update_rule', 'pricing_rule', id, { code: r.code, before: { amountKrw: r.amountKrw, threshold: r.threshold, active: r.active }, after: patch });
    return u!;
  });
}

/**
 * shipment + 주소 + 현장조건 + 슬롯으로부터 견적 입력을 서버에서 구성한다.
 * 클라이언트가 보낸 금액/수량은 사용하지 않는다.
 */
export async function buildQuoteInput(
  db: DbOrTx,
  shipmentId: string,
  slot: { date: string; windowStart: string; windowEnd: string } | null,
): Promise<{ input: QuoteInput; distanceKm: number }> {
  const [row] = await db
    .select({ s: shipments, a: addresses, h: hubs, m: merchants, inb: inbounds })
    .from(shipments)
    .innerJoin(hubs, eq(hubs.id, shipments.hubId))
    .innerJoin(merchants, eq(merchants.id, shipments.merchantId))
    .leftJoin(addresses, eq(addresses.id, shipments.addressId))
    .leftJoin(inbounds, eq(inbounds.shipmentId, shipments.id))
    .where(eq(shipments.id, shipmentId));
  if (!row) throw new AppError('NOT_FOUND', '배송 건을 찾을 수 없습니다.');
  if (!row.a || row.a.lat === null || row.a.lng === null) throw new AppError('VALIDATION_ERROR', '배송 주소를 먼저 입력해 주세요.');
  if (!row.a.serviceable) throw new AppError('NOT_BOOKABLE', '서비스 가능 지역이 아닙니다.');
  const site: SiteConditions | null = row.s.siteConditions;
  if (!site) throw new AppError('VALIDATION_ERROR', '현장 조건을 먼저 입력해 주세요.');

  const items = await db
    .select({ qty: shipmentItems.quantity, p: products, name: merchantProducts.productName })
    .from(shipmentItems)
    .innerJoin(merchantProducts, eq(merchantProducts.id, shipmentItems.merchantProductId))
    .innerJoin(products, eq(products.id, merchantProducts.productId))
    .where(eq(shipmentItems.shipmentId, shipmentId));

  const routing = await getSetting('routing', db);
  const area = await getSetting('service_area', db);
  const matrix = await getMapProvider().travelMatrix(
    [
      { lat: row.h.lat, lng: row.h.lng },
      { lat: row.a.lat, lng: row.a.lng },
    ],
    { avgSpeedKmh: routing.avgUrbanSpeedKmh, detourFactor: routing.detourFactor },
  );
  const distanceKm = matrix.km[0]![1]!;

  // 보관일수: (실입고일 또는 입고예정일) → 배송일
  const arrival = row.s.actualArrivalAt ? seoulDate(row.s.actualArrivalAt) : (row.inb?.eta ?? null);
  const storageDays = slot && arrival ? Math.max(0, daysBetween(arrival, slot.date)) : 0;

  const noLift = !site.hasElevator || !site.elevatorUsable || site.stairsWork;
  const workerCount = Math.max(row.s.requiredWorkers, noLift && site.floor >= 4 ? 2 : 1);

  const input: QuoteInput = {
    items: items.map((i) => ({ name: i.name, quantity: i.qty, capacityUnits: i.p.capacityUnits, weightKg: i.p.weightKg, requiresInstallation: i.p.requiresInstallation, fragile: i.p.fragile })),
    distanceKm,
    remoteArea: row.a.district ? area.remoteDistricts.includes(row.a.district) : false,
    site: {
      floor: site.floor,
      hasElevator: site.hasElevator,
      elevatorUsable: site.elevatorUsable,
      stairsWork: site.stairsWork,
      ladderTruckLikely: site.ladderTruckLikely,
      moveExistingFurniture: site.moveExistingFurniture,
      disposeExistingFurniture: site.disposeExistingFurniture,
      installationRequested: site.installationRequested,
      wallMount: site.wallMount,
    },
    workerCount,
    timeWindow: slot ? { start: slot.windowStart, end: slot.windowEnd } : null,
    date: slot?.date ?? null,
    storageDays,
    merchantContract: { subsidyKrwPerOrder: row.m.contract.subsidyKrwPerOrder },
  };
  return { input, distanceKm };
}

export async function quoteForShipment(db: DbOrTx, shipmentId: string, slot: { date: string; windowStart: string; windowEnd: string } | null): Promise<{ input: QuoteInput; result: QuoteResult }> {
  const { input } = await buildQuoteInput(db, shipmentId, slot);
  const rules = await loadPricingRules(db);
  return { input, result: calculateQuote(input, rules) };
}

/** 시간대 선택에 따른 추가요금 미리보기 (슬롯 목록 표시용) */
export function slotSurchargeKrw(rules: PricingRuleLite[], slot: { date: string; windowStart: string }): number {
  const get = (c: string) => rules.find((r) => r.code === c && r.active)?.amountKrw ?? 0;
  const [h] = slot.windowStart.split(':').map(Number);
  const weekend = [0, 6].includes(new Date(slot.date + 'T00:00:00Z').getUTCDay());
  return get('TIME_WINDOW') + ((h ?? 0) >= 18 ? get('EVENING') : 0) + (weekend ? get('WEEKEND') : 0);
}
