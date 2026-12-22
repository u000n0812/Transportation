import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { getPublicAvailability } from '@/server/modules/booking/public-availability';

const Query = z.object({ district: z.string().trim().max(20).optional() });

/** 공개 배송 가능 일정 (로그인 불필요, PII 없음) */
export const GET = apiRoute<undefined, z.infer<typeof Query>>({ auth: 'none', query: Query, rateLimit: { key: 'public-availability', limit: 60, windowMs: 60_000 } }, async ({ query }) =>
  getPublicAvailability(query.district ?? null),
);
