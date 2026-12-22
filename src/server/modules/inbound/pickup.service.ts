import { and, asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '../../db/client';
import { inboundPickups, merchants, shipments } from '../../db/schema';
import { AppError, forbidden, notFound } from '../../lib/errors';
import { encryptPII } from '../../lib/crypto';
import { addDays, hhmmToMinutes, now, seoulDate } from '../../lib/clock';
import { audit, type Actor } from '../audit/audit.service';
import { getMapProvider } from '../maps/map-provider';
import { getSetting } from '../settings/settings.service';

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export const PickupRequestSchema = z
  .object({
    pickupDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    windowStart: z.string().regex(HHMM),
    windowEnd: z.string().regex(HHMM),
    roadAddress: z.string().trim().min(5).max(200),
    detailAddress: z.string().trim().max(100).optional().nullable(),
  })
  .refine((v) => hhmmToMinutes(v.windowEnd) - hhmmToMinutes(v.windowStart) >= 60, { message: '집하 가능 시간은 1시간 이상이어야 합니다.', path: ['windowEnd'] });

/**
 * 귀로 집하 요청 (판매사 출고지 → 거점).
 * 배송 차량이 그 지역 배송을 마친 뒤 돌아오는 길에 싣고 오도록 배차 엔진이 결합한다.
 * 실제 입고 처리(거점 도착/검수)는 기존 입고 흐름을 그대로 탄다.
 */
export async function requestPickup(actor: Actor, shipmentId: string, input: z.infer<typeof PickupRequestSchema>) {
  return getDb().transaction(async (tx) => {
    const [s] = await tx.select().from(shipments).where(eq(shipments.id, shipmentId)).for('update');
    if (!s) throw notFound('배송 건');
    if (actor.role === 'ROLE_MERCHANT' && s.merchantId !== actor.merchantId) throw forbidden('다른 판매업체의 배송 건입니다.');
    if (!['CREATED', 'INBOUND_PENDING', 'INBOUND_CONFIRMED'].includes(s.status)) throw new AppError('CONFLICT', '거점 입고 전인 배송 건만 집하를 요청할 수 있습니다.');
    const today = seoulDate();
    if (input.pickupDate <= today) throw new AppError('VALIDATION_ERROR', '집하일은 내일 이후로 지정해 주세요.');
    const booking = await getSetting('booking', tx);
    if (input.pickupDate > addDays(today, booking.horizonDays)) throw new AppError('VALIDATION_ERROR', `집하일은 ${booking.horizonDays}일 이내로 지정해 주세요.`);
    const geo = await getMapProvider().geocode({ roadAddress: input.roadAddress });
    const area = await getSetting('service_area', tx);
    const zone = geo?.district ? (area.districts[geo.district] ?? null) : null;
    if (!geo || !geo.district || !zone) throw new AppError('VALIDATION_ERROR', '집하지가 서비스 권역(부산 시범 구) 밖입니다.');
    const [open] = await tx
      .select({ id: inboundPickups.id })
      .from(inboundPickups)
      .where(and(eq(inboundPickups.shipmentId, s.id), eq(inboundPickups.status, 'REQUESTED')));
    if (open) await tx.update(inboundPickups).set({ status: 'CANCELLED', updatedAt: now() }).where(eq(inboundPickups.id, open.id));
    const [p] = await tx
      .insert(inboundPickups)
      .values({
        shipmentId: s.id,
        merchantId: s.merchantId,
        pickupDate: input.pickupDate,
        windowStart: input.windowStart,
        windowEnd: input.windowEnd,
        roadAddress: input.roadAddress,
        detailEnc: encryptPII(input.detailAddress),
        district: geo.district,
        zone,
        lat: geo.lat,
        lng: geo.lng,
        requestedBy: actor.userId,
      })
      .returning();
    await audit(tx, actor, 'pickup.request', 'shipment', s.id, { pickupId: p!.id, pickupDate: input.pickupDate, district: geo.district, replaced: Boolean(open) });
    return { id: p!.id, pickupDate: p!.pickupDate, window: `${p!.windowStart}-${p!.windowEnd}`, district: p!.district };
  });
}

/** 배차 보드용: 날짜별 집하 요청 (PII 제외) */
export async function listPickups(date: string) {
  return getDb()
    .select({ id: inboundPickups.id, shipmentId: inboundPickups.shipmentId, code: shipments.code, merchant: merchants.name, status: inboundPickups.status, district: inboundPickups.district, windowStart: inboundPickups.windowStart, windowEnd: inboundPickups.windowEnd, units: shipments.totalCapacityUnits })
    .from(inboundPickups)
    .innerJoin(shipments, eq(shipments.id, inboundPickups.shipmentId))
    .innerJoin(merchants, eq(merchants.id, inboundPickups.merchantId))
    .where(eq(inboundPickups.pickupDate, date))
    .orderBy(asc(inboundPickups.windowStart));
}
