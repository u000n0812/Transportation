import { z } from 'zod';
import { apiRoute, jsonOk } from '@/server/http/api';
import { login, sessionCookieHeader } from '@/server/auth/session';
import { ROLE_HOME } from '@/server/auth/rbac';

export const POST = apiRoute(
  {
    auth: 'none',
    body: z.object({ email: z.string().trim().email().max(200), password: z.string().min(1).max(200), otp: z.string().trim().regex(/^\d{6}$/).optional() }),
    rateLimit: { key: 'login', limit: 20, windowMs: 60_000 },
  },
  async ({ body, ip }) => {
    const { token, expiresAt, user } = await login(body.email, body.password, ip, body.otp);
    return jsonOk({ role: user.role, home: ROLE_HOME[user.role], displayName: user.displayName }, { headers: { 'Set-Cookie': sessionCookieHeader(token, expiresAt) } });
  },
);
