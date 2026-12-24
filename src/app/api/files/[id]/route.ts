import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { getDb } from '@/server/db/client';
import { files, shipments } from '@/server/db/schema';
import { AppError, notFound } from '@/server/lib/errors';
import { resolveCustomerAccess } from '@/server/modules/booking/booking.service';
import { assertShipmentAccess } from '@/server/modules/shipments/transition.service';
import { storage } from '@/server/modules/storage/storage.service';

const Query = z.object({ token: z.string().min(10).max(200).optional() });

/** 증빙 사진 보기: 해당 배송 건 관계자만. 고객은 배송 완료·클레임 사진만 볼 수 있다 */
export const GET = apiRoute<undefined, z.infer<typeof Query>, { id: string }>({ auth: 'optional', query: Query }, async ({ params, query, user, actor, ip }) => {
  if (!query.token && !user) throw new AppError('UNAUTHENTICATED', '로그인 또는 예약 링크가 필요합니다.');
  const db = getDb();
  const a = query.token ? (await resolveCustomerAccess(db, { token: query.token }, user, ip)).actor : actor;
  const f = z.string().uuid().safeParse(params.id).success ? (await db.select().from(files).where(eq(files.id, params.id)))[0] : undefined;
  if (!f?.shipmentId || f.isMock) throw notFound('사진');
  await db.transaction(async (tx) => {
    const [s] = await tx.select().from(shipments).where(eq(shipments.id, f.shipmentId!));
    await assertShipmentAccess(tx, s!, a);
  });
  if (['CUSTOMER_LINK', 'ROLE_CUSTOMER'].includes(a.role) && !['DELIVERY', 'CLAIM'].includes(f.purpose)) throw notFound('사진');
  const data = await storage.get(f.storageKey);
  return new Response(new Uint8Array(data), { headers: { 'Content-Type': f.mime, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } });
});
