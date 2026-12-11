import 'dotenv/config';
import { closeDb } from '../src/server/db/client';
import { seed, DEMO_ACCOUNTS, DEMO_TOKENS } from '../src/server/seed/seed';
import { resetDatabase } from './db-reset';

async function main() {
  if (process.env.APP_ENV === 'production') throw new Error('운영 환경에서 seed 실행 금지');
  if (process.argv.includes('--reset')) {
    await resetDatabase();
    console.log('✔ database reset');
  }
  const t = Date.now();
  await seed({ log: (m) => console.log('  ·', m) });
  console.log(`✔ SAMPLE seed complete (${((Date.now() - t) / 1000).toFixed(1)}s)`);
  console.log('\n데모 계정 (개발 전용, 비밀번호 = DEMO_PASSWORD):');
  for (const [k, v] of Object.entries(DEMO_ACCOUNTS)) console.log(`  ${k.padEnd(10)} ${v}`);
  console.log('\n데모 고객 예약 링크:');
  for (const t of DEMO_TOKENS) console.log(`  http://localhost:3000/b/${t}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
