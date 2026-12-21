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
  ANALYTICS_PROVIDER: z.enum(['db']).default('db'),
  KAKAO_REST_API_KEY: z.string().optional(),
  NAVER_MAP_CLIENT_ID: z.string().optional(),
  NAVER_MAP_CLIENT_SECRET: z.string().optional(),
  PAYMENT_WEBHOOK_SECRET: z.string().default('dev-only-webhook-secret'),
  LOCATION_TRACKING_MODE: z.enum(['off', 'mock', 'live']).default('mock'),
  LOCATION_RETENTION_DAYS: z.coerce.number().int().positive().default(7),
  /** X-Forwarded-For 를 덧붙이는 신뢰 프록시 단수 (lib/client-ip.ts 참고) */
  TRUSTED_PROXY_HOPS: z.coerce.number().int().min(1).max(5).default(1),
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
