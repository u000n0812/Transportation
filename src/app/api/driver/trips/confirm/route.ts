import { apiRoute } from '@/server/http/api';
import { confirmTrip, TripInputSchema } from '@/server/modules/trips/trip.service';

/** 운행 확정: 차량·기사·재고를 예약에 묶고 고객 결제(24시간) 를 연다 */
export const POST = apiRoute({ permission: 'driver.route.execute', body: TripInputSchema, rateLimit: { key: 'trip-confirm', limit: 30, windowMs: 60_000 } }, async ({ actor, body }) => confirmTrip(actor, body));
