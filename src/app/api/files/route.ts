import { eq } from 'drizzle-orm';
import { apiRoute } from '@/server/http/api';
import { getDb } from '@/server/db/client';
import { shipments } from '@/server/db/schema';
import { saveUpload, type FilePurpose } from '@/server/modules/storage/storage.service';
import { assertShipmentAccess } from '@/server/modules/shipments/transition.service';
import { AppError, notFound } from '@/server/lib/errors';

const PURPOSES = ['INBOUND_INSPECTION', 'WAREHOUSE', 'LOADING', 'DELIVERY', 'INSTALLATION', 'CLAIM', 'SITE', 'SIGNATURE'];

/** 사진 업로드 (multipart/form-data: file, purpose, shipmentId) — 로그인 사용자 전용 */
export const POST = apiRoute({ rateLimit: { key: 'upload', limit: 30, windowMs: 60_000 } }, async ({ req, actor }) => {
  const form = await req.formData();
  const file = form.get('file');
  const purpose = String(form.get('purpose') ?? '');
  const shipmentId = String(form.get('shipmentId') ?? '');
  if (!(file instanceof File)) throw new AppError('VALIDATION_ERROR', '파일이 필요합니다.');
  if (!PURPOSES.includes(purpose)) throw new AppError('VALIDATION_ERROR', '잘못된 용도입니다.');
  const db = getDb();
  return db.transaction(async (tx) => {
    const [s] = await tx.select().from(shipments).where(eq(shipments.id, shipmentId));
    if (!s) throw notFound('배송 건');
    await assertShipmentAccess(tx, s, actor);
    const f = await saveUpload(tx, { data: Buffer.from(await file.arrayBuffer()), mime: file.type, purpose: purpose as FilePurpose, shipmentId: s.id, uploadedBy: actor.userId });
    return { id: f.id };
  });
});
