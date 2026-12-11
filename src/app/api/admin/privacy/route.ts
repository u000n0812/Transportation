import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { listPrivacyRequests, processDeletionRequest, requestDeletion } from '@/server/modules/privacy/privacy.service';

const Body = z.discriminatedUnion('action', [z.object({ action: z.literal('request'), customerId: z.string().uuid() }), z.object({ action: z.literal('process'), requestId: z.string().uuid() })]);
export const GET = apiRoute({ permission: 'privacy.manage' }, async () => listPrivacyRequests());
export const POST = apiRoute({ permission: 'privacy.manage', body: Body }, async ({ actor, body }) => (body.action === 'request' ? requestDeletion(actor, body.customerId) : processDeletionRequest(actor, body.requestId)));
