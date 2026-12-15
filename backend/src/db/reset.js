import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from './pool.js';
import { runMigrations } from './migrate.js';
import { seedDatabase } from './seed.js';
import { getPaperQueue, closeQueueResources } from '../services/queueService.js';

export async function dropAllTables() {
  await pool.query(`
    DROP TABLE IF EXISTS
      llm_usage_logs,
      paper_summaries,
      audit_logs,
      processing_jobs,
      paper_relations,
      research_notes,
      reading_history,
      reading_progress,
      paper_tags,
      tags,
      collection_papers,
      collections,
      paper_versions,
      paper_files,
      paper_authors,
      authors,
      papers,
      storage_quotas,
      users
    CASCADE;
    DROP FUNCTION IF EXISTS update_paper_search_vector() CASCADE;
  `);
}

export async function resetDatabase({ withSeed = true } = {}) {
  try {
    const queue = getPaperQueue();
    await queue.obliterate({ force: true });
  } catch {
    // Redis may not be running in offline unit-only contexts
  }
  await dropAllTables();
  await runMigrations();
  if (withSeed) {
    await seedDatabase();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const withSeed = !process.argv.includes('--no-seed');
  resetDatabase({ withSeed })
    .then(async () => {
      console.log(`Database reset complete (seed=${withSeed}).`);
      await closeQueueResources().catch(() => {});
      return pool.end();
    })
    .catch((err) => {
      console.error('Database reset failed:', err);
      process.exit(1);
    });
}
