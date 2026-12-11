import { z, type ZodType } from 'zod';
import { AppError } from '../lib/errors';
import { logger } from '../lib/logger';
import { hasPermission, type Permission } from '../auth/rbac';
import { actorFromUser, getUserBySessionToken, readCookie, SESSION_COOKIE, type SessionUser } from '../auth/session';
import { rateLimitHit } from '../auth/rate-limit';
import { assertConsoleIp, mfaEnrollmentRequired } from '../auth/admin-security';
import type { Role } from '../db/schema';
import type { Actor } from '../modules/audit/audit.service';

/** 일관된 API 응답 형식 */
export type ApiSuccess<T> = { ok: true; data: T };
export type ApiFailure = { ok: false; error: { code: string; message: string; details?: unknown } };

export function jsonOk<T>(data: T, init?: ResponseInit): Response {
  return Response.json({ ok: true, data } satisfies ApiSuccess<T>, init);
}

export function jsonError(err: unknown): Response {
  if (err instanceof AppError) {
    return Response.json({ ok: false, error: { code: err.code, message: err.message, details: err.details } } satisfies ApiFailure, { status: err.status });
  }
  if (err instanceof z.ZodError) {
    return Response.json(
      { ok: false, error: { code: 'VALIDATION_ERROR', message: '입력값이 올바르지 않습니다.', details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) } } satisfies ApiFailure,
      { status: 422 },
    );
  }
  logger.error('unhandled api error', { err: err instanceof Error ? err.stack ?? err.message : String(err) });
  return Response.json({ ok: false, error: { code: 'INTERNAL_ERROR', message: '서버 오류가 발생했습니다.' } } satisfies ApiFailure, { status: 500 });
}

export function clientIp(req: Request): string | null {
  return req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? req.headers.get('x-real-ip') ?? null;
}

/**
 * CSRF 방어: SameSite=Lax 세션 쿠키 + 상태 변경 요청의 Origin 검사.
 * Origin 헤더가 있으면 Host 와 일치해야 한다 (브라우저는 POST fetch 시 항상 Origin 을 보낸다).
 */
function checkOrigin(req: Request): void {
  if (req.method === 'GET' || req.method === 'HEAD') return;
  const origin = req.headers.get('origin');
  if (!origin) return;
  const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host');
  try {
    if (host && new URL(origin).host !== host) throw new AppError('FORBIDDEN', '허용되지 않은 요청 출처입니다.');
  } catch (e) {
    if (e instanceof AppError) throw e;
    throw new AppError('FORBIDDEN', '허용되지 않은 요청 출처입니다.');
  }
}

export type HandlerCtx<B, Q, P> = {
  req: Request;
  user: SessionUser | null;
  actor: Actor;
  body: B;
  query: Q;
  params: P;
  ip: string | null;
};

type Opts<B, Q> = {
  /** 'required'(기본) | 'optional' | 'none' */
  auth?: 'required' | 'optional' | 'none';
  roles?: Role[];
  /** 하나 또는 여러 권한(any-of) */
  permission?: Permission | Permission[];
  body?: ZodType<B>;
  query?: ZodType<Q>;
  rateLimit?: { key: string; limit: number; windowMs: number };
  csrf?: boolean;
  /** ADMIN_2FA_REQUIRED 상태에서 미등록 관리자도 호출 가능 (2단계 인증 등록/로그아웃 등) */
  allowMfaEnrollment?: boolean;
};

type RouteContext<P> = { params: Promise<P> };

/**
 * API route 래퍼: 인증 → 권한(RBAC) → 입력 검증(Zod) → 핸들러 → 일관된 응답.
 * 도메인 로직은 핸들러에서 서비스 함수를 호출할 뿐 여기에 두지 않는다.
 */
export function apiRoute<B = undefined, Q = undefined, P = Record<string, string>>(opts: Opts<B, Q>, handler: (ctx: HandlerCtx<B, Q, P>) => Promise<unknown | Response>) {
  return async (req: Request, routeCtx?: RouteContext<P>): Promise<Response> => {
    try {
      if (opts.csrf !== false) checkOrigin(req);
      const ip = clientIp(req);
      if (opts.rateLimit) {
        const r = await rateLimitHit(`${opts.rateLimit.key}:${ip ?? 'unknown'}`, opts.rateLimit.limit, opts.rateLimit.windowMs);
        if (!r.allowed) throw new AppError('RATE_LIMITED', '요청이 너무 많습니다. 잠시 후 다시 시도하세요.');
      }
      const authMode = opts.auth ?? 'required';
      let user: SessionUser | null = null;
      if (authMode !== 'none') {
        user = await getUserBySessionToken(readCookie(req.headers.get('cookie'), SESSION_COOKIE));
        if (!user && authMode === 'required') throw new AppError('UNAUTHENTICATED', '로그인이 필요합니다.');
      }
      if (user) {
        assertConsoleIp(user.role, ip);
        if (!opts.allowMfaEnrollment && mfaEnrollmentRequired(user.role, user.mfaEnrolled)) throw new AppError('MFA_ENROLLMENT_REQUIRED', '관리자 2단계 인증 등록이 필요합니다. 보안 설정에서 등록하세요.');
      }
      if (user && opts.roles && !opts.roles.includes(user.role)) throw new AppError('FORBIDDEN', '이 기능에 접근할 권한이 없습니다.');
      if (opts.permission) {
        if (!user) throw new AppError('UNAUTHENTICATED', '로그인이 필요합니다.');
        const perms = Array.isArray(opts.permission) ? opts.permission : [opts.permission];
        if (!perms.some((p) => hasPermission(user!.role, p))) throw new AppError('FORBIDDEN', '이 기능에 접근할 권한이 없습니다.');
      }
      let body = undefined as B;
      if (opts.body) {
        let raw: unknown = {};
        const text = await req.text();
        if (text) {
          try {
            raw = JSON.parse(text);
          } catch {
            throw new AppError('BAD_REQUEST', 'JSON 형식이 올바르지 않습니다.');
          }
        }
        body = opts.body.parse(raw);
      }
      let query = undefined as Q;
      if (opts.query) query = opts.query.parse(Object.fromEntries(new URL(req.url).searchParams));
      const params = (routeCtx ? await routeCtx.params : {}) as P;
      const actor: Actor = user ? actorFromUser(user, ip) : { userId: null, role: 'ANONYMOUS', ip };
      const result = await handler({ req, user, actor, body, query, params, ip });
      if (result instanceof Response) return result;
      return jsonOk(result ?? null);
    } catch (e) {
      return jsonError(e);
    }
  };
}
