import 'dotenv/config';

/** 테스트 DB 를 초기화(migrate)하고 SAMPLE seed 를 1회 적재한다 */
export default async function setup() {
  process.env.APP_ENV = 'test';
  if (!process.env.TEST_DATABASE_URL) throw new Error('TEST_DATABASE_URL 이 필요합니다');
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  if (process.env.SKIP_DB_SETUP === '1') return;
  const { resetDatabase } = await import('../scripts/db-reset');
  const { seed } = await import('../src/server/seed/seed');
  const { closeDb } = await import('../src/server/db/client');
  await resetDatabase();
  await seed();
  await closeDb();
}
