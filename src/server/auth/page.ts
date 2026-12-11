import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import type { Role } from '../db/schema';
import { getUserBySessionToken, SESSION_COOKIE, actorFromUser, type SessionUser } from './session';
import { ROLE_HOME } from './rbac';
import { ipAllowed, isConsoleRole } from './admin-security';
import type { Actor } from '../modules/audit/audit.service';
import { clientIpFromHeaders } from '../lib/client-ip';

/** 서버 컴포넌트용 현재 사용자 */
export async function currentUser(): Promise<SessionUser | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  return getUserBySessionToken(token);
}

/** 페이지 접근 제어 (server-side authorization). 역할이 맞지 않으면 자기 홈으로 보낸다 */
export async function requirePageUser(roles: Role[]): Promise<{ user: SessionUser; actor: Actor }> {
  const user = await currentUser();
  if (!user) redirect('/login');
  if (!roles.includes(user.role)) redirect(ROLE_HOME[user.role]);
  const h = await headers();
  const ip = clientIpFromHeaders(h);
  if (isConsoleRole(user.role) && !ipAllowed(ip)) redirect('/login?reason=ip');
  return { user, actor: actorFromUser(user, ip) };
}
