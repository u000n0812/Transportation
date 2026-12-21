/**
 * Rate limiter 추상화.
 * MVP: 프로세스 메모리 fixed-window. 다중 인스턴스 운영 시 Redis 등 공유 저장소 구현으로 교체한다.
 */
export interface RateLimiter {
  hit(key: string, limit: number, windowMs: number): { allowed: boolean; remaining: number; resetAt: number };
}

export class MemoryRateLimiter implements RateLimiter {
  private buckets = new Map<string, { count: number; resetAt: number }>();
  hit(key: string, limit: number, windowMs: number) {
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

const g = globalThis as unknown as { __bigslotRateLimiter?: MemoryRateLimiter };
export const rateLimiter: MemoryRateLimiter = (g.__bigslotRateLimiter ??= new MemoryRateLimiter());
