import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { getTripBoard } from '@/server/modules/trips/trip.service';
import { addDays, seoulDate } from '@/server/lib/clock';

/** 기사 운행 일정 보드 (출발 전 날짜·권역별 요청 확인) */
export const GET = apiRoute(
  { permission: 'driver.route.execute', query: z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), driverId: z.string().uuid().optional() }) },
  async ({ actor, query }) => getTripBoard(actor, query.date ?? addDays(seoulDate(), 1), query.driverId),
);
