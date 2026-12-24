import { eq } from 'drizzle-orm';
import { apiRoute } from '@/server/http/api';
import { getDb } from '@/server/db/client';
import { shipments } from '@/server/db/schema';
import { resolveCustomerAccess } from '@/server/modules/booking/booking.service';
import { saveUpload, type FilePurpose } from '@/server/modules/storage/storage.service';
import { assertShipmentAccess } from '@/server/modules/shipments/transition.service';
import { AppError, notFound } from '@/server/lib/errors';

const PURPOSES = ['INBOUND_INSPECTION', 'WAREHOUSE', 'LOADING', 'DELIVERY', 'INSTALLATION', 'CLAIM', 'SITE', 'SIGNATURE'];

/** 사진 업로드 (multipart/form-data: file, purpose, shipmentId, token?). 로그인 사용자, 또는 예약 링크 고객의 클레임 사진 */
export const POST = apiRoute({ auth: 'optional', rateLimit: { key: 'upload', limit: 30, windowMs: 60_000 } }, async ({ req, actor, user, ip }) => {
  const form = await req.formData();
  const file = form.get('file');
  const purpose = String(form.get('purpose') ?? '');
  const shipmentId = String(form.get('shipmentId') ?? '');
  const token = form.get('token');
  if (!(file instanceof File)) throw new AppError('VALIDATION_ERROR', '파일이 필요합니다.');
  if (!PURPOSES.includes(purpose)) throw new AppError('VALIDATION_ERROR', '잘못된 용도입니다.');
  const db = getDb();
  const viaLink = typeof token === 'string' && token.length >= 10;
  if (!viaLink && !user) throw new AppError('UNAUTHENTICATED', '로그인 또는 예약 링크가 필요합니다.');
  const a = viaLink ? (await resolveCustomerAccess(db, { token }, user, ip)).actor : actor;
  // 고객이 검수·배송 완료 증빙을 만들 수는 없다
  if (['CUSTOMER_LINK', 'ROLE_CUSTOMER'].includes(a.role) && purpose !== 'CLAIM') throw new AppError('FORBIDDEN', '클레임 사진만 올릴 수 있습니다.');
  return db.transaction(async (tx) => {
    const [s] = await tx.select().from(shipments).where(eq(shipments.id, shipmentId));
    if (!s) throw notFound('배송 건');
    await assertShipmentAccess(tx, s, a);
    const f = await saveUpload(tx, { data: Buffer.from(await file.arrayBuffer()), mime: file.type, purpose: purpose as FilePurpose, shipmentId: s.id, uploadedBy: a.userId });
    return { id: f.id };
  });
});
