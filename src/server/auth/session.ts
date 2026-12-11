import { and, eq, gt, sql } from 'drizzle-orm';
import { getDb } from '../db/client';
import { sessions, users, type Role } from '../db/schema';
import { randomToken, sha256, verifyPassword } from '../lib/crypto';
import { now } from '../lib/clock';
import { env } from '../config/env';
import type { Actor } from '../modules/audit/audit.service';
import { audit } from '../modules/audit/audit.service';
import { AppError } from '../lib/errors';
import { assertConsoleIp, verifyLoginTotp } from './admin-security';

export const SESSION_COOKIE = 'bs_session';
export const SESSION_TTL_HOURS = 12;

export type SessionUser = {
  id: string;
  email: string;
  role: Role;
  displayName: string;
  merchantId: string | null;
  driverId: string | null;
  customerId: string | null;
  /** 2단계 인증(TOTP) 활성화 여부 */
  mfaEnrolled: boolean;
};

export function actorFromUser(u: SessionUser, ip?: string | null): Actor {
  return { userId: u.id, role: u.role, ip: ip ?? null, merchantId: u.merchantId, driverId: u.driverId, customerId: u.customerId };
}

export async function login(email: string, password: string, ip: string | null, otp?: string | null): Promise<{ token: string; user: SessionUser; expiresAt: Date }> {
  const db = getDb();
  const [u] = await db
    .select()
    .from(users)
    .where(eq(sql`lower(${users.email})`, email.toLowerCase()))
    .limit(1);
  // 계정 존재 여부를 노출하지 않도록 동일한 오류 메시지 사용
  const fail = new AppError('UNAUTHENTICATED', '이메일 또는 비밀번호가 올바르지 않습니다.');
  if (!u || !u.active) {
    await verifyPassword(password, 'scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAA'); // timing 평준화
    throw fail;
  }
  if (!(await verifyPassword(password, u.passwordHash))) {
    await audit(db, { userId: u.id, role: u.role, ip }, 'auth.login_failed', 'user', u.id);
    throw fail;
  }
  // 관리 콘솔 계정: IP 허용 목록 → 2단계 인증 순으로 검사 (비밀번호 검증 이후에만 노출)
  try {
    assertConsoleIp(u.role, ip);
  } catch (e) {
    await audit(db, { userId: u.id, role: u.role, ip }, 'auth.login_ip_denied', 'user', u.id);
    throw e;
  }
  if (u.totpEnabledAt && u.totpSecretEnc) {
    if (!otp) throw new AppError('MFA_REQUIRED', '인증 앱의 6자리 코드를 입력하세요.');
    if (!(await verifyLoginTotp(u.id, u.totpSecretEnc, otp, u.totpLastStep))) {
      await audit(db, { userId: u.id, role: u.role, ip }, 'auth.mfa_failed', 'user', u.id);
      throw new AppError('MFA_REQUIRED', '인증 코드가 올바르지 않거나 이미 사용되었습니다.');
    }
  }
  const token = randomToken(32);
  const expiresAt = new Date(now().getTime() + SESSION_TTL_HOURS * 3600_000);
  await db.insert(sessions).values({ id: sha256(token), userId: u.id, expiresAt, ip });
  await db.update(users).set({ lastLoginAt: now() }).where(eq(users.id, u.id));
  await audit(db, { userId: u.id, role: u.role, ip }, 'auth.login', 'user', u.id, { mfa: Boolean(u.totpEnabledAt) });
  return { token, expiresAt, user: toSessionUser(u) };
}

function toSessionUser(u: typeof users.$inferSelect): SessionUser {
  return { id: u.id, email: u.email, role: u.role, displayName: u.displayName, merchantId: u.merchantId, driverId: u.driverId, customerId: u.customerId, mfaEnrolled: u.totpEnabledAt !== null };
}

export async function getUserBySessionToken(token: string | undefined | null): Promise<SessionUser | null> {
  if (!token) return null;
  const db = getDb();
  const rows = await db
    .select({ u: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, sha256(token)), gt(sessions.expiresAt, now()), eq(users.active, true)))
    .limit(1);
  return rows[0] ? toSessionUser(rows[0].u) : null;
}

export async function logout(token: string | undefined | null): Promise<void> {
  if (!token) return;
  await getDb().delete(sessions).where(eq(sessions.id, sha256(token)));
}

export function sessionCookieHeader(token: string, expiresAt: Date): string {
  const secure = env().APP_ENV === 'production' ? '; Secure' : '';
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Expires=${expiresAt.toUTCString()}${secure}`;
}

export function clearSessionCookieHeader(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

export function readCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}
