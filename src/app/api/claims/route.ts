import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { AccessSchema, resolveCustomerAccess } from '@/server/modules/booking/booking.service';
import { createClaim, CreateClaimSchema } from '@/server/modules/claims/claim.service';
import { getDb } from '@/server/db/client';
import { AppError } from '@/server/lib/errors';

/** 클레임 접수: 로그인 사용자(판매사/기사/관리자/고객) 또는 예약 링크 고객 */
const Body = CreateClaimSchema.and(z.object({ access: AccessSchema.optional() }));
export const POST = apiRoute({ auth: 'optional', body: Body }, async ({ body, user, actor, ip }) => {
  let a = actor;
  if (body.access) {
    const r = await resolveCustomerAccess(getDb(), body.access, user, ip);
    if (r.shipment.id !== body.shipmentId) throw new AppError('FORBIDDEN', '해당 배송 건에 대한 권한이 없습니다.');
    a = r.actor;
  } else if (!user) throw new AppError('UNAUTHENTICATED', '로그인 또는 예약 링크가 필요합니다.');
  return createClaim(a, body);
});
