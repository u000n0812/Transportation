import 'dotenv/config';
import { sql } from 'drizzle-orm';
import { closeDb, getDb } from '../src/server/db/client';
import { runMigrations } from './migrate';

/** 개발/테스트 전용: public 스키마를 지우고 migration 재적용 */
export async function resetDatabase(): Promise<void> {
  if (process.env.APP_ENV === 'production') throw new Error('운영 환경에서 db:reset 금지');
  const db = getDb();
  await db.execute(sql`DROP SCHEMA IF EXISTS public CASCADE`);
  await db.execute(sql`DROP SCHEMA IF EXISTS drizzle CASCADE`);
  await db.execute(sql`CREATE SCHEMA public`);
  await runMigrations();
}

if (import.meta.url === `file://${process.argv[1]}`) {
  resetDatabase()
    .then(() => console.log('✔ database reset'))
    .catch((e) => {
      console.error(e);
      process.exitCode = 1;
    })
    .finally(() => closeDb());
}
