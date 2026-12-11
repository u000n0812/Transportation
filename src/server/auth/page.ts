import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import type { Role } from '../db/schema';
import { getUserBySessionToken, SESSION_COOKIE, actorFromUser, type SessionUser } from './session';
import { ROLE_HOME } from './rbac';
import type { Actor } from '../modules/audit/audit.service';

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
  return { user, actor: actorFromUser(user) };
}
