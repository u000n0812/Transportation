import { lt, sql } from 'drizzle-orm';
import { getDb } from '../db/client';
import { rateLimitBuckets } from '../db/schema';
import { env } from '../config/env';
import { logger } from '../lib/logger';

/**
 * Rate limiter 추상화 (fixed-window).
 * - memory: 프로세스 메모리. 단일 인스턴스용 (기본값)
 * - db: PostgreSQL 공유 bucket. 다중 인스턴스에서도 한도가 합산된다 (RATE_LIMIT_STORE=db)
 */
export type RateLimitResult = { allowed: boolean; remaining: number; resetAt: number };
export interface RateLimiter {
  hit(key: string, limit: number, windowMs: number): Promise<RateLimitResult>;
}

export class MemoryRateLimiter implements RateLimiter {
  private buckets = new Map<string, { count: number; resetAt: number }>();
  async hit(key: string, limit: number, windowMs: number) {
    return this.hitSync(key, limit, windowMs);
  }
  hitSync(key: string, limit: number, windowMs: number): RateLimitResult {
    const t = Date.now();
    let b = this.buckets.get(key);
    if (!b || b.resetAt <= t) {
      b = { count: 0, resetAt: t + windowMs };
      this.buckets.set(key, b);
    }
    b.count += 1;
    if (this.buckets.size > 10_000) {
      for (const [k, v] of this.buckets) if (v.resetAt <= t) this.buckets.delete(k);
    }
    return { allowed: b.count <= limit, remaining: Math.max(0, limit - b.count), resetAt: b.resetAt };
  }
  reset() {
    this.buckets.clear();
  }
}

/** 단일 upsert 문으로 원자적으로 증가 (창이 지난 bucket 은 1 로 재시작) */
export class DbRateLimiter implements RateLimiter {
  async hit(key: string, limit: number, windowMs: number): Promise<RateLimitResult> {
    const res = await getDb().execute<{ count: number; reset_at: Date | string }>(sql`
      INSERT INTO rate_limit_buckets (key, count, reset_at)
      VALUES (${key}, 1, now() + (${windowMs} * interval '1 millisecond'))
      ON CONFLICT (key) DO UPDATE SET
        count = CASE WHEN rate_limit_buckets.reset_at <= now() THEN 1 ELSE rate_limit_buckets.count + 1 END,
        reset_at = CASE WHEN rate_limit_buckets.reset_at <= now() THEN now() + (${windowMs} * interval '1 millisecond') ELSE rate_limit_buckets.reset_at END
      RETURNING count, reset_at`);
    const row = res.rows[0]!;
    const count = Number(row.count);
    return { allowed: count <= limit, remaining: Math.max(0, limit - count), resetAt: new Date(row.reset_at).getTime() };
  }
}

/** 만료된 bucket 정리 (job) */
export async function purgeExpiredRateLimitBuckets(): Promise<number> {
  const r = await getDb().delete(rateLimitBuckets).where(lt(rateLimitBuckets.resetAt, new Date())).returning({ key: rateLimitBuckets.key });
  return r.length;
}

const g = globalThis as unknown as { __bigslotRateLimiter?: MemoryRateLimiter; __bigslotDbRateLimiter?: DbRateLimiter };
export const memoryRateLimiter: MemoryRateLimiter = (g.__bigslotRateLimiter ??= new MemoryRateLimiter());
const dbRateLimiter: DbRateLimiter = (g.__bigslotDbRateLimiter ??= new DbRateLimiter());

/** 설정된 저장소로 hit. DB 장애 시에는 메모리로 대체해 서비스는 유지한다 (로그 남김) */
export async function rateLimitHit(key: string, limit: number, windowMs: number): Promise<RateLimitResult> {
  if (env().RATE_LIMIT_STORE !== 'db') return memoryRateLimiter.hit(key, limit, windowMs);
  try {
    return await dbRateLimiter.hit(key, limit, windowMs);
  } catch (e) {
    logger.warn('db rate limiter failed, falling back to memory', { err: String(e) });
    return memoryRateLimiter.hit(key, limit, windowMs);
  }
}
