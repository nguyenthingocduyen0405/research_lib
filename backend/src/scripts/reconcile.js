import { reconcileStorageAndJobs } from '../services/workerService.js';
import { pool } from '../db/pool.js';

const staleMinutes = Number.parseInt(process.argv[2] || '15', 10);

reconcileStorageAndJobs({ staleMinutes: Number.isFinite(staleMinutes) ? staleMinutes : 15 })
  .then((report) => {
    console.log('Reconciliation complete:', JSON.stringify(report, null, 2));
    return pool.end();
  })
  .catch((err) => {
    console.error('Reconciliation failed:', err);
    process.exit(1);
  });
