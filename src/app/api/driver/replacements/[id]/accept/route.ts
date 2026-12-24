import { apiRoute } from '@/server/http/api';
import { acceptReplacement } from '@/server/modules/trips/replacement.service';

/** 다른 기사의 대체 요청 수락 (같은 날짜·같은 고객 시간대 그대로) */
export const POST = apiRoute<undefined, undefined, { id: string }>({ permission: 'driver.route.execute' }, async ({ actor, params }) => acceptReplacement(actor, params.id));
