import 'dotenv/config';
import { closeDb } from '../src/server/db/client';
import { runAllJobs } from '../src/server/modules/jobs/jobs.service';

runAllJobs()
  .then((r) => console.log('jobs', r))
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
