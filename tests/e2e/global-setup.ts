import { execSync } from 'node:child_process';
import 'dotenv/config';

export default function globalSetup() {
  const db = process.env.TEST_DATABASE_URL ?? 'postgres://bigslot:bigslot@localhost:5432/bigslot_test';
  execSync('npx tsx scripts/seed.ts --reset', { stdio: 'inherit', env: { ...process.env, DATABASE_URL: db, APP_ENV: 'development' } });
}
