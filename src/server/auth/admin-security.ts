import { and, eq, isNull, lt, or, sql } from 'drizzle-orm';
import { getDb } from '../db/client';
import { users, type Role } from '../db/schema';
import { env } from '../config/env';
import { decryptPII, encryptPII } from '../lib/crypto';
import { AppError, notFound } from '../lib/errors';
import { now } from '../lib/clock';
import { audit, type Actor } from '../modules/audit/audit.service';
import QRCode from 'qrcode';
import { generateTotpSecret, otpauthUri, verifyTotp } from './totp';

/** 관리 콘솔 역할 (IP 제한 / 2단계 인증 대상) */
export const CONSOLE_ROLES: Role[] = ['ROLE_ADMIN', 'ROLE_WAREHOUSE', 'ROLE_SUPPORT', 'ROLE_FINANCE'];
export const isConsoleRole = (role: string) => (CONSOLE_ROLES as string[]).includes(role);

/**
 * 관리자 IP 허용 목록 (ADMIN_IP_ALLOWLIST, 쉼표 구분 / 비우면 제한 없음).
 * 정확한 IP 또는 IPv4 CIDR(a.b.c.d/n) 지원.
 * client IP 는 lib/client-ip.ts 가 신뢰 프록시 단수(TRUSTED_PROXY_HOPS) 기준으로 X-Forwarded-For 오른쪽에서 추출한다.
 */
export function ipAllowed(ip: string | null | undefined, allowlist: string = env().ADMIN_IP_ALLOWLIST): boolean {
  const list = allowlist
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
  if (list.length === 0) return true;
  if (!ip) return false;
  const norm = ip.replace(/^::ffff:/, '');
  return list.some((entry) => {
    if (!entry.includes('/')) return entry === norm;
    const [base, bitsStr] = entry.split('/') as [string, string];
    const toInt = (a: string) => a.split('.').reduce((acc, o) => (acc << 8) + Number(o), 0) >>> 0;
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(norm) || !/^\d+\.\d+\.\d+\.\d+$/.test(base)) return false;
    const bits = Number(bitsStr);
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return (toInt(norm) & mask) === (toInt(base) & mask);
  });
}

export function assertConsoleIp(role: string, ip: string | null | undefined): void {
  if (isConsoleRole(role) && !ipAllowed(ip)) throw new AppError('IP_NOT_ALLOWED', '허용되지 않은 네트워크에서의 관리자 접근입니다.');
}

/** 2단계 인증 등록이 필요한 상태인지 (ADMIN_2FA_REQUIRED=true 이고 미등록) */
export function mfaEnrollmentRequired(role: string, mfaEnrolled: boolean): boolean {
  return Boolean(env().ADMIN_2FA_REQUIRED) && isConsoleRole(role) && !mfaEnrolled;
}

/** 로그인 시 TOTP 검증 + 재사용 방지 (마지막 사용 step 을 조건부 UPDATE 로 전진) */
export async function verifyLoginTotp(userId: string, secretEnc: string, code: string, lastStep: number | null): Promise<boolean> {
  const secret = decryptPII(secretEnc);
  if (!secret) return false;
  const step = verifyTotp(secret, code, { lastStep });
  if (step === null) return false;
  const res = await getDb()
    .update(users)
    .set({ totpLastStep: step })
    .where(and(eq(users.id, userId), or(isNull(users.totpLastStep), lt(users.totpLastStep, step))))
    .returning({ id: users.id });
  return res.length > 0;
}

export async function getMfaStatus(userId: string) {
  const [u] = await getDb().select({ email: users.email, enabledAt: users.totpEnabledAt, pending: sql<boolean>`${users.totpSecretEnc} IS NOT NULL AND ${users.totpEnabledAt} IS NULL` }).from(users).where(eq(users.id, userId));
  if (!u) throw notFound('사용자');
  return { enabled: u.enabledAt !== null, enabledAt: u.enabledAt, pendingSetup: Boolean(u.pending), required: Boolean(env().ADMIN_2FA_REQUIRED) };
}

/** 등록 시작: 새 secret 발급(아직 비활성). 인증 앱에 등록 후 코드로 활성화한다 */
export async function beginMfaSetup(actor: Actor) {
  if (!actor.userId || !isConsoleRole(actor.role)) throw new AppError('FORBIDDEN', '관리 콘솔 계정만 2단계 인증을 설정할 수 있습니다.');
  const [u] = await getDb().select().from(users).where(eq(users.id, actor.userId));
  if (!u) throw notFound('사용자');
  if (u.totpEnabledAt) throw new AppError('CONFLICT', '이미 2단계 인증이 활성화되어 있습니다.');
  const secret = generateTotpSecret();
  await getDb().update(users).set({ totpSecretEnc: encryptPII(secret), totpLastStep: null }).where(eq(users.id, u.id));
  await audit(getDb(), actor, 'auth.mfa_setup_started', 'user', u.id);
  const uri = otpauthUri(u.email, secret);
  // QR 은 서버에서 SVG 로 생성한다 (외부 QR 서비스에 비밀키를 보내지 않음)
  const svg = await QRCode.toString(uri, { type: 'svg', errorCorrectionLevel: 'M', margin: 2 });
  return { secret, otpauthUri: uri, qrDataUrl: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}` };
}

export async function enableMfa(actor: Actor, code: string) {
  if (!actor.userId) throw new AppError('UNAUTHENTICATED', '로그인이 필요합니다.');
  const [u] = await getDb().select().from(users).where(eq(users.id, actor.userId));
  if (!u?.totpSecretEnc) throw new AppError('CONFLICT', '먼저 2단계 인증 설정을 시작하세요.');
  if (u.totpEnabledAt) throw new AppError('CONFLICT', '이미 활성화되어 있습니다.');
  const step = verifyTotp(decryptPII(u.totpSecretEnc)!, code);
  if (step === null) throw new AppError('VALIDATION_ERROR', '인증 코드가 올바르지 않습니다. 기기 시간을 확인하세요.');
  await getDb().update(users).set({ totpEnabledAt: now(), totpLastStep: step }).where(eq(users.id, u.id));
  await audit(getDb(), actor, 'auth.mfa_enabled', 'user', u.id);
  return { enabled: true };
}

export async function disableMfa(actor: Actor, code: string) {
  if (!actor.userId) throw new AppError('UNAUTHENTICATED', '로그인이 필요합니다.');
  if (env().ADMIN_2FA_REQUIRED) throw new AppError('FORBIDDEN', '2단계 인증이 필수로 설정되어 있어 해제할 수 없습니다.');
  const [u] = await getDb().select().from(users).where(eq(users.id, actor.userId));
  if (!u?.totpEnabledAt || !u.totpSecretEnc) throw new AppError('CONFLICT', '2단계 인증이 활성화되어 있지 않습니다.');
  if (!(await verifyLoginTotp(u.id, u.totpSecretEnc, code, u.totpLastStep))) throw new AppError('VALIDATION_ERROR', '인증 코드가 올바르지 않습니다.');
  await getDb().update(users).set({ totpEnabledAt: null, totpSecretEnc: null, totpLastStep: null }).where(eq(users.id, u.id));
  await audit(getDb(), actor, 'auth.mfa_disabled', 'user', u.id);
  return { enabled: false };
}
