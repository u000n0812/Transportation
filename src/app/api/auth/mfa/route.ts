import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { beginMfaSetup, disableMfa, enableMfa, getMfaStatus } from '@/server/auth/admin-security';
import { CONSOLE_ROLES } from '@/server/auth/admin-security';

export const GET = apiRoute({ roles: CONSOLE_ROLES, allowMfaEnrollment: true }, async ({ actor }) => getMfaStatus(actor.userId!));

const Body = z.discriminatedUnion('action', [
  z.object({ action: z.literal('setup') }),
  z.object({ action: z.literal('enable'), code: z.string().trim().regex(/^\d{6}$/) }),
  z.object({ action: z.literal('disable'), code: z.string().trim().regex(/^\d{6}$/) }),
]);
export const POST = apiRoute(
  { roles: CONSOLE_ROLES, body: Body, allowMfaEnrollment: true, rateLimit: { key: 'mfa', limit: 10, windowMs: 60_000 } },
  async ({ actor, body }) => {
    if (body.action === 'setup') return beginMfaSetup(actor);
    if (body.action === 'enable') return enableMfa(actor, body.code);
    return disableMfa(actor, body.code);
  },
);
