import path from 'node:path';
import { pool, withTransaction } from '../db/pool.js';
import { env } from '../config/env.js';
import { computeSha256 } from '../utils/normalizers.js';
import { headPdfObject, getPdfBuffer, listAllObjects, deletePdfObject } from './storageService.js';
import { extractPdfContent } from './pdfService.js';
import { enrichPaperMetadata } from './enrichmentService.js';
import { classifyVenueRank } from '../utils/venueRanking.js';
import { syncPaperAuthors } from './paperService.js';
import { recordAudit } from './auditService.js';
import { getPaperQueue, enqueuePaperProcessing } from './queueService.js';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Core background worker job processor.
 * Enforces:
 * - Rule R5: Never marks paper READY unless MinIO object exists, SHA-256 matches, and PDF parses validly.
 * - Rule R7 & Scenario #6: Fully idempotent across retries and duplicate enqueues.
 * - Rule R9 & Scenario #4: Detects if paper was soft-deleted while processing and aborts cleanly.
 * - Rule R10: Strict state transitions PENDING -> PROCESSING -> READY | FAILED.
 */
export async function processPaperVersionJob({ paperId, paperVersionId, idempotencyKey }) {
  // Phase 1: Claim job inside transaction and verify state & deletion
  const claim = await withTransaction(async (client) => {
    const paperRes = await client.query(
      `SELECT id, owner_id, title, publication_year, venue, doi, arxiv_id, authors_text, keywords,
              processing_status, deleted_at, current_version_id
       FROM papers WHERE id = $1 FOR UPDATE`,
      [paperId]
    );
    const paper = paperRes.rows[0];
    if (!paper) {
      return { action: 'SKIP', reason: 'PAPER_NOT_FOUND' };
    }

    const verRes = await client.query(
      `SELECT pv.id, pv.paper_id, pv.version_number, pv.status, pv.file_id,
              pf.storage_key, pf.sha256, pf.size_bytes, pf.original_filename
       FROM paper_versions pv
       JOIN paper_files pf ON pf.id = pv.file_id
       WHERE pv.id = $1 AND pv.paper_id = $2
       FOR UPDATE OF pv`,
      [paperVersionId, paperId]
    );
    const version = verRes.rows[0];
    if (!version) {
      return { action: 'SKIP', reason: 'VERSION_NOT_FOUND' };
    }

    // Rule R7: Idempotency guard — already completed versions do not re-process or duplicate audit entries
    if (version.status === 'READY') {
      await client.query(
        `UPDATE processing_jobs SET status = 'COMPLETED', finished_at = COALESCE(finished_at, now()), updated_at = now()
         WHERE idempotency_key = $1 AND status <> 'COMPLETED'`,
        [idempotencyKey]
      );
      return { action: 'SKIP', reason: 'ALREADY_READY' };
    }

    // Scenario #4: Paper soft-deleted before processing began
    if (paper.deleted_at) {
      await client.query(`UPDATE paper_versions SET status = 'CANCELED' WHERE id = $1`, [version.id]);
      await client.query(
        `UPDATE processing_jobs
         SET status = 'CANCELED', finished_at = now(), updated_at = now(), last_error = 'Paper deleted before processing'
         WHERE idempotency_key = $1`,
        [idempotencyKey]
      );
      await recordAudit(
        {
          actorId: paper.owner_id,
          action: 'WORKER_CANCELED_DELETED_PAPER',
          targetType: 'paper',
          targetId: paper.id,
          reason: 'Paper was soft-deleted prior to worker claim.',
        },
        client
      );
      return { action: 'SKIP', reason: 'PAPER_DELETED' };
    }

    const jobRes = await client.query(
      `INSERT INTO processing_jobs (paper_id, paper_version_id, idempotency_key, bull_job_id, status, attempts, started_at)
       VALUES ($1, $2, $3, $3, 'PROCESSING', 1, now())
       ON CONFLICT (idempotency_key) DO UPDATE SET
         status = 'PROCESSING',
         attempts = processing_jobs.attempts + 1,
         started_at = now(),
         updated_at = now()
       RETURNING id, attempts, max_attempts`,
      [paperId, paperVersionId, idempotencyKey]
    );

    await client.query(`UPDATE paper_versions SET status = 'PROCESSING', error_message = NULL WHERE id = $1`, [
      version.id,
    ]);
    await client.query(
      `UPDATE papers SET processing_status = 'PROCESSING', processing_error = NULL, updated_at = now() WHERE id = $1`,
      [paperId]
    );

    return {
      action: 'PROCESS',
      paper,
      version,
      job: jobRes.rows[0],
    };
  });

  if (claim.action === 'SKIP') {
    return { status: 'SKIPPED', reason: claim.reason };
  }

  // Phase 2: Heavy I/O & PDF parsing outside DB transaction
  let extracted;
  try {
    // Optional deterministic delay for testing Scenario #4 (delete while processing)
    const testDelayMs = Number.parseInt(process.env.WORKER_TEST_DELAY_MS || '0', 10);
    if (testDelayMs > 0) {
      await sleep(testDelayMs);
    }

    // Rule R5: Explicitly verify file exists in MinIO before marking READY
    const head = await headPdfObject(claim.version.storage_key);
    if (!head.exists) {
      const err = new Error(`PDF object missing in storage: ${claim.version.storage_key}`);
      err.nonRetryable = true;
      throw err;
    }

    const buffer = await getPdfBuffer(claim.version.storage_key);
    const actualHash = computeSha256(buffer);
    if (actualHash !== claim.version.sha256) {
      const err = new Error('Stored PDF SHA-256 checksum mismatch.');
      err.nonRetryable = true;
      throw err;
    }

    extracted = await extractPdfContent(buffer);

    // Fault injection for Scenario #5/#6: simulate transient worker crash right before DB commit
    if (env.faultInject === 'FAIL_WORKER_ONCE' && claim.job.attempts === 1) {
      throw new Error('FAULT_INJECT: Simulated worker crash before DB commit on attempt 1.');
    }
    if (env.faultInject === 'FAIL_WORKER_ALWAYS') {
      const err = new Error('FAULT_INJECT: Simulated permanent worker failure.');
      err.nonRetryable = true;
      throw err;
    }
  } catch (err) {
    const isFinal = Boolean(err.nonRetryable) || claim.job.attempts >= claim.job.max_attempts;
    await withTransaction(async (client) => {
      await client.query(
        `UPDATE processing_jobs
         SET status = $1,
             last_error = $2,
             finished_at = CASE WHEN $1 = 'FAILED' THEN now() ELSE NULL END,
             updated_at = now()
         WHERE id = $3`,
        [isFinal ? 'FAILED' : 'QUEUED', err.message, claim.job.id]
      );
      if (isFinal) {
        await client.query(
          `UPDATE paper_versions SET status = 'FAILED', error_message = $1, processed_at = now() WHERE id = $2`,
          [err.message, claim.version.id]
        );
        await client.query(
          `UPDATE papers
           SET processing_status = 'FAILED', processing_error = $1, updated_at = now()
           WHERE id = $2 AND deleted_at IS NULL`,
          [err.message, paperId]
        );
        await recordAudit(
          {
            actorId: claim.paper.owner_id,
            action: 'PAPER_PROCESSING_FAILED',
            targetType: 'paper',
            targetId: paperId,
            afterState: { processingStatus: 'FAILED', attempts: claim.job.attempts },
            reason: err.message,
          },
          client
        );
      }
    });
    throw err;
  }

  // Phase 2b: Best-effort academic metrics & venue ranking enrichment (OpenAlex + CORE)
  // Runs outside DB transaction; network outages or rate limits NEVER fail PDF processing.
  let enrichment = null;
  try {
    const filenameTitleGuess = path
      .basename(claim.version.original_filename, path.extname(claim.version.original_filename))
      .replace(/[_-]+/g, ' ')
      .trim();
    const lookupTitle =
      extracted.extractedMeta.title &&
      (claim.paper.title === filenameTitleGuess || claim.paper.title === 'Untitled Paper')
        ? extracted.extractedMeta.title
        : claim.paper.title;

    enrichment = await enrichPaperMetadata({
      title: lookupTitle,
      doi: claim.paper.doi,
      arxivId: claim.paper.arxiv_id,
      venue: claim.paper.venue,
      fullText: extracted.fullText,
    });
  } catch {
    enrichment = null;
  }

  // Phase 3: Atomically commit verified PDF state & full-text index
  const outcome = await withTransaction(async (client) => {
    const paperRes = await client.query(
      `SELECT id, owner_id, title, publication_year, venue, doi, normalized_doi,
              arxiv_id, normalized_arxiv_id, authors_text, keywords,
              citation_count, venue_if_2yr, venue_rank, openalex_id, metrics_source,
              deleted_at, current_version_id
       FROM papers WHERE id = $1 FOR UPDATE`,
      [paperId]
    );
    const paper = paperRes.rows[0];
    if (!paper) return { status: 'SKIPPED', reason: 'PAPER_REMOVED' };

    const verRes = await client.query(
      `SELECT id, status FROM paper_versions WHERE id = $1 FOR UPDATE`,
      [paperVersionId]
    );
    if (!verRes.rows[0] || verRes.rows[0].status === 'READY') {
      return { status: 'SKIPPED', reason: 'ALREADY_READY' };
    }

    // Scenario #4: User soft-deleted the paper while worker was extracting PDF content!
    if (paper.deleted_at) {
      await client.query(`UPDATE paper_versions SET status = 'CANCELED' WHERE id = $1`, [paperVersionId]);
      await client.query(
        `UPDATE processing_jobs
         SET status = 'CANCELED', finished_at = now(), updated_at = now(),
             last_error = 'Paper was soft-deleted during PDF processing'
         WHERE id = $1`,
        [claim.job.id]
      );
      await recordAudit(
        {
          actorId: paper.owner_id,
          action: 'WORKER_ABORTED_SOFT_DELETED_PAPER',
          targetType: 'paper',
          targetId: paperId,
          reason: 'Paper deleted mid-processing; refused to promote to READY.',
        },
        client
      );
      return { status: 'CANCELED', reason: 'DELETED_DURING_PROCESSING' };
    }

    // Mark file verified in storage (Rule R5)
    await client.query(
      `UPDATE paper_files
       SET storage_verified = TRUE, page_count = $1, upload_state = 'STORED'
       WHERE id = $2`,
      [extracted.pageCount, claim.version.file_id]
    );

    await client.query(
      `UPDATE paper_versions
       SET status = 'READY',
           extracted_text = $1,
           extracted_meta = $2::jsonb,
           error_message = NULL,
           processed_at = now()
       WHERE id = $3`,
      [extracted.fullText, JSON.stringify(extracted.extractedMeta), paperVersionId]
    );

    // Carefully merge real extracted PDF metadata & OpenAlex metrics ONLY where fields were empty / filename-derived
    const filenameTitle = path
      .basename(claim.version.original_filename, path.extname(claim.version.original_filename))
      .replace(/[_-]+/g, ' ')
      .trim();
    const isFilenameDerivedTitle = paper.title === filenameTitle || paper.title === 'Untitled Paper';
    const candidateTitle = extracted.extractedMeta.title || enrichment?.resolvedTitle || null;
    const nextTitle = isFilenameDerivedTitle && candidateTitle ? candidateTitle : paper.title;

    const nextYear =
      paper.publication_year ??
      enrichment?.resolvedYear ??
      extracted.extractedMeta.publicationYear ??
      null;

    const existingVenue = String(paper.venue || '').trim();
    const shouldUpgradeVenue = !existingVenue || /\b(arxiv|preprint)\b/i.test(existingVenue);
    const nextVenue =
      shouldUpgradeVenue && enrichment?.resolvedVenue ? enrichment.resolvedVenue : existingVenue;

    const nextVenueRank =
      enrichment?.venueRank || classifyVenueRank(nextVenue) || paper.venue_rank || null;
    const nextCitationCount =
      enrichment?.citationCount !== null && enrichment?.citationCount !== undefined
        ? enrichment.citationCount
        : paper.citation_count;
    const nextVenueIf2yr =
      enrichment?.venueIf2yr !== null && enrichment?.venueIf2yr !== undefined
        ? enrichment.venueIf2yr
        : paper.venue_if_2yr;
    const nextOpenAlexId = enrichment?.openalexId || paper.openalex_id || null;
    const nextMetricsSource = enrichment?.metricsSource || (nextVenueRank ? paper.metrics_source || 'core' : paper.metrics_source);
    const hasMetricsUpdate = Boolean(
      enrichment && (enrichment.matchedOpenAlex || enrichment.venueRank)
    );

    // Safely fill missing DOI / arXiv ID only if it does not collide with another active paper of this user (Rule R1)
    let nextDoi = paper.doi;
    let nextNormDoi = paper.normalized_doi;
    if (!nextNormDoi && enrichment?.resolvedDoi) {
      const dupDoi = await client.query(
        `SELECT 1 FROM papers
         WHERE owner_id = $1 AND deleted_at IS NULL AND normalized_doi = $2 AND id <> $3`,
        [paper.owner_id, enrichment.resolvedDoi, paperId]
      );
      if (dupDoi.rowCount === 0) {
        nextDoi = enrichment.resolvedDoi;
        nextNormDoi = enrichment.resolvedDoi;
      }
    }

    let nextArxiv = paper.arxiv_id;
    let nextNormArxiv = paper.normalized_arxiv_id;
    if (!nextNormArxiv && enrichment?.resolvedArxivId) {
      const dupArxiv = await client.query(
        `SELECT 1 FROM papers
         WHERE owner_id = $1 AND deleted_at IS NULL AND normalized_arxiv_id = $2 AND id <> $3`,
        [paper.owner_id, enrichment.resolvedArxivId, paperId]
      );
      if (dupArxiv.rowCount === 0) {
        nextArxiv = enrichment.resolvedArxivId;
        nextNormArxiv = enrichment.resolvedArxivId;
      }
    }

    const nextKeywords =
      paper.keywords && paper.keywords.length > 0
        ? paper.keywords
        : extracted.extractedMeta.keywords || [];

    // Update paper: triggers trg_papers_search_vector automatically for PostgreSQL FTS!
    await client.query(
      `UPDATE papers
       SET title = $1,
           publication_year = $2,
           venue = $3,
           doi = $4,
           normalized_doi = $5,
           arxiv_id = $6,
           normalized_arxiv_id = $7,
           keywords = $8,
           full_text = $9,
           file_sha256 = $10,
           current_version_id = $11,
           pdf_verified = TRUE,
           processing_status = 'READY',
           processing_error = NULL,
           citation_count = $12,
           venue_if_2yr = $13,
           venue_rank = $14,
           openalex_id = $15,
           metrics_source = $16,
           metrics_updated_at = CASE WHEN $17 THEN now() ELSE metrics_updated_at END,
           updated_at = now()
       WHERE id = $18`,
      [
        nextTitle,
        nextYear,
        nextVenue,
        nextDoi,
        nextNormDoi,
        nextArxiv,
        nextNormArxiv,
        nextKeywords,
        extracted.fullText,
        claim.version.sha256,
        paperVersionId,
        nextCitationCount,
        nextVenueIf2yr,
        nextVenueRank,
        nextOpenAlexId,
        nextMetricsSource,
        hasMetricsUpdate,
        paperId,
      ]
    );

    const candidateAuthors =
      extracted.extractedMeta.authors?.length > 0
        ? extracted.extractedMeta.authors
        : enrichment?.resolvedAuthors || [];
    if (!paper.authors_text && candidateAuthors.length > 0) {
      await syncPaperAuthors(client, paperId, candidateAuthors);
    }

    await client.query(
      `UPDATE reading_progress
       SET total_pages = $1, updated_at = now()
       WHERE paper_id = $2`,
      [extracted.pageCount || null, paperId]
    );

    await client.query(
      `UPDATE processing_jobs
       SET status = 'COMPLETED', last_error = NULL, finished_at = now(), updated_at = now()
       WHERE id = $1`,
      [claim.job.id]
    );

    await recordAudit(
      {
        actorId: paper.owner_id,
        action: 'PAPER_PROCESSED_READY',
        targetType: 'paper',
        targetId: paperId,
        afterState: {
          versionId: paperVersionId,
          pageCount: extracted.pageCount,
          extractedTextLength: extracted.fullText.length,
        },
      },
      client
    );

    return {
      status: 'READY',
      paperId,
      paperVersionId,
      pageCount: extracted.pageCount,
    };
  });

  return outcome;
}

/**
 * Transactional Outbox Relay:
 * Recovers jobs where PostgreSQL committed `PENDING` + `processing_jobs(status='QUEUED')`,
 * but the API process crashed or Redis was unreachable before `enqueuePaperProcessing()` succeeded.
 */
export async function relayPendingOutboxJobs({ minAgeSeconds = 30 } = {}) {
  const res = await pool.query(
    `SELECT pj.id, pj.paper_id, pj.paper_version_id, pj.idempotency_key
     FROM processing_jobs pj
     JOIN papers p ON p.id = pj.paper_id
     WHERE pj.status = 'QUEUED'
       AND p.deleted_at IS NULL
       AND p.processing_status = 'PENDING'
       AND pj.updated_at <= now() - ($1::int * interval '1 second')
     ORDER BY pj.created_at ASC
     LIMIT 100`,
    [minAgeSeconds]
  );

  const queue = getPaperQueue();
  let relayed = 0;

  for (const row of res.rows) {
    const existing = await queue.getJob(row.idempotency_key);
    if (!existing) {
      await enqueuePaperProcessing({
        paperId: Number(row.paper_id),
        paperVersionId: Number(row.paper_version_id),
        idempotencyKey: row.idempotency_key,
      });
      relayed += 1;
    }
  }
  return relayed;
}

/**
 * Reconciliation Service (PostgreSQL <-> MinIO <-> Redis consistency recovery):
 * 0) Transactional Outbox Relay: re-enqueues DB `QUEUED`/`PENDING` jobs missing from Redis BullMQ.
 * 1) Finds stale UPLOADING papers/files older than staleMinutes (e.g. from hard API crash after MinIO write)
 *    and deletes both orphaned MinIO objects and abandoned UPLOADING rows.
 * 2) Marks stalled PROCESSING jobs older than threshold as FAILED so users can retry.
 * 3) Finds unreferenced objects in MinIO not tracked by any active paper_files row and deletes them.
 * 4) Recomputes every user's storage_quotas.used_bytes from authoritative paper_files rows.
 */
export async function reconcileStorageAndJobs({
  staleMinutes = 15,
  outboxDelaySeconds = 30,
  actorId = null,
} = {}) {
  const report = {
    outboxJobsRelayed: 0,
    staleUploadsCleaned: 0,
    orphanObjectsDeleted: 0,
    staleJobsMarkedFailed: 0,
    quotasRecalculated: 0,
  };

  // 0. Transactional Outbox Relay for DB-committed PENDING jobs missing in Redis
  report.outboxJobsRelayed = await relayPendingOutboxJobs({ minAgeSeconds: outboxDelaySeconds });

  // 1. Clean up abandoned UPLOADING files older than threshold
  const staleRes = await pool.query(
    `SELECT pf.id AS file_id, pf.storage_key, pv.paper_id, pv.id AS version_id, p.processing_status
     FROM paper_files pf
     LEFT JOIN paper_versions pv ON pv.file_id = pf.id
     LEFT JOIN papers p ON p.id = pv.paper_id
     WHERE pf.upload_state = 'RESERVED'
       AND pf.created_at <= now() - ($1::int * interval '1 minute')`,
    [staleMinutes]
  );

  for (const row of staleRes.rows) {
    await deletePdfObject(row.storage_key).catch(() => {});
    await withTransaction(async (client) => {
      if (row.paper_id && row.processing_status === 'UPLOADING') {
        await client.query(`DELETE FROM papers WHERE id = $1 AND processing_status = 'UPLOADING'`, [
          row.paper_id,
        ]);
      } else if (row.version_id) {
        await client.query(`DELETE FROM paper_versions WHERE id = $1 AND status = 'UPLOADING'`, [
          row.version_id,
        ]);
      }
      await client.query(`DELETE FROM paper_files WHERE id = $1`, [row.file_id]);
    });
    report.staleUploadsCleaned += 1;
  }

  // 2. Mark stalled PROCESSING jobs older than threshold as FAILED so users can retry
  const stalledJobs = await withTransaction(async (client) => {
    const res = await client.query(
      `UPDATE processing_jobs
       SET status = 'FAILED', last_error = 'Worker timeout detected by reconciler',
           finished_at = now(), updated_at = now()
       WHERE status = 'PROCESSING'
         AND started_at <= now() - ($1::int * interval '1 minute')
       RETURNING paper_id, paper_version_id`,
      [staleMinutes]
    );
    for (const r of res.rows) {
      await client.query(
        `UPDATE paper_versions SET status = 'FAILED', error_message = 'Worker timeout' WHERE id = $1 AND status = 'PROCESSING'`,
        [r.paper_version_id]
      );
      await client.query(
        `UPDATE papers SET processing_status = 'FAILED', processing_error = 'Worker timeout', updated_at = now()
         WHERE id = $1 AND processing_status = 'PROCESSING'`,
        [r.paper_id]
      );
    }
    return res.rowCount;
  });
  report.staleJobsMarkedFailed = stalledJobs;

  // 3. Delete MinIO objects not referenced by any paper_files row (grace period = staleMinutes)
  const [minioObjects, dbKeysRes] = await Promise.all([
    listAllObjects('users/'),
    pool.query(`SELECT storage_key FROM paper_files WHERE upload_state <> 'DELETED'`),
  ]);
  const knownKeys = new Set(dbKeysRes.rows.map((r) => r.storage_key));
  const cutoff = Date.now() - staleMinutes * 60 * 1000;

  for (const obj of minioObjects) {
    const modifiedMs = obj.lastModified ? new Date(obj.lastModified).getTime() : 0;
    if (!knownKeys.has(obj.key) && modifiedMs <= cutoff) {
      await deletePdfObject(obj.key);
      report.orphanObjectsDeleted += 1;
    }
  }

  // 4. Recompute storage_quotas.used_bytes accurately from paper_files
  const quotaRes = await withTransaction(async (client) => {
    const res = await client.query(
      `UPDATE storage_quotas q
       SET used_bytes = LEAST(
             q.quota_bytes,
             COALESCE((
               SELECT SUM(pf.size_bytes)
               FROM paper_files pf
               WHERE pf.owner_id = q.user_id AND pf.upload_state IN ('RESERVED', 'STORED')
             ), 0)
           ),
           updated_at = now()
       WHERE used_bytes <> COALESCE((
         SELECT SUM(pf.size_bytes)
         FROM paper_files pf
         WHERE pf.owner_id = q.user_id AND pf.upload_state IN ('RESERVED', 'STORED')
       ), 0)
       RETURNING user_id`
    );

    await recordAudit(
      {
        actorId,
        action: 'SYSTEM_RECONCILIATION_RUN',
        targetType: 'system',
        afterState: { ...report, quotasRecalculated: res.rowCount },
      },
      client
    );
    return res.rowCount;
  });
  report.quotasRecalculated = quotaRes;

  return report;
}
