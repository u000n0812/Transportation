import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { acceptReplacement } from '@/server/modules/trips/replacement.service';

const Body = z.object({ driverId: z.string().uuid() });

/** 운영자 대체 기사 배정 (고객 날짜·시간 유지) */
export const POST = apiRoute<z.infer<typeof Body>, undefined, { id: string }>({ permission: 'dispatch.manage', body: Body }, async ({ actor, params, body }) => acceptReplacement(actor, params.id, body.driverId));
