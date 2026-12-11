import { apiRoute, jsonOk } from '@/server/http/api';
import { clearSessionCookieHeader, logout, readCookie, SESSION_COOKIE } from '@/server/auth/session';

export const POST = apiRoute({ auth: 'optional', allowMfaEnrollment: true }, async ({ req }) => {
  await logout(readCookie(req.headers.get('cookie'), SESSION_COOKIE));
  return jsonOk({ ok: true }, { headers: { 'Set-Cookie': clearSessionCookieHeader() } });
});
