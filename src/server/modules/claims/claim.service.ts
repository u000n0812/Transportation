import { and, desc, eq, inArray, ne } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '../../db/client';
import { claimPhotos, claims, files, merchants, shipments } from '../../db/schema';
import { AppError, forbidden, notFound } from '../../lib/errors';
import { now } from '../../lib/clock';
import { shortCode } from '../../lib/ids';
import { audit, SYSTEM_ACTOR, type Actor } from '../audit/audit.service';
import { analytics } from '../analytics/analytics.service';
import { notify } from '../notifications/notification.service';
import { assertShipmentAccess, transitionShipment } from '../shipments/transition.service';
import { createMockPhoto } from '../storage/storage.service';

export const CreateClaimSchema = z.object({
  shipmentId: z.string().uuid(),
  claimType: z.enum(['DAMAGE', 'MISSING_ITEM', 'WRONG_ITEM', 'INSTALLATION_DAMAGE', 'PROPERTY_DAMAGE', 'NOT_INSTALLED', 'BAD_INSTALLATION', 'OTHER']),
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
  OTHER: '기타',
};

/** 클레임 접수. 배송 완료 건이면 shipment 를 CLAIM_OPEN 으로 전이한다 */
export async function createClaim(actor: Actor, input: z.infer<typeof CreateClaimSchema>) {
  return getDb().transaction(async (tx) => {
    const [s] = await tx.select().from(shipments).where(eq(shipments.id, input.shipmentId));
    if (!s) throw notFound('배송 건');
    // 판매사: 자기 배송 건 / 기사: 배정된 배송 건 / 고객: 본인 배송 건 / 관리자: 전체
    await assertShipmentAccess(tx, s, actor);
    const photos = [...input.photoFileIds];
    if (photos.length) {
      const owned = await tx.select({ id: files.id }).from(files).where(and(inArray(files.id, photos), eq(files.shipmentId, s.id)));
      if (owned.length !== photos.length) throw new AppError('VALIDATION_ERROR', '첨부 사진이 이 배송 건의 파일이 아닙니다.');
    }
    if (input.mockPhoto) photos.push((await createMockPhoto(tx, { purpose: 'CLAIM', shipmentId: s.id, uploadedBy: actor.userId })).id);
    const [c] = await tx
      .insert(claims)
      .values({ code: shortCode('CL'), shipmentId: s.id, claimType: input.claimType, damageStage: input.damageStage, description: input.description, createdByUserId: actor.userId, createdByRole: actor.role })
      .returning();
    for (const f of photos) await tx.insert(claimPhotos).values({ claimId: c!.id, fileId: f });
    if (s.status === 'DELIVERED') await transitionShipment(tx, s.id, 'CLAIM_OPEN', SYSTEM_ACTOR, { reason: `클레임 접수 ${c!.code}` });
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
});

export async function updateClaim(actor: Actor, claimId: string, input: z.infer<typeof UpdateClaimSchema>) {
  if (!['ROLE_ADMIN', 'ROLE_SUPPORT'].includes(actor.role)) throw forbidden();
  return getDb().transaction(async (tx) => {
    const [c] = await tx.select().from(claims).where(eq(claims.id, claimId)).for('update');
    if (!c) throw notFound('클레임');
    const [u] = await tx
      .update(claims)
      .set({ status: input.status, resolutionNote: input.resolutionNote ?? c.resolutionNote, damageStage: input.damageStage ?? c.damageStage, updatedAt: now() })
      .where(eq(claims.id, c.id))
      .returning();
    if (['RESOLVED', 'REJECTED'].includes(input.status)) {
      const others = await tx
        .select({ id: claims.id })
        .from(claims)
        .where(and(eq(claims.shipmentId, c.shipmentId), ne(claims.id, c.id), inArray(claims.status, ['OPEN', 'INVESTIGATING', 'MERCHANT_REVIEW', 'CARRIER_REVIEW'])));
      const [s] = await tx.select({ status: shipments.status }).from(shipments).where(eq(shipments.id, c.shipmentId));
      if (!others.length && s?.status === 'CLAIM_OPEN') await transitionShipment(tx, c.shipmentId, 'CLAIM_RESOLVED', actor, { reason: `클레임 ${c.code} ${input.status}` });
    }
    await notify(tx, 'CLAIM_UPDATED', { shipmentId: c.shipmentId, vars: { status: input.status } });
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
