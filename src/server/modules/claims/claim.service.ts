import { and, desc, eq, gte, inArray, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { getDb, type Tx } from '../../db/client';
import { bookings, claimPhotos, claims, files, merchants, routeStops, shipmentExceptions, shipments } from '../../db/schema';
import { AppError, forbidden, notFound } from '../../lib/errors';
import { now } from '../../lib/clock';
import { shortCode } from '../../lib/ids';
import { audit, SYSTEM_ACTOR, type Actor } from '../audit/audit.service';
import { analytics } from '../analytics/analytics.service';
import { notify } from '../notifications/notification.service';
import { assertShipmentAccess, transitionShipment } from '../shipments/transition.service';
import { claimDueAt, refundBookingInTx } from '../guarantee/guarantee';
import { addDriverPay, cancelPayoutForBooking } from '../payouts/payout.service';
import { getSetting } from '../settings/settings.service';
import { assertShipmentPhotos, createMockPhoto } from '../storage/storage.service';

export const CreateClaimSchema = z.object({
  shipmentId: z.string().uuid(),
  claimType: z.enum(['DAMAGE', 'MISSING_ITEM', 'WRONG_ITEM', 'INSTALLATION_DAMAGE', 'PROPERTY_DAMAGE', 'NOT_INSTALLED', 'BAD_INSTALLATION', 'QUALITY_DEFECT', 'NOT_RECEIVED', 'OTHER']),
  description: z.string().trim().min(2).max(1000),
  damageStage: z.enum(['INBOUND', 'WAREHOUSE', 'LOADING', 'DELIVERY', 'INSTALLATION', 'UNKNOWN']).default('UNKNOWN'),
  photoFileIds: z.array(z.string().uuid()).max(10).default([]),
  mockPhoto: z.boolean().default(false),
});

export const CLAIM_TYPE_LABELS: Record<string, string> = {
  DAMAGE: '파손',
  MISSING_ITEM: '누락',
  WRONG_ITEM: '오배송',
  INSTALLATION_DAMAGE: '설치 중 파손',
  PROPERTY_DAMAGE: '주택/시설 파손',
  NOT_INSTALLED: '미설치',
  BAD_INSTALLATION: '설치 불량',
  QUALITY_DEFECT: '품질·하자',
  NOT_RECEIVED: '완료로 떴는데 못 받음',
  OTHER: '기타',
};

export const REMEDY_LABELS: Record<string, string> = { NONE: '조치 없음', DELIVERY_FEE_REFUND: '배송비 환불', COMPENSATION: '손해 보상', REPAIR: '수리', EXCHANGE: '교환', RETURN: '반품' };

/** 클레임 접수. 배송 완료 건이면 shipment 를 CLAIM_OPEN 으로 전이한다 */
export async function createClaim(actor: Actor, input: z.infer<typeof CreateClaimSchema>) {
  return getDb().transaction(async (tx) => {
    const [s] = await tx.select().from(shipments).where(eq(shipments.id, input.shipmentId));
    if (!s) throw notFound('배송 건');
    // 판매사: 자기 배송 건 / 기사: 배정된 배송 건 / 고객: 본인 배송 건 / 관리자: 전체
    await assertShipmentAccess(tx, s, actor);
    // "완료로 떴는데 못 받음"은 완료 기록이 있을 때만. 접수되면 해당 배송의 기사 정산이 확인될 때까지 보류된다 (payout.service)
    if (input.claimType === 'NOT_RECEIVED' && !['DELIVERED', 'CLAIM_OPEN', 'CLAIM_RESOLVED'].includes(s.status)) throw new AppError('CONFLICT', '아직 배송 완료로 처리되지 않았습니다. 늦어지고 있다면 문의를 남겨 주세요.');
    const photos = [...input.photoFileIds];
    await assertShipmentPhotos(tx, photos, s.id);
    if (input.mockPhoto) photos.push((await createMockPhoto(tx, { purpose: 'CLAIM', shipmentId: s.id, uploadedBy: actor.userId })).id);
    const [c] = await tx
      .insert(claims)
      .values({ code: shortCode('CL'), shipmentId: s.id, claimType: input.claimType, damageStage: input.damageStage, description: input.description, dueAt: await claimDueAt(tx), createdByUserId: actor.userId, createdByRole: actor.role })
      .returning();
    for (const f of photos) await tx.insert(claimPhotos).values({ claimId: c!.id, fileId: f });
    if (s.status === 'DELIVERED') await transitionShipment(tx, s.id, 'CLAIM_OPEN', SYSTEM_ACTOR, { reason: `클레임 접수 ${c!.code}` });
    if (input.claimType === 'NOT_RECEIVED') await tx.insert(shipmentExceptions).values({ shipmentId: s.id, type: 'OTHER', severity: 'HIGH', note: `완료 처리됐으나 고객 미수령 신고 ${c!.code}`, createdBy: actor.userId });
    await notify(tx, 'CLAIM_UPDATED', { shipmentId: s.id, vars: { status: '접수' } });
    await notify(tx, 'CLAIM_UPDATED', { shipmentId: s.id, recipient: 'MERCHANT', vars: { status: '접수' } });
    await analytics.track('claim_created', { shipmentId: s.id, userId: actor.userId, properties: { type: input.claimType, stage: input.damageStage } }, tx);
    await audit(tx, actor, 'claim.create', 'claim', c!.id, { type: input.claimType });
    return c!;
  });
}

export const UpdateClaimSchema = z.object({
  status: z.enum(['OPEN', 'INVESTIGATING', 'MERCHANT_REVIEW', 'CARRIER_REVIEW', 'RESOLVED', 'REJECTED']),
  resolutionNote: z.string().trim().max(1000).optional().nullable(),
  damageStage: z.enum(['INBOUND', 'WAREHOUSE', 'LOADING', 'DELIVERY', 'INSTALLATION', 'UNKNOWN']).optional(),
  responsibility: z.enum(['MERCHANT', 'CARRIER', 'CUSTOMER', 'UNKNOWN']).optional(),
  remedy: z.enum(['NONE', 'DELIVERY_FEE_REFUND', 'COMPENSATION', 'REPAIR', 'EXCHANGE', 'RETURN']).optional(),
  /** 합의한 손해 보상액 (기록). 실제 송금은 계좌이체 연동 전까지 수기 */
  compensationKrw: z.number().int().min(0).max(100_000_000).optional(),
});

export const CLAIM_STATUS_LABELS: Record<string, string> = { OPEN: '접수', INVESTIGATING: '확인 중', MERCHANT_REVIEW: '판매처 확인 중', CARRIER_REVIEW: '배송사 확인 중', RESOLVED: '처리 완료', REJECTED: '반려' };

/** 종결 시 돈이 움직이는 조치: 배송비 환불, 미배송이면 기사 정산 취소, 기사 책임이 아닌 파손이면 헛걸음 보상 */
async function applyRemedy(tx: Tx, actor: Actor, c: typeof claims.$inferSelect) {
  const [b] = await tx.select().from(bookings).where(eq(bookings.shipmentId, c.shipmentId)).orderBy(desc(bookings.createdAt)).limit(1);
  if (!b) return;
  if (c.remedy === 'DELIVERY_FEE_REFUND') await refundBookingInTx(tx, actor, b.id, b.totalKrw, `클레임 ${c.code}`, `claim-${c.id}`);
  if (c.claimType === 'NOT_RECEIVED' && c.responsibility === 'CARRIER') await cancelPayoutForBooking(tx, b.id);
  const [st] = await tx.select().from(routeStops).where(and(eq(routeStops.bookingId, b.id), eq(routeStops.status, 'FAILED'), eq(routeStops.failReason, 'ITEM_DAMAGED')));
  if (st?.actualArrivalAt && c.claimType === 'DAMAGE' && ['MERCHANT', 'CUSTOMER'].includes(c.responsibility ?? '')) {
    const g = await getSetting('service_guarantee', tx);
    await addDriverPay(tx, { kind: 'WASTED_TRIP', refId: b.id, bookingId: b.id, routeId: st.routeId, amountKrw: Math.round((b.driverPayKrw ?? 0) * g.wastedTripPayRate) });
  }
}

export const MerchantResponseSchema = z.object({ response: z.string().trim().min(2).max(1000) });

/** 판매사 답변: 품질·오배송은 판매처만 해결할 수 있으므로 클레임 안에서 직접 답하게 하고 고객에게 그대로 보여준다 */
export async function respondToClaim(actor: Actor, claimId: string, response: string) {
  return getDb().transaction(async (tx) => {
    const [x] = await tx.select({ c: claims, s: shipments }).from(claims).innerJoin(shipments, eq(shipments.id, claims.shipmentId)).where(eq(claims.id, claimId)).for('update', { of: claims });
    if (!x) throw notFound('클레임');
    if (actor.role !== 'ROLE_MERCHANT') throw forbidden();
    await assertShipmentAccess(tx, x.s, actor);
    if (['RESOLVED', 'REJECTED'].includes(x.c.status)) throw new AppError('CONFLICT', '이미 종결된 클레임입니다.');
    const [u] = await tx.update(claims).set({ merchantResponse: response, merchantRespondedAt: now(), status: 'INVESTIGATING', updatedAt: now() }).where(eq(claims.id, claimId)).returning();
    await notify(tx, 'CLAIM_UPDATED', { shipmentId: x.s.id, vars: { status: '판매처 답변 등록' } });
    await audit(tx, actor, 'claim.merchant_response', 'claim', claimId);
    return u!;
  });
}

/** 최근 90일 판매사별 배송 완료 대비 품질·오배송 클레임 (반복되는 판매사를 가려내기 위함) */
export async function claimRateByMerchant() {
  const since = new Date(now().getTime() - 90 * 86_400_000);
  const rows = await getDb()
    .select({
      name: merchants.name,
      delivered: sql<number>`count(distinct ${shipments.id}) filter (where ${shipments.deliveredAt} is not null)::int`,
      claims: sql<number>`count(distinct ${claims.id}) filter (where ${claims.claimType} in ('QUALITY_DEFECT','WRONG_ITEM','MISSING_ITEM') or ${claims.damageStage} = 'INBOUND')::int`,
    })
    .from(merchants)
    .leftJoin(shipments, and(eq(shipments.merchantId, merchants.id), gte(shipments.createdAt, since)))
    .leftJoin(claims, eq(claims.shipmentId, shipments.id))
    .groupBy(merchants.id, merchants.name);
  return rows.sort((a, b) => b.claims - a.claims);
}

export async function updateClaim(actor: Actor, claimId: string, input: z.infer<typeof UpdateClaimSchema>) {
  if (!['ROLE_ADMIN', 'ROLE_SUPPORT'].includes(actor.role)) throw forbidden();
  return getDb().transaction(async (tx) => {
    const [c] = await tx.select().from(claims).where(eq(claims.id, claimId)).for('update');
    if (!c) throw notFound('클레임');
    const closing = ['RESOLVED', 'REJECTED'].includes(input.status);
    // 이유 없는 종결 금지: 고객 화면에 결과와 사유가 그대로 보인다
    if (closing && !(input.resolutionNote ?? c.resolutionNote)) throw new AppError('VALIDATION_ERROR', '고객에게 보일 처리 결과를 입력해 주세요.');
    const responsibility = input.responsibility ?? c.responsibility;
    if (input.status === 'RESOLVED' && (!responsibility || !(input.remedy ?? c.remedy))) throw new AppError('VALIDATION_ERROR', '책임 주체와 조치를 선택해 주세요.');
    const [u] = await tx
      .update(claims)
      .set({ status: input.status, resolutionNote: input.resolutionNote ?? c.resolutionNote, damageStage: input.damageStage ?? c.damageStage, responsibility, remedy: input.remedy ?? c.remedy, compensationKrw: input.compensationKrw ?? c.compensationKrw, updatedAt: now() })
      .where(eq(claims.id, c.id))
      .returning();
    if (input.status === 'RESOLVED' && c.status !== 'RESOLVED') await applyRemedy(tx, actor, u!);
    if (closing) {
      const others = await tx
        .select({ id: claims.id })
        .from(claims)
        .where(and(eq(claims.shipmentId, c.shipmentId), ne(claims.id, c.id), inArray(claims.status, ['OPEN', 'INVESTIGATING', 'MERCHANT_REVIEW', 'CARRIER_REVIEW'])));
      const [s] = await tx.select({ status: shipments.status }).from(shipments).where(eq(shipments.id, c.shipmentId));
      if (!others.length && s?.status === 'CLAIM_OPEN') await transitionShipment(tx, c.shipmentId, 'CLAIM_RESOLVED', actor, { reason: `클레임 ${c.code} ${input.status}` });
    }
    await notify(tx, 'CLAIM_UPDATED', { shipmentId: c.shipmentId, vars: { status: `${CLAIM_STATUS_LABELS[input.status]}${closing ? ` — ${u!.resolutionNote}` : ''}` } });
    await audit(tx, actor, 'claim.update', 'claim', c.id, { from: c.status, to: input.status });
    return u!;
  });
}

export async function listClaims(status?: string) {
  const db = getDb();
  return db
    .select({ claim: claims, shipmentCode: shipments.code, merchantName: merchants.name })
    .from(claims)
    .innerJoin(shipments, eq(shipments.id, claims.shipmentId))
    .innerJoin(merchants, eq(merchants.id, shipments.merchantId))
    .where(status ? eq(claims.status, status as (typeof claims.$inferSelect)['status']) : undefined)
    .orderBy(desc(claims.createdAt));
}

/** 파손 발생 지점 추적: 입고검수/창고/상차/배송/클레임 사진 연결 */
export async function claimEvidence(claimId: string) {
  const db = getDb();
  const [c] = await db.select().from(claims).where(eq(claims.id, claimId));
  if (!c) throw notFound('클레임');
  const shipmentFiles = await db.select().from(files).where(eq(files.shipmentId, c.shipmentId)).orderBy(files.createdAt);
  const attached = await db.select({ fileId: claimPhotos.fileId }).from(claimPhotos).where(eq(claimPhotos.claimId, c.id));
  const stages = ['INBOUND_INSPECTION', 'WAREHOUSE', 'LOADING', 'DELIVERY', 'INSTALLATION', 'CLAIM'] as const;
  return {
    claim: c,
    chain: stages.map((p) => ({ purpose: p, files: shipmentFiles.filter((f) => f.purpose === p).map((f) => ({ id: f.id, isMock: f.isMock, createdAt: f.createdAt, attached: attached.some((a) => a.fileId === f.id) })) })),
  };
}
