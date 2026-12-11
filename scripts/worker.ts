import 'dotenv/config';
import { closeDb } from '../src/server/db/client';
import { runWorker } from '../src/server/modules/jobs/queue';

/**
 * Job worker (PostgreSQL queue). 여러 프로세스를 띄워도 SKIP LOCKED 로 중복 처리되지 않는다.
 *   npm run worker          # 상시 실행
 *   npm run worker -- --once  # 주기 작업 적재 후 대기 job 을 모두 처리하고 종료 (cron 용)
 */
const once = process.argv.includes('--once');
const ac = new AbortController();
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => ac.abort());
runWorker({ once, signal: ac.signal })
  .then((s) => console.log('worker stopped', s))
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
