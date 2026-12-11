import { apiRoute } from '@/server/http/api';
import { claimEvidence, updateClaim, UpdateClaimSchema } from '@/server/modules/claims/claim.service';
import type { z } from 'zod';

export const GET = apiRoute<undefined, undefined, { id: string }>({ permission: 'claim.manage' }, async ({ params }) => claimEvidence(params.id));
export const PATCH = apiRoute<z.infer<typeof UpdateClaimSchema>, undefined, { id: string }>({ permission: 'claim.manage', body: UpdateClaimSchema }, async ({ actor, body, params }) =>
  updateClaim(actor, params.id, body),
);
