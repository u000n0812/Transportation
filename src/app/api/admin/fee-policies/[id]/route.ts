import { apiRoute } from '@/server/http/api';
import { cancelScheduledFeePolicy } from '@/server/modules/payouts/fee-policy';

export const DELETE = apiRoute<undefined, undefined, { id: string }>({ permission: 'settings.manage' }, async ({ actor, params }) => cancelScheduledFeePolicy(actor, params.id));
