import { z } from 'zod';

const EnvSchema = z.object({
  APP_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_BASE_URL: z.string().default('http://localhost:3000'),
  DATABASE_URL: z.string().min(1),
  SESSION_SECRET: z.string().min(32, 'SESSION_SECRET 는 32자 이상이어야 합니다'),
  PII_ENCRYPTION_KEY: z.string().min(1),
  MAP_PROVIDER: z.enum(['mock', 'kakao', 'naver']).default('mock'),
  PAYMENT_PROVIDER: z.enum(['mock']).default('mock'),
  NOTIFICATION_PROVIDER: z.enum(['mock']).default('mock'),
  STORAGE_PROVIDER: z.enum(['local']).default('local'),
  ROUTING_PROVIDER: z.enum(['heuristic', 'ortools']).default('heuristic'),
  /** OR-Tools worker 실행용 python 경로 (ortools 패키지 설치 필요) */
  ORTOOLS_PYTHON: z.string().default('python3'),
  ORTOOLS_TIME_LIMIT_MS: z.coerce.number().int().min(100).max(60_000).default(2000),
  /** rate limit 저장소: memory(단일 인스턴스) | db(다중 인스턴스, PostgreSQL 공유) */
  RATE_LIMIT_STORE: z.enum(['memory', 'db']).default('memory'),
  /** 관리자 접근 허용 IP 목록 (쉼표 구분, 비우면 제한 없음). 예: 10.0.0.1,203.0.113.7 */
  ADMIN_IP_ALLOWLIST: z.string().optional().default(''),
  /** X-Forwarded-For 를 덧붙이는 신뢰 프록시 단수 (client-ip.ts 참고) */
  TRUSTED_PROXY_HOPS: z.coerce.number().int().min(1).max(5).default(1),
  /** true 이면 관리자 로그인 시 TOTP 2단계 인증 필수 */
  ADMIN_2FA_REQUIRED: z
    .string()
    .optional()
    .transform((v) => v === 'true'),
  ANALYTICS_PROVIDER: z.enum(['db']).default('db'),
  KAKAO_REST_API_KEY: z.string().optional(),
  NAVER_MAP_CLIENT_ID: z.string().optional(),
  NAVER_MAP_CLIENT_SECRET: z.string().optional(),
  PAYMENT_WEBHOOK_SECRET: z.string().default('dev-only-webhook-secret'),
  LOCATION_TRACKING_MODE: z.enum(['off', 'mock', 'live']).default('mock'),
  LOCATION_RETENTION_DAYS: z.coerce.number().int().positive().default(7),
  DRIVER_ALLOW_NON_TODAY_ROUTE: z
    .string()
    .optional()
    .transform((v) => v === 'true'),
});

export type Env = z.infer<typeof EnvSchema>;
let cached: Env | undefined;

export function env(): Env {
  if (cached) return cached;
  const parsed = EnvSchema.safeParse(process.env);
  if (!parsed.success) {
    throw new Error('환경변수 오류: ' + parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join(', '));
  }
  if (parsed.data.APP_ENV === 'production') {
    if (parsed.data.SESSION_SECRET.startsWith('dev-only')) throw new Error('운영 환경에서 개발용 SESSION_SECRET 사용 금지');
    if (parsed.data.DRIVER_ALLOW_NON_TODAY_ROUTE) throw new Error('운영 환경에서 DRIVER_ALLOW_NON_TODAY_ROUTE=true 금지');
  }
  cached = parsed.data;
  return cached;
}

/** 테스트에서 env 를 바꾼 뒤 캐시 초기화 */
export function resetEnvCache(): void {
  cached = undefined;
}
