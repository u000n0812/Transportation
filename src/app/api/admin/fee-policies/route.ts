import { apiRoute } from '@/server/http/api';
import { FeePolicyInputSchema, getFeePolicyAt, scheduleFeePolicy, upcomingFeePolicies } from '@/server/modules/payouts/fee-policy';
import { now } from '@/server/lib/clock';

export const GET = apiRoute({ permission: 'settings.manage' }, async () => ({ current: await getFeePolicyAt(now()), upcoming: await upcomingFeePolicies() }));

/** 수수료 정책 예약: 상한·사전 고지·최저 보상 축소 금지를 서버가 강제 */
export const POST = apiRoute({ permission: 'settings.manage', body: FeePolicyInputSchema }, async ({ actor, body }) => scheduleFeePolicy(actor, body));
