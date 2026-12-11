import { and, eq, sql } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { jobs } from '../../db/schema';
import { logger } from '../../lib/logger';
import { addDays, seoulDate } from '../../lib/clock';
import { SYSTEM_ACTOR } from '../audit/audit.service';
import { purgeOldLocations } from '../driver/driver.service';
import { purgeExpiredRateLimitBuckets } from '../../auth/rate-limit';
import { generateMonthlyDrafts, previousPeriod } from '../settlements/settlement.service';
import { dayBeforeNotificationsJob, expireHoldsJob } from './jobs.service';

/**
 * PostgreSQL 기반 job queue (다중 worker 안전).
 * - claim: `FOR UPDATE SKIP LOCKED` 로 한 job 을 한 worker 만 가져간다
 * - 실패: 지수 backoff 후 재시도, max_attempts 초과 시 FAILED (관리자 Settings 화면에서 확인)
 * - dedupe_key: 같은 키의 대기/실행 중 job 은 하나만 (주기 작업 중복 적재 방지)
 * - 오래 RUNNING 인 job(worker 비정상 종료)은 다시 PENDING 으로 회수
 */
export type JobType = 'expire_holds' | 'day_before_notifications' | 'purge_locations' | 'purge_rate_limits' | 'monthly_settlement_drafts';
type Handler = (payload: Record<string, unknown>) => Promise<unknown>;

export const HANDLERS: Record<JobType, Handler> = {
  expire_holds: () => expireHoldsJob(),
  day_before_notifications: () => dayBeforeNotificationsJob(),
  purge_locations: () => purgeOldLocations(),
  purge_rate_limits: () => purgeExpiredRateLimitBuckets(),
  monthly_settlement_drafts: (p) => generateMonthlyDrafts(SYSTEM_ACTOR, typeof p.period === 'string' ? p.period : previousPeriod()),
};

export async function enqueue(type: JobType, payload: Record<string, unknown> = {}, opts: { runAt?: Date; dedupeKey?: string; maxAttempts?: number } = {}): Promise<boolean> {
  const res = await getDb().execute(sql`
    INSERT INTO jobs (type, payload, run_at, dedupe_key, max_attempts)
    VALUES (${type}, ${JSON.stringify(payload)}::jsonb, ${(opts.runAt ?? new Date()).toISOString()}::timestamptz, ${opts.dedupeKey ?? null}, ${opts.maxAttempts ?? 5})
    ON CONFLICT (dedupe_key) WHERE status IN ('PENDING','RUNNING') AND dedupe_key IS NOT NULL DO NOTHING
    RETURNING id`);
  return res.rows.length > 0;
}

type JobRow = { id: string; type: string; payload: Record<string, unknown>; attempts: number; max_attempts: number };

export async function claimNext(): Promise<JobRow | null> {
  const res = await getDb().execute<JobRow>(sql`
    UPDATE jobs SET status = 'RUNNING', locked_at = now(), attempts = attempts + 1
     WHERE id = (SELECT id FROM jobs WHERE status = 'PENDING' AND run_at <= now() ORDER BY run_at FOR UPDATE SKIP LOCKED LIMIT 1)
    RETURNING id, type, payload, attempts, max_attempts`);
  return res.rows[0] ?? null;
}

export function backoffMs(attempts: number): number {
  return Math.min(30_000 * 2 ** (attempts - 1), 60 * 60_000);
}

export async function runOne(): Promise<'none' | 'done' | 'retry' | 'failed'> {
  const job = await claimNext();
  if (!job) return 'none';
  const handler = (HANDLERS as Record<string, Handler | undefined>)[job.type];
  try {
    if (!handler) throw new Error(`unknown job type: ${job.type}`);
    const result = await handler(job.payload ?? {});
    await getDb().update(jobs).set({ status: 'DONE', finishedAt: new Date(), lastError: null }).where(eq(jobs.id, job.id));
    logger.info('job done', { type: job.type, id: job.id, result: typeof result === 'object' ? result : { value: result } });
    return 'done';
  } catch (e) {
    const err = String(e instanceof Error ? e.message : e).slice(0, 1000);
    if (job.attempts < job.max_attempts && handler) {
      await getDb()
        .update(jobs)
        .set({ status: 'PENDING', lockedAt: null, lastError: err, runAt: new Date(Date.now() + backoffMs(job.attempts)) })
        .where(eq(jobs.id, job.id));
      logger.warn('job retry scheduled', { type: job.type, id: job.id, attempts: job.attempts, err });
      return 'retry';
    }
    await getDb().update(jobs).set({ status: 'FAILED', finishedAt: new Date(), lastError: err }).where(eq(jobs.id, job.id));
    logger.error('job failed', { type: job.type, id: job.id, attempts: job.attempts, err });
    return 'failed';
  }
}

/** worker 가 비정상 종료해 RUNNING 으로 남은 job 회수 */
export async function recoverStaleJobs(staleMinutes = 10): Promise<number> {
  const res = await getDb().execute(sql`
    UPDATE jobs SET status = 'PENDING', locked_at = NULL, last_error = 'recovered: worker timeout'
     WHERE status = 'RUNNING' AND locked_at < now() - (${staleMinutes} * interval '1 minute') RETURNING id`);
  return res.rows.length;
}

/**
 * 주기 작업 적재 (scheduler tick). dedupe_key 로 중복 적재를 막는다.
 * - 매 tick: hold 만료, rate limit bucket 정리
 * - 하루 1회: 전날 알림(오후), 위치정보 보존기간 삭제
 * - 매월 1~3일: 전월 정산서 초안
 */
export async function scheduleRecurring(nowDate: Date = new Date()): Promise<string[]> {
  const today = seoulDate(nowDate);
  const hourKst = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', hourCycle: 'h23' }).format(nowDate));
  const queued: string[] = [];
  const q = async (type: JobType, key: string, payload: Record<string, unknown> = {}) => {
    if (type === 'monthly_settlement_drafts' || type === 'day_before_notifications' || type === 'purge_locations') {
      // 하루/월 1회성 작업은 이미 DONE 이면 다시 넣지 않는다
      const [done] = await getDb().select({ id: jobs.id }).from(jobs).where(and(eq(jobs.dedupeKey, key), eq(jobs.status, 'DONE'))).limit(1);
      if (done) return;
    }
    if (await enqueue(type, payload, { dedupeKey: key })) queued.push(key);
  };
  await q('expire_holds', 'expire_holds');
  await q('purge_rate_limits', 'purge_rate_limits');
  await q('purge_locations', `purge_locations:${today}`);
  if (hourKst >= 15) await q('day_before_notifications', `day_before:${addDays(today, 1)}`);
  const day = Number(today.slice(8, 10));
  if (day <= 3) {
    const period = previousPeriod(today);
    await q('monthly_settlement_drafts', `settlement:${period}`, { period });
  }
  return queued;
}

/** worker 루프. once=true 면 현재 대기 job 을 모두 처리하고 종료 */
export async function runWorker(opts: { once?: boolean; tickMs?: number; idleMs?: number; signal?: AbortSignal } = {}) {
  const tickMs = opts.tickMs ?? 30_000;
  const idleMs = opts.idleMs ?? 2_000;
  let lastTick = 0;
  const stats = { done: 0, retry: 0, failed: 0 };
  for (;;) {
    if (opts.signal?.aborted) break;
    if (Date.now() - lastTick >= tickMs) {
      await recoverStaleJobs();
      await scheduleRecurring();
      lastTick = Date.now();
    }
    const r = await runOne();
    if (r !== 'none') {
      stats[r]++;
      continue;
    }
    if (opts.once) break;
    await new Promise((res) => setTimeout(res, idleMs));
  }
  return stats;
}

export async function recentJobs(limit = 30) {
  return getDb().select().from(jobs).orderBy(sql`created_at DESC`).limit(limit);
}
