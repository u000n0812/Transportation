import { apiRoute } from '@/server/http/api';
import { getBookingContext } from '@/server/modules/booking/booking.service';

/** 예약 링크로 배송 건 조회 (로그인 불필요, 토큰이 권한) */
export const GET = apiRoute<undefined, undefined, { token: string }>({ auth: 'optional', rateLimit: { key: 'booking-link', limit: 120, windowMs: 60_000 } }, async ({ params, user }) =>
  getBookingContext({ token: params.token }, user, { trackOpen: true }),
);
