import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema';
import { env } from '../config/env';

export type DB = NodePgDatabase<typeof schema>;
/** 트랜잭션 또는 기본 DB 핸들 — 서비스 함수는 둘 다 받을 수 있게 작성한다 */
export type Tx = Parameters<Parameters<DB['transaction']>[0]>[0];
export type DbOrTx = DB | Tx;

const globalForDb = globalThis as unknown as { __bigslotPool?: Pool; __bigslotDb?: DB };

function createPool(): Pool {
  return new Pool({
    connectionString: env().DATABASE_URL,
    max: Number(process.env.DB_POOL_MAX ?? 20),
    // 모든 세션을 UTC 로 고정 (DB 저장은 UTC, 표시만 Asia/Seoul)
    options: '-c timezone=UTC',
  });
}

export function getPool(): Pool {
  if (!globalForDb.__bigslotPool) globalForDb.__bigslotPool = createPool();
  return globalForDb.__bigslotPool;
}

export function getDb(): DB {
  if (!globalForDb.__bigslotDb) globalForDb.__bigslotDb = drizzle(getPool(), { schema });
  return globalForDb.__bigslotDb;
}

export async function closeDb(): Promise<void> {
  if (globalForDb.__bigslotPool) {
    await globalForDb.__bigslotPool.end();
    globalForDb.__bigslotPool = undefined;
    globalForDb.__bigslotDb = undefined;
  }
}

export { schema };
