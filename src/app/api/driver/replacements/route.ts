import { apiRoute } from '@/server/http/api';
import { ReplacementRequestSchema, requestReplacement } from '@/server/modules/trips/replacement.service';

/** 기사 대체 요청 (넘겨받는 기사가 생기기 전까지 원래 기사가 책임) */
export const POST = apiRoute({ permission: 'driver.route.execute', body: ReplacementRequestSchema }, async ({ actor, body }) => requestReplacement(actor, body));
