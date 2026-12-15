import crypto from 'node:crypto';
import path from 'node:path';
import { pool, withTransaction } from '../db/pool.js';
import { env } from '../config/env.js';
import { Errors } from '../utils/errors.js';
import {
  computeSha256,
  normalizeDoi,
  normalizeArxivId,
  normalizeAuthorName,
  validatePdfBuffer,
  parsePositiveInt,
  parseKeywords,
  parseAuthors,
  sanitizeFilename,
  generateBibtex,
  generateRis,
} from '../utils/normalizers.js';
import { assertProcessingTransition } from '../utils/stateMachine.js';
import {
  uploadPdfObject,
  deletePdfObject,
  getPdfStream,
  headPdfObject,
} from './storageService.js';
import { enqueuePaperProcessing } from './queueService.js';
import { lookupCrossrefByDoi, lookupArxivById } from './metadataLookupService.js';
import { enrichPaperMetadata } from './enrichmentService.js';
import { classifyVenueRank } from '../utils/venueRanking.js';
import { recordAudit } from './auditService.js';

export async function syncPaperAuthors(client, paperId, authorNames) {
  const cleaned = parseAuthors(authorNames);
  await client.query(`DELETE FROM paper_authors WHERE paper_id = $1`, [paperId]);

  const uniqueOrdered = [];
  const seen = new Set();
  for (const name of cleaned) {
    const norm = normalizeAuthorName(name);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    uniqueOrdered.push({ name, norm });
  }

  for (let i = 0; i < uniqueOrdered.length; i += 1) {
    const { name, norm } = uniqueOrdered[i];
    const authorRes = await client.query(
      `INSERT INTO authors (name, normalized_name)
       VALUES ($1, $2)
       ON CONFLICT (normalized_name) DO UPDATE SET name = authors.name
       RETURNING id`,
      [name, norm]
    );
    await client.query(
      `INSERT INTO paper_authors (paper_id, author_id, position)
       VALUES ($1, $2, $3)
       ON CONFLICT (paper_id, author_id) DO UPDATE SET position = EXCLUDED.position`,
      [paperId, authorRes.rows[0].id, i]
    );
  }

  const authorsText = uniqueOrdered.map((a) => a.name).join(', ');
  await client.query(`UPDATE papers SET authors_text = $1 WHERE id = $2`, [authorsText, paperId]);
  return uniqueOrdered.map((a) => a.name);
}

function mapUniqueViolationToError(err) {
  const constraint = err?.constraint || '';
  if (constraint.includes('doi')) {
    return Errors.duplicatePaper('A paper with this DOI already exists in your library.');
  }
  if (constraint.includes('arxiv')) {
    return Errors.duplicatePaper('A paper with this arXiv ID already exists in your library.');
  }
  if (constraint.includes('sha256')) {
    return Errors.duplicatePaper('An identical PDF file already exists in your library.');
  }
  return Errors.duplicatePaper();
}

function serializePaperSummary(row) {
  return {
    id: Number(row.id),
    ownerId: Number(row.owner_id),
    title: row.title,
    abstract: row.abstract,
    publicationYear: row.publication_year,
    venue: row.venue,
    doi: row.doi,
    arxivId: row.arxiv_id,
    keywords: row.keywords || [],
    sourceUrl: row.source_url,
    authorsText: row.authors_text,
    authors: row.authors_text
      ? row.authors_text.split(',').map((s) => s.trim()).filter(Boolean)
      : [],
    isFavorite: row.is_favorite,
    processingStatus: row.processing_status,
    processingError: row.processing_error,
    pdfVerified: row.pdf_verified,
    currentVersionId: row.current_version_id ? Number(row.current_version_id) : null,
    fileSha256: row.file_sha256,
    version: Number(row.version),
    deletedAt: row.deleted_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    reading: {
      status: row.reading_status || 'UNREAD',
      currentPage: row.current_page ? Number(row.current_page) : 1,
      totalPages: row.total_pages !== null && row.total_pages !== undefined ? Number(row.total_pages) : null,
      progressPercent: row.progress_percent ? Number(row.progress_percent) : 0,
      lastReadAt: row.last_read_at || null,
      completedAt: row.completed_at || null,
    },
    collections: row.collections || [],
    tags: row.tags || [],
    noteCount: Number(row.note_count || 0),
    fileSizeBytes: row.file_size_bytes ? Number(row.file_size_bytes) : null,
    pageCount: row.page_count !== null && row.page_count !== undefined ? Number(row.page_count) : null,
    citationCount:
      row.citation_count !== null && row.citation_count !== undefined ? Number(row.citation_count) : null,
    venueIf2yr:
      row.venue_if_2yr !== null && row.venue_if_2yr !== undefined ? Number(row.venue_if_2yr) : null,
    venueRank: row.venue_rank || null,
    openalexId: row.openalex_id || null,
    metricsSource: row.metrics_source || null,
    metricsUpdatedAt: row.metrics_updated_at || null,
  };
}

/**
 * Fetch complete paper detail including versions, collections, tags, reading progress, notes count.
 * Enforces Rule R2 (strict resource ownership).
 */
export async function getPaperById(actor, paperId, { includeDeleted = false } = {}) {
  const pid = Number(paperId);
  if (!Number.isFinite(pid)) throw Errors.validation('Invalid paper ID.');

  const paperRes = await pool.query(
    `SELECT p.*,
            COALESCE(rp.status, 'UNREAD') AS reading_status,
            COALESCE(rp.current_page, 1) AS current_page,
            rp.total_pages,
            COALESCE(rp.progress_percent, 0) AS progress_percent,
            rp.last_read_at,
            rp.completed_at,
            pf.size_bytes AS file_size_bytes,
            pf.page_count AS page_count,
            pf.original_filename AS file_name
     FROM papers p
     LEFT JOIN reading_progress rp ON rp.paper_id = p.id
     LEFT JOIN paper_versions pv ON pv.id = p.current_version_id
     LEFT JOIN paper_files pf ON pf.id = pv.file_id
     WHERE p.id = $1`,
    [pid]
  );

  const row = paperRes.rows[0];
  if (!row) throw Errors.notFound('Paper not found.');
  if (Number(row.owner_id) !== actor.id) {
    throw Errors.forbidden('You do not have permission to access this paper.');
  }
  if (!includeDeleted && row.deleted_at) {
    throw Errors.notFound('Paper is in trash. Restore it to access normal details.');
  }

  const [authorsRes, collectionsRes, tagsRes, versionsRes, notesCountRes] = await Promise.all([
    pool.query(
      `SELECT a.name FROM paper_authors pa
       JOIN authors a ON a.id = pa.author_id
       WHERE pa.paper_id = $1 ORDER BY pa.position ASC`,
      [pid]
    ),
    pool.query(
      `SELECT c.id, c.name, c.color, c.parent_id
       FROM collection_papers cp
       JOIN collections c ON c.id = cp.collection_id
       WHERE cp.paper_id = $1
       ORDER BY lower(c.name) ASC`,
      [pid]
    ),
    pool.query(
      `SELECT t.id, t.name, t.color
       FROM paper_tags pt
       JOIN tags t ON t.id = pt.tag_id
       WHERE pt.paper_id = $1
       ORDER BY lower(t.name) ASC`,
      [pid]
    ),
    pool.query(
      `SELECT pv.id, pv.version_number, pv.status, pv.change_note, pv.extracted_meta,
              pv.error_message, pv.created_at, pv.processed_at,
              pf.id AS file_id, pf.original_filename, pf.size_bytes, pf.sha256,
              pf.page_count, pf.storage_verified, pf.upload_state
       FROM paper_versions pv
       JOIN paper_files pf ON pf.id = pv.file_id
       WHERE pv.paper_id = $1
       ORDER BY pv.version_number DESC`,
      [pid]
    ),
    pool.query(`SELECT COUNT(*)::int AS cnt FROM research_notes WHERE paper_id = $1`, [pid]),
  ]);

  const base = serializePaperSummary({
    ...row,
    note_count: notesCountRes.rows[0].cnt,
  });

  return {
    ...base,
    authors: authorsRes.rows.map((a) => a.name),
    originalFilename: row.file_name || null,
    hasPdf: versionsRes.rows.length > 0,
    collections: collectionsRes.rows.map((c) => ({
      id: Number(c.id),
      name: c.name,
      color: c.color,
      parentId: c.parent_id ? Number(c.parent_id) : null,
    })),
    tags: tagsRes.rows.map((t) => ({
      id: Number(t.id),
      name: t.name,
      color: t.color,
    })),
    versions: versionsRes.rows.map((v) => ({
      id: Number(v.id),
      versionNumber: Number(v.version_number),
      status: v.status,
      changeNote: v.change_note,
      extractedMeta: v.extracted_meta,
      errorMessage: v.error_message,
      createdAt: v.created_at,
      processedAt: v.processed_at,
      file: {
        id: Number(v.file_id),
        originalFilename: v.original_filename,
        sizeBytes: Number(v.size_bytes),
        sha256: v.sha256,
        pageCount: v.page_count,
        storageVerified: v.storage_verified,
        uploadState: v.upload_state,
      },
    })),
  };
}

/**
 * List & search active papers for the authenticated user.
 * Enforces Rule R2 (owner_id = actor.id) and Rule R9 (deleted_at IS NULL).
 * Uses PostgreSQL Full-Text Search (tsvector + GIN index) plus ILIKE fallback.
 */
export async function listPapers(actor, query = {}) {
  const page = parsePositiveInt(query.page, 1, { min: 1, max: 10000 });
  const limit = parsePositiveInt(query.limit, 20, { min: 1, max: 100 });
  const offset = (page - 1) * limit;

  const conditions = ['p.owner_id = $1', 'p.deleted_at IS NULL'];
  const params = [actor.id];
  let idx = 2;

  const search = String(query.search || query.q || '').trim();
  let searchRankExpr = '0';
  if (search) {
    conditions.push(
      `(p.search_vector @@ websearch_to_tsquery('english', $${idx})
        OR p.search_vector @@ websearch_to_tsquery('simple', $${idx})
        OR p.title ILIKE $${idx + 1}
        OR p.authors_text ILIKE $${idx + 1}
        OR p.venue ILIKE $${idx + 1}
        OR p.abstract ILIKE $${idx + 1})`
    );
    searchRankExpr = `(ts_rank(p.search_vector, websearch_to_tsquery('english', $${idx})) + ts_rank(p.search_vector, websearch_to_tsquery('simple', $${idx})))`;
    params.push(search, `%${search}%`);
    idx += 2;
  }

  if (query.year !== undefined && query.year !== '') {
    const year = Number.parseInt(query.year, 10);
    if (Number.isFinite(year)) {
      conditions.push(`p.publication_year = $${idx}`);
      params.push(year);
      idx += 1;
    }
  }

  if (query.venue) {
    conditions.push(`p.venue ILIKE $${idx}`);
    params.push(`%${String(query.venue).trim()}%`);
    idx += 1;
  }

  if (query.venueRank) {
    const vr = String(query.venueRank).trim().toUpperCase();
    if (['A*', 'A', 'B', 'C'].includes(vr)) {
      conditions.push(`p.venue_rank = $${idx}`);
      params.push(vr);
      idx += 1;
    } else if (vr === 'UNRANKED') {
      conditions.push(`p.venue_rank IS NULL`);
    }
  }

  if (query.collectionId) {
    const cid = Number.parseInt(query.collectionId, 10);
    if (Number.isFinite(cid)) {
      // Include sub-collections recursively when filtering by a parent collection
      conditions.push(
        `EXISTS (
           WITH RECURSIVE subcols AS (
             SELECT id FROM collections WHERE id = $${idx} AND owner_id = $1
             UNION ALL
             SELECT c.id FROM collections c JOIN subcols s ON c.parent_id = s.id
           )
           SELECT 1 FROM collection_papers cp
           JOIN subcols sc ON sc.id = cp.collection_id
           WHERE cp.paper_id = p.id
         )`
      );
      params.push(cid);
      idx += 1;
    }
  }

  if (query.tagId) {
    const tid = Number.parseInt(query.tagId, 10);
    if (Number.isFinite(tid)) {
      conditions.push(
        `EXISTS (SELECT 1 FROM paper_tags pt WHERE pt.paper_id = p.id AND pt.tag_id = $${idx})`
      );
      params.push(tid);
      idx += 1;
    }
  }

  if (query.readingStatus) {
    const rs = String(query.readingStatus).toUpperCase();
    if (['UNREAD', 'READING', 'COMPLETED'].includes(rs)) {
      conditions.push(`COALESCE(rp.status, 'UNREAD') = $${idx}`);
      params.push(rs);
      idx += 1;
    }
  }

  if (query.processingStatus) {
    const ps = String(query.processingStatus).toUpperCase();
    if (['METADATA_ONLY', 'UPLOADING', 'PENDING', 'PROCESSING', 'READY', 'FAILED'].includes(ps)) {
      conditions.push(`p.processing_status = $${idx}`);
      params.push(ps);
      idx += 1;
    }
  }

  if (query.favorite === 'true' || query.favorite === true) {
    conditions.push(`p.is_favorite = TRUE`);
  }

  const sortMap = {
    newest: 'p.created_at DESC, p.id DESC',
    oldest: 'p.created_at ASC, p.id ASC',
    updated: 'p.updated_at DESC, p.id DESC',
    year_desc: 'p.publication_year DESC NULLS LAST, p.created_at DESC',
    year_asc: 'p.publication_year ASC NULLS LAST, p.created_at DESC',
    title_asc: 'lower(p.title) ASC, p.id ASC',
    title_desc: 'lower(p.title) DESC, p.id DESC',
    relevance: search ? `${searchRankExpr} DESC, p.updated_at DESC` : 'p.updated_at DESC, p.id DESC',
    last_read: 'rp.last_read_at DESC NULLS LAST, p.updated_at DESC',
    citations_desc: 'p.citation_count DESC NULLS LAST, p.updated_at DESC, p.id DESC',
    impact_desc: 'p.venue_if_2yr DESC NULLS LAST, p.citation_count DESC NULLS LAST, p.id DESC',
    rank_desc:
      "CASE p.venue_rank WHEN 'A*' THEN 4 WHEN 'A' THEN 3 WHEN 'B' THEN 2 WHEN 'C' THEN 1 ELSE 0 END DESC, p.citation_count DESC NULLS LAST, p.id DESC",
  };
  const sortKey = sortMap[query.sort] ? query.sort : search ? 'relevance' : 'newest';
  const orderBy = sortMap[sortKey];
  const whereClause = conditions.join(' AND ');

  const countQuery = `
    SELECT COUNT(*)::int AS total
    FROM papers p
    LEFT JOIN reading_progress rp ON rp.paper_id = p.id
    WHERE ${whereClause}
  `;

  const listQuery = `
    SELECT p.*,
           COALESCE(rp.status, 'UNREAD') AS reading_status,
           COALESCE(rp.current_page, 1) AS current_page,
           rp.total_pages,
           COALESCE(rp.progress_percent, 0) AS progress_percent,
           rp.last_read_at,
           rp.completed_at,
           pf.size_bytes AS file_size_bytes,
           pf.page_count AS page_count,
           (SELECT COUNT(*)::int FROM research_notes rn WHERE rn.paper_id = p.id) AS note_count,
           COALESCE((
             SELECT json_agg(json_build_object('id', c.id, 'name', c.name, 'color', c.color) ORDER BY lower(c.name))
             FROM collection_papers cp
             JOIN collections c ON c.id = cp.collection_id
             WHERE cp.paper_id = p.id
           ), '[]'::json) AS collections,
           COALESCE((
             SELECT json_agg(json_build_object('id', t.id, 'name', t.name, 'color', t.color) ORDER BY lower(t.name))
             FROM paper_tags pt
             JOIN tags t ON t.id = pt.tag_id
             WHERE pt.paper_id = p.id
           ), '[]'::json) AS tags
    FROM papers p
    LEFT JOIN reading_progress rp ON rp.paper_id = p.id
    LEFT JOIN paper_versions pv ON pv.id = p.current_version_id
    LEFT JOIN paper_files pf ON pf.id = pv.file_id
    WHERE ${whereClause}
    ORDER BY ${orderBy}
    LIMIT $${idx} OFFSET $${idx + 1}
  `;

  const [countRes, listRes] = await Promise.all([
    pool.query(countQuery, params),
    pool.query(listQuery, [...params, limit, offset]),
  ]);

  const total = countRes.rows[0].total;
  return {
    items: listRes.rows.map(serializePaperSummary),
    meta: {
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      sort: sortKey,
    },
  };
}

export async function listTrash(actor, query = {}) {
  const page = parsePositiveInt(query.page, 1, { min: 1, max: 1000 });
  const limit = parsePositiveInt(query.limit, 20, { min: 1, max: 100 });
  const offset = (page - 1) * limit;

  const [countRes, listRes] = await Promise.all([
    pool.query(
      `SELECT COUNT(*)::int AS total FROM papers WHERE owner_id = $1 AND deleted_at IS NOT NULL`,
      [actor.id]
    ),
    pool.query(
      `SELECT p.*,
              COALESCE(rp.status, 'UNREAD') AS reading_status,
              COALESCE(rp.progress_percent, 0) AS progress_percent,
              pf.size_bytes AS file_size_bytes,
              pf.page_count AS page_count
       FROM papers p
       LEFT JOIN reading_progress rp ON rp.paper_id = p.id
       LEFT JOIN paper_versions pv ON pv.id = p.current_version_id
       LEFT JOIN paper_files pf ON pf.id = pv.file_id
       WHERE p.owner_id = $1 AND p.deleted_at IS NOT NULL
       ORDER BY p.deleted_at DESC
       LIMIT $2 OFFSET $3`,
      [actor.id, limit, offset]
    ),
  ]);

  const total = countRes.rows[0].total;
  return {
    items: listRes.rows.map(serializePaperSummary),
    meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
  };
}

/**
 * Rules R1, R3, R4, R5, R7, R10 & Concurrency Scenarios #1, #2, #5:
 * Two-Phase State + Row-Level Quota Lock + MinIO Upload + Compensation.
 */
export async function uploadPaperPdf(actor, file, metadata = {}) {
  if (!file || !file.buffer) {
    throw Errors.validation('A PDF file is required.');
  }
  if (file.size > env.maxFileSizeBytes) {
    throw Errors.fileTooLarge(env.maxFileSizeBytes);
  }

  // Rule R4: Validate PDF magic bytes & EOF structure synchronously before reserving quota or writing storage
  const pdfCheck = validatePdfBuffer(file.buffer);
  if (!pdfCheck.valid) {
    throw Errors.invalidPdf(pdfCheck.reason);
  }

  const sha256 = computeSha256(file.buffer);
  const originalFilename = sanitizeFilename(file.originalname || 'paper.pdf');
  const fallbackTitle = path.basename(originalFilename, path.extname(originalFilename)).replace(/[_-]+/g, ' ').trim() || 'Untitled Paper';
  const title = String(metadata.title || '').trim() || fallbackTitle;
  const normalizedDoi = normalizeDoi(metadata.doi);
  const normalizedArxiv = normalizeArxivId(metadata.arxivId);
  const publicationYear = metadata.publicationYear ? Number.parseInt(metadata.publicationYear, 10) : null;
  const keywords = parseKeywords(metadata.keywords);
  const authors = parseAuthors(metadata.authors);
  const collectionId = metadata.collectionId ? Number.parseInt(metadata.collectionId, 10) : null;

  let phase1;
  try {
    // Phase 1: Lock user quota row FOR UPDATE, reserve quota, insert UPLOADING paper + RESERVED file + v1
    phase1 = await withTransaction(async (client) => {
      // Rule R3 & Scenario #2: Row-level lock on user's storage quota
      const quotaRes = await client.query(
        `SELECT quota_bytes, used_bytes FROM storage_quotas WHERE user_id = $1 FOR UPDATE`,
        [actor.id]
      );
      if (!quotaRes.rows[0]) {
        await client.query(
          `INSERT INTO storage_quotas (user_id, quota_bytes, used_bytes) VALUES ($1, $2, 0)`,
          [actor.id, env.defaultQuotaBytes]
        );
      }
      const quotaRow = quotaRes.rows[0] || { quota_bytes: env.defaultQuotaBytes, used_bytes: 0 };
      const usedBytes = Number(quotaRow.used_bytes);
      const quotaBytes = Number(quotaRow.quota_bytes);
      if (usedBytes + file.size > quotaBytes) {
        throw Errors.quotaExceeded(usedBytes, quotaBytes, file.size);
      }

      if (collectionId) {
        const colRes = await client.query(`SELECT id, owner_id FROM collections WHERE id = $1`, [collectionId]);
        if (!colRes.rows[0]) throw Errors.notFound('Target collection not found.');
        if (Number(colRes.rows[0].owner_id) !== actor.id) throw Errors.forbidden();
      }

      await client.query(
        `UPDATE storage_quotas SET used_bytes = used_bytes + $1, updated_at = now() WHERE user_id = $2`,
        [file.size, actor.id]
      );

      // Rule R1 & Scenario #1: Partial UNIQUE indexes block concurrent duplicate papers atomically
      const venueText = String(metadata.venue || '').trim();
      const initialVenueRank = classifyVenueRank(venueText);
      const paperRes = await client.query(
        `INSERT INTO papers (
           owner_id, title, abstract, publication_year, venue,
           doi, normalized_doi, arxiv_id, normalized_arxiv_id,
           keywords, source_url, processing_status, pdf_verified, file_sha256,
           venue_rank, metrics_source
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'UPLOADING', FALSE, $12, $13, $14)
         RETURNING id`,
        [
          actor.id,
          title,
          String(metadata.abstract || '').trim(),
          Number.isFinite(publicationYear) ? publicationYear : null,
          venueText,
          metadata.doi ? String(metadata.doi).trim() : null,
          normalizedDoi,
          metadata.arxivId ? String(metadata.arxivId).trim() : null,
          normalizedArxiv,
          keywords,
          String(metadata.sourceUrl || '').trim(),
          sha256,
          initialVenueRank,
          initialVenueRank ? 'core' : null,
        ]
      );
      const paperId = Number(paperRes.rows[0].id);

      await client.query(
        `INSERT INTO reading_progress (paper_id, owner_id, status, current_page, progress_percent)
         VALUES ($1, $2, 'UNREAD', 1, 0)`,
        [paperId, actor.id]
      );

      if (authors.length > 0) {
        await syncPaperAuthors(client, paperId, authors);
      }

      if (collectionId) {
        await client.query(
          `INSERT INTO collection_papers (collection_id, paper_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
          [collectionId, paperId]
        );
      }

      const storageKey = `users/${actor.id}/papers/${paperId}/v1/${crypto.randomUUID()}.pdf`;
      const fileRes = await client.query(
        `INSERT INTO paper_files (
           owner_id, storage_bucket, storage_key, original_filename,
           mime_type, size_bytes, sha256, storage_verified, upload_state
         )
         VALUES ($1, $2, $3, $4, 'application/pdf', $5, $6, FALSE, 'RESERVED')
         RETURNING id`,
        [actor.id, env.minioBucket, storageKey, originalFilename, file.size, sha256]
      );
      const fileId = Number(fileRes.rows[0].id);

      const verRes = await client.query(
        `INSERT INTO paper_versions (paper_id, version_number, file_id, status, change_note)
         VALUES ($1, 1, $2, 'UPLOADING', 'Initial upload')
         RETURNING id`,
        [paperId, fileId]
      );
      const versionId = Number(verRes.rows[0].id);

      await client.query(`UPDATE papers SET current_version_id = $1 WHERE id = $2`, [versionId, paperId]);

      return { paperId, fileId, versionId, storageKey };
    });
  } catch (err) {
    if (err?.code === '23505') {
      throw mapUniqueViolationToError(err);
    }
    if (err?.code === '23514' && err?.constraint?.includes('quota')) {
      throw Errors.quotaExceeded(0, env.defaultQuotaBytes, file.size);
    }
    throw err;
  }

  const idempotencyKey = `process-paper-${phase1.paperId}-v${phase1.versionId}`;

  // Phase 2: Upload binary to MinIO and commit PENDING state; compensate on failure
  try {
    await uploadPdfObject(phase1.storageKey, file.buffer, {
      owner_id: String(actor.id),
      paper_id: String(phase1.paperId),
      sha256,
    });

    // Fault injection switch for Concurrency Scenario #5 testing
    if (env.faultInject === 'FAIL_AFTER_MINIO_UPLOAD') {
      throw new Error('FAULT_INJECT: Simulated crash after MinIO PutObject before DB PENDING commit.');
    }
    if (env.faultInject === 'FAIL_AFTER_MINIO_NO_COMPENSATE') {
      const hardCrash = new Error('FAULT_INJECT: Simulated hard crash leaving uncompensated orphan.');
      hardCrash.skipCompensation = true;
      throw hardCrash;
    }

    await withTransaction(async (client) => {
      await client.query(`UPDATE paper_files SET upload_state = 'STORED' WHERE id = $1`, [phase1.fileId]);
      await client.query(`UPDATE paper_versions SET status = 'PENDING' WHERE id = $1`, [phase1.versionId]);
      await client.query(
        `UPDATE papers SET processing_status = 'PENDING', updated_at = now() WHERE id = $1`,
        [phase1.paperId]
      );
      await client.query(
        `INSERT INTO processing_jobs (paper_id, paper_version_id, idempotency_key, bull_job_id, status)
         VALUES ($1, $2, $3, $3, 'QUEUED')
         ON CONFLICT (idempotency_key) DO NOTHING`,
        [phase1.paperId, phase1.versionId, idempotencyKey]
      );
      await recordAudit(
        {
          actorId: actor.id,
          action: 'PAPER_UPLOADED',
          targetType: 'paper',
          targetId: phase1.paperId,
          afterState: { versionId: phase1.versionId, processingStatus: 'PENDING', sizeBytes: file.size },
        },
        client
      );
    });
  } catch (err) {
    if (!err?.skipCompensation) {
      // Compensation: remove object from MinIO + delete provisional UPLOADING paper + reclaim quota
      await deletePdfObject(phase1.storageKey).catch(() => {});
      await withTransaction(async (client) => {
        await client.query(`SELECT user_id FROM storage_quotas WHERE user_id = $1 FOR UPDATE`, [actor.id]);
        await client.query(
          `UPDATE storage_quotas
           SET used_bytes = GREATEST(0, used_bytes - $1), updated_at = now()
           WHERE user_id = $2`,
          [file.size, actor.id]
        );
        await client.query(`DELETE FROM papers WHERE id = $1 AND processing_status = 'UPLOADING'`, [
          phase1.paperId,
        ]);
        await client.query(`DELETE FROM paper_files WHERE id = $1`, [phase1.fileId]);
        await recordAudit(
          {
            actorId: actor.id,
            action: 'PAPER_UPLOAD_COMPENSATED',
            targetType: 'paper',
            targetId: phase1.paperId,
            reason: err.message,
          },
          client
        );
      }).catch(() => {});
    }
    throw err;
  }

  // Fault injection for Transactional Outbox recovery test (DB committed PENDING, crash before Redis enqueue)
  if (env.faultInject === 'FAIL_BEFORE_REDIS_ENQUEUE') {
    throw new Error('FAULT_INJECT: Simulated crash after DB PENDING commit before Redis BullMQ enqueue.');
  }

  // Enqueue BullMQ background processing job (deduplicated via deterministic idempotencyKey)
  await enqueuePaperProcessing({
    paperId: phase1.paperId,
    paperVersionId: phase1.versionId,
    idempotencyKey,
  });

  return getPaperById(actor, phase1.paperId);
}

/**
 * Upload a new PDF version for an existing paper.
 * Enforces Rules R2, R3, R4, R5, R10 (strictly monotonic version_number under row lock).
 */
export async function uploadNewVersion(actor, paperId, file, changeNote = '') {
  const pid = Number(paperId);
  if (!Number.isFinite(pid)) throw Errors.validation('Invalid paper ID.');
  if (!file || !file.buffer) throw Errors.validation('A PDF file is required.');
  if (file.size > env.maxFileSizeBytes) throw Errors.fileTooLarge(env.maxFileSizeBytes);

  const pdfCheck = validatePdfBuffer(file.buffer);
  if (!pdfCheck.valid) throw Errors.invalidPdf(pdfCheck.reason);

  const sha256 = computeSha256(file.buffer);
  const originalFilename = sanitizeFilename(file.originalname || 'paper.pdf');

  let phase1;
  try {
    phase1 = await withTransaction(async (client) => {
      // Lock order: storage_quotas -> papers (consistent lock ordering prevents deadlocks)
      const quotaRes = await client.query(
        `SELECT quota_bytes, used_bytes FROM storage_quotas WHERE user_id = $1 FOR UPDATE`,
        [actor.id]
      );
      const usedBytes = Number(quotaRes.rows[0]?.used_bytes || 0);
      const quotaBytes = Number(quotaRes.rows[0]?.quota_bytes || env.defaultQuotaBytes);
      if (usedBytes + file.size > quotaBytes) {
        throw Errors.quotaExceeded(usedBytes, quotaBytes, file.size);
      }

      const paperRes = await client.query(
        `SELECT id, owner_id, processing_status, deleted_at, file_sha256
         FROM papers WHERE id = $1 FOR UPDATE`,
        [pid]
      );
      const paper = paperRes.rows[0];
      if (!paper) throw Errors.notFound('Paper not found.');
      if (Number(paper.owner_id) !== actor.id) throw Errors.forbidden();
      if (paper.deleted_at) throw Errors.notFound('Cannot upload a new version to a trashed paper.');

      // Rule R10: verify state machine allows transitioning to UPLOADING
      assertProcessingTransition(paper.processing_status, 'UPLOADING');

      // Check if another active paper of this user already has this exact PDF hash
      const dupRes = await client.query(
        `SELECT id FROM papers
         WHERE owner_id = $1 AND deleted_at IS NULL AND file_sha256 = $2 AND id <> $3`,
        [actor.id, sha256, pid]
      );
      if (dupRes.rows.length > 0) {
        throw Errors.duplicatePaper('Another paper in your library already uses this exact PDF file.');
      }

      const maxVerRes = await client.query(
        `SELECT COALESCE(MAX(version_number), 0)::int AS max_ver FROM paper_versions WHERE paper_id = $1`,
        [pid]
      );
      const nextVersionNumber = maxVerRes.rows[0].max_ver + 1;

      await client.query(
        `UPDATE storage_quotas SET used_bytes = used_bytes + $1, updated_at = now() WHERE user_id = $2`,
        [file.size, actor.id]
      );

      const storageKey = `users/${actor.id}/papers/${pid}/v${nextVersionNumber}/${crypto.randomUUID()}.pdf`;
      const fileRes = await client.query(
        `INSERT INTO paper_files (
           owner_id, storage_bucket, storage_key, original_filename,
           mime_type, size_bytes, sha256, storage_verified, upload_state
         )
         VALUES ($1, $2, $3, $4, 'application/pdf', $5, $6, FALSE, 'RESERVED')
         RETURNING id`,
        [actor.id, env.minioBucket, storageKey, originalFilename, file.size, sha256]
      );
      const fileId = Number(fileRes.rows[0].id);

      const verRes = await client.query(
        `INSERT INTO paper_versions (paper_id, version_number, file_id, status, change_note)
         VALUES ($1, $2, $3, 'UPLOADING', $4)
         RETURNING id`,
        [pid, nextVersionNumber, fileId, String(changeNote || '').trim()]
      );
      const versionId = Number(verRes.rows[0].id);

      const previousStatus = paper.processing_status;
      await client.query(
        `UPDATE papers SET processing_status = 'UPLOADING', processing_error = NULL, updated_at = now() WHERE id = $1`,
        [pid]
      );

      return { paperId: pid, fileId, versionId, versionNumber: nextVersionNumber, storageKey, previousStatus };
    });
  } catch (err) {
    if (err?.code === '23505') throw mapUniqueViolationToError(err);
    throw err;
  }

  const idempotencyKey = `process-paper-${pid}-v${phase1.versionId}`;

  try {
    await uploadPdfObject(phase1.storageKey, file.buffer, {
      owner_id: String(actor.id),
      paper_id: String(pid),
      version: String(phase1.versionNumber),
      sha256,
    });

    await withTransaction(async (client) => {
      await client.query(`UPDATE paper_files SET upload_state = 'STORED' WHERE id = $1`, [phase1.fileId]);
      await client.query(`UPDATE paper_versions SET status = 'PENDING' WHERE id = $1`, [phase1.versionId]);
      await client.query(
        `UPDATE papers SET processing_status = 'PENDING', updated_at = now() WHERE id = $1`,
        [pid]
      );
      await client.query(
        `INSERT INTO processing_jobs (paper_id, paper_version_id, idempotency_key, bull_job_id, status)
         VALUES ($1, $2, $3, $3, 'QUEUED')
         ON CONFLICT (idempotency_key) DO NOTHING`,
        [pid, phase1.versionId, idempotencyKey]
      );
      await recordAudit(
        {
          actorId: actor.id,
          action: 'PAPER_VERSION_UPLOADED',
          targetType: 'paper',
          targetId: pid,
          afterState: { versionNumber: phase1.versionNumber, versionId: phase1.versionId },
        },
        client
      );
    });
  } catch (err) {
    await deletePdfObject(phase1.storageKey).catch(() => {});
    await withTransaction(async (client) => {
      await client.query(`SELECT user_id FROM storage_quotas WHERE user_id = $1 FOR UPDATE`, [actor.id]);
      await client.query(
        `UPDATE storage_quotas SET used_bytes = GREATEST(0, used_bytes - $1), updated_at = now() WHERE user_id = $2`,
        [file.size, actor.id]
      );
      await client.query(`DELETE FROM paper_versions WHERE id = $1`, [phase1.versionId]);
      await client.query(`DELETE FROM paper_files WHERE id = $1`, [phase1.fileId]);
      await client.query(`UPDATE papers SET processing_status = $1, updated_at = now() WHERE id = $2`, [
        phase1.previousStatus,
        pid,
      ]);
    }).catch(() => {});
    throw err;
  }

  await enqueuePaperProcessing({
    paperId: pid,
    paperVersionId: phase1.versionId,
    idempotencyKey,
  });

  return getPaperById(actor, pid);
}

/**
 * Import a paper via authoritative DOI (Crossref) or arXiv ID.
 * Starts in METADATA_ONLY state (never READY without a verified PDF - Rule R5).
 */
export async function importPaperByIdentifier(actor, { doi, arxivId, collectionId, manual = {} }) {
  if (!doi && !arxivId) {
    throw Errors.validation('Provide either a DOI or an arXiv ID.');
  }

  const fetched = doi ? await lookupCrossrefByDoi(doi) : await lookupArxivById(arxivId);

  // Best-effort OpenAlex + CORE venue rank enrichment (never blocks import on external failure)
  let enrichment = null;
  try {
    enrichment = await enrichPaperMetadata({
      title: manual.title || fetched.title,
      doi: manual.doi || fetched.doi,
      arxivId: manual.arxivId || fetched.arxivId,
      venue: manual.venue || fetched.venue,
    });
  } catch {
    enrichment = null;
  }

  const baseVenue = manual.venue || fetched.venue || '';
  const resolvedVenue =
    (!baseVenue || /\b(arxiv|preprint)\b/i.test(baseVenue)) && enrichment?.resolvedVenue
      ? enrichment.resolvedVenue
      : baseVenue;

  return createManualPaper(actor, {
    title: manual.title || fetched.title,
    authors: manual.authors?.length ? manual.authors : fetched.authors,
    abstract: manual.abstract || fetched.abstract,
    publicationYear: manual.publicationYear || fetched.publicationYear || enrichment?.resolvedYear,
    venue: resolvedVenue,
    doi: manual.doi || fetched.doi,
    arxivId: manual.arxivId || fetched.arxivId,
    keywords: manual.keywords?.length ? manual.keywords : fetched.keywords,
    sourceUrl: manual.sourceUrl || fetched.sourceUrl,
    collectionId,
    citationCount: enrichment?.citationCount ?? null,
    venueIf2yr: enrichment?.venueIf2yr ?? null,
    venueRank: enrichment?.venueRank ?? classifyVenueRank(resolvedVenue),
    openalexId: enrichment?.openalexId ?? null,
    metricsSource: enrichment?.metricsSource ?? null,
    _skipAutoEnrich: true,
  });
}

export async function createManualPaper(actor, data = {}) {
  const title = String(data.title || '').trim();
  if (!title) {
    throw Errors.validation('Paper title is required.');
  }
  const normalizedDoi = normalizeDoi(data.doi);
  const normalizedArxiv = normalizeArxivId(data.arxivId);
  const publicationYear = data.publicationYear ? Number.parseInt(data.publicationYear, 10) : null;
  if (publicationYear !== null && (!Number.isFinite(publicationYear) || publicationYear < 1800 || publicationYear > 2100)) {
    throw Errors.validation('Publication year must be between 1800 and 2100.');
  }
  const keywords = parseKeywords(data.keywords);
  let authors = parseAuthors(data.authors);
  const collectionId = data.collectionId ? Number.parseInt(data.collectionId, 10) : null;

  let venueText = String(data.venue || '').trim();
  let finalYear = publicationYear;
  let citationCount = data.citationCount ?? null;
  let venueIf2yr = data.venueIf2yr ?? null;
  let venueRank = data.venueRank ?? classifyVenueRank(venueText);
  let openalexId = data.openalexId ?? null;
  let metricsSource = data.metricsSource || (venueRank ? 'core' : null);

  // Best-effort automatic OpenAlex + CORE enrichment for manual entries as well
  if (!data._skipAutoEnrich && env.enableAutoEnrichment && citationCount === null) {
    try {
      const enrichment = await enrichPaperMetadata({
        title,
        doi: normalizedDoi,
        arxivId: normalizedArxiv,
        venue: venueText,
      });
      if (enrichment.matchedOpenAlex || enrichment.venueRank) {
        if ((!venueText || /\b(arxiv|preprint)\b/i.test(venueText)) && enrichment.resolvedVenue) {
          venueText = enrichment.resolvedVenue;
        }
        if (finalYear === null && enrichment.resolvedYear) {
          finalYear = enrichment.resolvedYear;
        }
        if (authors.length === 0 && enrichment.resolvedAuthors?.length > 0) {
          authors = enrichment.resolvedAuthors;
        }
        citationCount = enrichment.citationCount;
        venueIf2yr = enrichment.venueIf2yr;
        venueRank = enrichment.venueRank ?? classifyVenueRank(venueText);
        openalexId = enrichment.openalexId;
        metricsSource = enrichment.metricsSource || (venueRank ? 'core' : null);
      }
    } catch {
      // Never block manual creation if external API is unreachable
    }
  }

  let paperId;
  try {
    paperId = await withTransaction(async (client) => {
      if (collectionId) {
        const colRes = await client.query(`SELECT id, owner_id FROM collections WHERE id = $1`, [collectionId]);
        if (!colRes.rows[0]) throw Errors.notFound('Collection not found.');
        if (Number(colRes.rows[0].owner_id) !== actor.id) throw Errors.forbidden();
      }

      const hasMetrics =
        citationCount !== null ? true : Boolean(openalexId || venueRank);

      const res = await client.query(
        `INSERT INTO papers (
           owner_id, title, abstract, publication_year, venue,
           doi, normalized_doi, arxiv_id, normalized_arxiv_id,
           keywords, source_url, processing_status, pdf_verified,
           citation_count, venue_if_2yr, venue_rank, openalex_id, metrics_source, metrics_updated_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'METADATA_ONLY', FALSE, $12, $13, $14, $15, $16, CASE WHEN $17 THEN now() ELSE NULL END)
         RETURNING id`,
        [
          actor.id,
          title,
          String(data.abstract || '').trim(),
          finalYear,
          venueText,
          data.doi ? String(data.doi).trim() : null,
          normalizedDoi,
          data.arxivId ? String(data.arxivId).trim() : null,
          normalizedArxiv,
          keywords,
          String(data.sourceUrl || '').trim(),
          citationCount,
          venueIf2yr,
          venueRank,
          openalexId,
          metricsSource,
          hasMetrics,
        ]
      );
      const id = Number(res.rows[0].id);

      await client.query(
        `INSERT INTO reading_progress (paper_id, owner_id, status, current_page, progress_percent)
         VALUES ($1, $2, 'UNREAD', 1, 0)`,
        [id, actor.id]
      );

      if (authors.length > 0) {
        await syncPaperAuthors(client, id, authors);
      }

      if (collectionId) {
        await client.query(
          `INSERT INTO collection_papers (collection_id, paper_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
          [collectionId, id]
        );
      }

      await recordAudit(
        {
          actorId: actor.id,
          action: 'PAPER_CREATED',
          targetType: 'paper',
          targetId: id,
          afterState: { title, doi: normalizedDoi, arxivId: normalizedArxiv, processingStatus: 'METADATA_ONLY' },
        },
        client
      );
      return id;
    });
  } catch (err) {
    if (err?.code === '23505') throw mapUniqueViolationToError(err);
    throw err;
  }

  return getPaperById(actor, paperId);
}

/**
 * Edit paper metadata with optimistic locking (Rule R6).
 */
export async function updatePaper(actor, paperId, data = {}) {
  const pid = Number(paperId);
  if (!Number.isFinite(pid)) throw Errors.validation('Invalid paper ID.');

  const expectedVersion = Number.parseInt(data.version, 10);
  if (!Number.isFinite(expectedVersion) || expectedVersion < 1) {
    throw Errors.validation('Optimistic locking requires a valid integer "version" field.');
  }

  try {
    await withTransaction(async (client) => {
      const existingRes = await client.query(`SELECT * FROM papers WHERE id = $1`, [pid]);
      const existing = existingRes.rows[0];
      if (!existing) throw Errors.notFound('Paper not found.');
      if (Number(existing.owner_id) !== actor.id) throw Errors.forbidden();
      if (existing.deleted_at) throw Errors.notFound('Cannot edit a paper in trash.');

      const nextTitle = data.title !== undefined ? String(data.title).trim() : existing.title;
      if (!nextTitle) throw Errors.validation('Title cannot be empty.');

      const nextAbstract = data.abstract !== undefined ? String(data.abstract).trim() : existing.abstract;
      const nextVenue = data.venue !== undefined ? String(data.venue).trim() : existing.venue;
      const nextSourceUrl = data.sourceUrl !== undefined ? String(data.sourceUrl).trim() : existing.source_url;

      let nextYear = existing.publication_year;
      if (data.publicationYear !== undefined) {
        if (data.publicationYear === null || data.publicationYear === '') {
          nextYear = null;
        } else {
          const y = Number.parseInt(data.publicationYear, 10);
          if (!Number.isFinite(y) || y < 1800 || y > 2100) {
            throw Errors.validation('Publication year must be between 1800 and 2100.');
          }
          nextYear = y;
        }
      }

      const nextDoi = data.doi !== undefined ? (String(data.doi || '').trim() || null) : existing.doi;
      const nextNormDoi = data.doi !== undefined ? normalizeDoi(data.doi) : existing.normalized_doi;
      const nextArxiv = data.arxivId !== undefined ? (String(data.arxivId || '').trim() || null) : existing.arxiv_id;
      const nextNormArxiv = data.arxivId !== undefined ? normalizeArxivId(data.arxivId) : existing.normalized_arxiv_id;
      const nextKeywords = data.keywords !== undefined ? parseKeywords(data.keywords) : existing.keywords;
      const nextVenueRank =
        data.venue !== undefined ? classifyVenueRank(nextVenue) : existing.venue_rank;
      const nextMetricsSource =
        data.venue !== undefined && nextVenueRank && !existing.metrics_source
          ? 'core'
          : existing.metrics_source;

      const updateRes = await client.query(
        `UPDATE papers
         SET title = $1,
             abstract = $2,
             publication_year = $3,
             venue = $4,
             venue_rank = $5,
             metrics_source = $6,
             doi = $7,
             normalized_doi = $8,
             arxiv_id = $9,
             normalized_arxiv_id = $10,
             keywords = $11,
             source_url = $12,
             version = version + 1,
             updated_at = now()
         WHERE id = $13 AND owner_id = $14 AND version = $15
         RETURNING id, version`,
        [
          nextTitle,
          nextAbstract,
          nextYear,
          nextVenue,
          nextVenueRank,
          nextMetricsSource,
          nextDoi,
          nextNormDoi,
          nextArxiv,
          nextNormArxiv,
          nextKeywords,
          nextSourceUrl,
          pid,
          actor.id,
          expectedVersion,
        ]
      );

      if (updateRes.rowCount === 0) {
        const latest = await client.query(`SELECT version, title, updated_at FROM papers WHERE id = $1`, [pid]);
        throw Errors.versionConflict(latest.rows[0]?.version || null, latest.rows[0] || null);
      }

      if (data.authors !== undefined) {
        await syncPaperAuthors(client, pid, data.authors);
      }

      await recordAudit(
        {
          actorId: actor.id,
          action: 'PAPER_UPDATED',
          targetType: 'paper',
          targetId: pid,
          beforeState: { version: expectedVersion, title: existing.title },
          afterState: { version: expectedVersion + 1, title: nextTitle },
        },
        client
      );
    });
  } catch (err) {
    if (err?.code === '23505') throw mapUniqueViolationToError(err);
    throw err;
  }

  return getPaperById(actor, pid);
}

export async function toggleFavorite(actor, paperId, value) {
  const pid = Number(paperId);
  const res = await pool.query(`SELECT id, owner_id, is_favorite, deleted_at FROM papers WHERE id = $1`, [pid]);
  if (!res.rows[0] || res.rows[0].deleted_at) throw Errors.notFound('Paper not found.');
  if (Number(res.rows[0].owner_id) !== actor.id) throw Errors.forbidden();

  const nextFav = typeof value === 'boolean' ? value : !res.rows[0].is_favorite;
  await pool.query(`UPDATE papers SET is_favorite = $1, updated_at = now() WHERE id = $2`, [nextFav, pid]);
  return { id: pid, isFavorite: nextFav };
}

/**
 * Refresh authoritative academic metrics (OpenAlex citation count, 2yr mean citedness)
 * and CORE venue rank for an existing paper. Enforces Rule R2 ownership isolation.
 */
export async function refreshPaperMetrics(actor, paperId) {
  const pid = Number(paperId);
  if (!Number.isFinite(pid)) throw Errors.validation('Invalid paper ID.');

  const paperRes = await pool.query(
    `SELECT id, owner_id, title, publication_year, venue, doi, normalized_doi,
            arxiv_id, normalized_arxiv_id, authors_text, full_text,
            citation_count, venue_if_2yr, venue_rank, openalex_id, metrics_source, deleted_at
     FROM papers WHERE id = $1`,
    [pid]
  );
  const paper = paperRes.rows[0];
  if (!paper) throw Errors.notFound('Paper not found.');
  if (Number(paper.owner_id) !== actor.id) throw Errors.forbidden();
  if (paper.deleted_at) throw Errors.notFound('Cannot enrich a paper in trash.');

  const enrichment = await enrichPaperMetadata({
    title: paper.title,
    doi: paper.doi,
    arxivId: paper.arxiv_id,
    venue: paper.venue,
    fullText: paper.full_text,
  });

  await withTransaction(async (client) => {
    const lockedRes = await client.query(`SELECT * FROM papers WHERE id = $1 FOR UPDATE`, [pid]);
    const current = lockedRes.rows[0];
    if (!current || current.deleted_at) return;

    const existingVenue = String(current.venue || '').trim();
    const shouldUpgradeVenue = !existingVenue || /\b(arxiv|preprint)\b/i.test(existingVenue);
    const nextVenue =
      shouldUpgradeVenue && enrichment.resolvedVenue ? enrichment.resolvedVenue : existingVenue;
    const nextYear = current.publication_year ?? enrichment.resolvedYear ?? null;
    const nextVenueRank = enrichment.venueRank || classifyVenueRank(nextVenue) || null;
    const nextCitationCount =
      enrichment.citationCount !== null && enrichment.citationCount !== undefined
        ? enrichment.citationCount
        : current.citation_count;
    const nextVenueIf2yr =
      enrichment.venueIf2yr !== null && enrichment.venueIf2yr !== undefined
        ? enrichment.venueIf2yr
        : current.venue_if_2yr;
    const nextOpenAlexId = enrichment.openalexId || current.openalex_id || null;
    const nextMetricsSource =
      enrichment.metricsSource || (nextVenueRank ? current.metrics_source || 'core' : current.metrics_source);

    // Safely fill missing DOI / arXiv ID without colliding with R1 unique indexes
    let nextDoi = current.doi;
    let nextNormDoi = current.normalized_doi;
    if (!nextNormDoi && enrichment.resolvedDoi) {
      const dupDoi = await client.query(
        `SELECT 1 FROM papers
         WHERE owner_id = $1 AND deleted_at IS NULL AND normalized_doi = $2 AND id <> $3`,
        [actor.id, enrichment.resolvedDoi, pid]
      );
      if (dupDoi.rowCount === 0) {
        nextDoi = enrichment.resolvedDoi;
        nextNormDoi = enrichment.resolvedDoi;
      }
    }

    let nextArxiv = current.arxiv_id;
    let nextNormArxiv = current.normalized_arxiv_id;
    if (!nextNormArxiv && enrichment.resolvedArxivId) {
      const dupArxiv = await client.query(
        `SELECT 1 FROM papers
         WHERE owner_id = $1 AND deleted_at IS NULL AND normalized_arxiv_id = $2 AND id <> $3`,
        [actor.id, enrichment.resolvedArxivId, pid]
      );
      if (dupArxiv.rowCount === 0) {
        nextArxiv = enrichment.resolvedArxivId;
        nextNormArxiv = enrichment.resolvedArxivId;
      }
    }

    await client.query(
      `UPDATE papers
       SET publication_year = $1,
           venue = $2,
           doi = $3,
           normalized_doi = $4,
           arxiv_id = $5,
           normalized_arxiv_id = $6,
           citation_count = $7,
           venue_if_2yr = $8,
           venue_rank = $9,
           openalex_id = $10,
           metrics_source = $11,
           metrics_updated_at = now(),
           updated_at = now()
       WHERE id = $12`,
      [
        nextYear,
        nextVenue,
        nextDoi,
        nextNormDoi,
        nextArxiv,
        nextNormArxiv,
        nextCitationCount,
        nextVenueIf2yr,
        nextVenueRank,
        nextOpenAlexId,
        nextMetricsSource,
        pid,
      ]
    );

    if (!current.authors_text && enrichment.resolvedAuthors?.length > 0) {
      await syncPaperAuthors(client, pid, enrichment.resolvedAuthors);
    }

    await recordAudit(
      {
        actorId: actor.id,
        action: 'PAPER_METRICS_ENRICHED',
        targetType: 'paper',
        targetId: pid,
        afterState: {
          matchedOpenAlex: enrichment.matchedOpenAlex,
          citationCount: nextCitationCount,
          venueIf2yr: nextVenueIf2yr,
          venueRank: nextVenueRank,
          metricsSource: nextMetricsSource,
        },
      },
      client
    );
  });

  const updated = await getPaperById(actor, pid);
  return {
    paper: updated,
    enrichment: {
      matchedOpenAlex: enrichment.matchedOpenAlex,
      citationCount: updated.citationCount,
      venueIf2yr: updated.venueIf2yr,
      venueRank: updated.venueRank,
      metricsSource: updated.metricsSource,
    },
  };
}

/**
 * Soft delete paper (Rule R9 & Concurrency Scenario #4).
 */
export async function softDeletePaper(actor, paperId) {
  const pid = Number(paperId);
  await withTransaction(async (client) => {
    const res = await client.query(
      `SELECT id, owner_id, deleted_at, processing_status FROM papers WHERE id = $1 FOR UPDATE`,
      [pid]
    );
    const paper = res.rows[0];
    if (!paper) throw Errors.notFound('Paper not found.');
    if (Number(paper.owner_id) !== actor.id) throw Errors.forbidden();
    if (paper.deleted_at) {
      throw Errors.invalidStateTransition('DELETED', 'DELETED', 'Paper is already in trash.');
    }

    await client.query(`UPDATE papers SET deleted_at = now(), updated_at = now() WHERE id = $1`, [pid]);
    await client.query(
      `UPDATE processing_jobs
       SET status = 'CANCELED', finished_at = now(), updated_at = now(), last_error = 'Paper soft-deleted by user'
       WHERE paper_id = $1 AND status IN ('QUEUED', 'PROCESSING')`,
      [pid]
    );

    await recordAudit(
      {
        actorId: actor.id,
        action: 'PAPER_SOFT_DELETED',
        targetType: 'paper',
        targetId: pid,
        beforeState: { processingStatus: paper.processing_status },
      },
      client
    );
  });

  return { deleted: true, id: pid };
}

/**
 * Restore soft-deleted paper from trash.
 * Partial UNIQUE indexes enforce Rule R1 if an identical active paper was added while in trash.
 */
export async function restorePaper(actor, paperId) {
  const pid = Number(paperId);
  try {
    await withTransaction(async (client) => {
      const res = await client.query(
        `SELECT id, owner_id, deleted_at FROM papers WHERE id = $1 FOR UPDATE`,
        [pid]
      );
      const paper = res.rows[0];
      if (!paper) throw Errors.notFound('Paper not found.');
      if (Number(paper.owner_id) !== actor.id) throw Errors.forbidden();
      if (!paper.deleted_at) {
        throw Errors.invalidStateTransition('ACTIVE', 'ACTIVE', 'Paper is not in trash.');
      }

      await client.query(`UPDATE papers SET deleted_at = NULL, updated_at = now() WHERE id = $1`, [pid]);

      await recordAudit(
        {
          actorId: actor.id,
          action: 'PAPER_RESTORED',
          targetType: 'paper',
          targetId: pid,
        },
        client
      );
    });
  } catch (err) {
    if (err?.code === '23505') {
      throw mapUniqueViolationToError(err);
    }
    throw err;
  }

  return getPaperById(actor, pid);
}

/**
 * Permanently delete a paper, reclaim storage quota atomically, and remove MinIO objects.
 */
export async function permanentDeletePaper(actor, paperId) {
  const pid = Number(paperId);
  const cleanup = await withTransaction(async (client) => {
    await client.query(`SELECT user_id FROM storage_quotas WHERE user_id = $1 FOR UPDATE`, [actor.id]);

    const paperRes = await client.query(
      `SELECT id, owner_id, title FROM papers WHERE id = $1 FOR UPDATE`,
      [pid]
    );
    const paper = paperRes.rows[0];
    if (!paper) throw Errors.notFound('Paper not found.');
    if (Number(paper.owner_id) !== actor.id) throw Errors.forbidden();

    const filesRes = await client.query(
      `SELECT pf.id, pf.storage_key, pf.size_bytes
       FROM paper_versions pv
       JOIN paper_files pf ON pf.id = pv.file_id
       WHERE pv.paper_id = $1`,
      [pid]
    );

    const totalBytes = filesRes.rows.reduce((sum, f) => sum + Number(f.size_bytes || 0), 0);
    const fileIds = filesRes.rows.map((f) => Number(f.id));
    const storageKeys = filesRes.rows.map((f) => f.storage_key);

    await client.query(`DELETE FROM papers WHERE id = $1`, [pid]);
    if (fileIds.length > 0) {
      await client.query(`DELETE FROM paper_files WHERE id = ANY($1::bigint[])`, [fileIds]);
    }

    if (totalBytes > 0) {
      await client.query(
        `UPDATE storage_quotas
         SET used_bytes = GREATEST(0, used_bytes - $1), updated_at = now()
         WHERE user_id = $2`,
        [totalBytes, actor.id]
      );
    }

    await recordAudit(
      {
        actorId: actor.id,
        action: 'PAPER_PERMANENTLY_DELETED',
        targetType: 'paper',
        targetId: pid,
        beforeState: { title: paper.title, reclaimedBytes: totalBytes },
      },
      client
    );

    return { storageKeys, reclaimedBytes: totalBytes };
  });

  // Delete MinIO objects after DB commit (reconciler handles any transient MinIO failure)
  for (const key of cleanup.storageKeys) {
    await deletePdfObject(key).catch(() => {});
  }

  return { permanentlyDeleted: true, id: pid, reclaimedBytes: cleanup.reclaimedBytes };
}

/**
 * Rule R10: Explicit retry transition FAILED -> PENDING.
 */
export async function retryPaperProcessing(actor, paperId) {
  const pid = Number(paperId);
  const jobInfo = await withTransaction(async (client) => {
    const paperRes = await client.query(
      `SELECT id, owner_id, processing_status, deleted_at, current_version_id
       FROM papers WHERE id = $1 FOR UPDATE`,
      [pid]
    );
    const paper = paperRes.rows[0];
    if (!paper || paper.deleted_at) throw Errors.notFound('Paper not found.');
    if (Number(paper.owner_id) !== actor.id) throw Errors.forbidden();

    if (paper.processing_status !== 'FAILED') {
      throw Errors.invalidStateTransition(
        paper.processing_status,
        'PENDING',
        'Only papers in FAILED processing state can be retried.'
      );
    }
    assertProcessingTransition(paper.processing_status, 'PENDING');

    const versionRes = await client.query(
      `SELECT pv.id, pf.storage_key
       FROM paper_versions pv
       JOIN paper_files pf ON pf.id = pv.file_id
       WHERE pv.paper_id = $1
       ORDER BY pv.version_number DESC
       LIMIT 1`,
      [pid]
    );
    const latestVersion = versionRes.rows[0];
    if (!latestVersion) {
      throw Errors.invalidStateTransition('FAILED', 'PENDING', 'No PDF file version available to process.');
    }

    await client.query(
      `UPDATE paper_versions SET status = 'PENDING', error_message = NULL WHERE id = $1`,
      [latestVersion.id]
    );
    await client.query(
      `UPDATE papers SET processing_status = 'PENDING', processing_error = NULL, updated_at = now() WHERE id = $1`,
      [pid]
    );

    const idempotencyKey = `process-paper-${pid}-v${latestVersion.id}`;
    await client.query(
      `INSERT INTO processing_jobs (paper_id, paper_version_id, idempotency_key, bull_job_id, status, attempts, last_error)
       VALUES ($1, $2, $3, $3, 'QUEUED', 0, NULL)
       ON CONFLICT (idempotency_key) DO UPDATE SET
         status = 'QUEUED',
         attempts = 0,
         last_error = NULL,
         finished_at = NULL,
         updated_at = now()`,
      [pid, latestVersion.id, idempotencyKey]
    );

    await recordAudit(
      {
        actorId: actor.id,
        action: 'PAPER_PROCESSING_RETRIED',
        targetType: 'paper',
        targetId: pid,
        beforeState: { processingStatus: 'FAILED' },
        afterState: { processingStatus: 'PENDING' },
      },
      client
    );

    return { paperId: pid, paperVersionId: Number(latestVersion.id), idempotencyKey };
  });

  await enqueuePaperProcessing({ ...jobInfo, forceRequeue: true });
  return getPaperById(actor, pid);
}

/**
 * Stream PDF binary from MinIO after strict ownership verification (Rule R2).
 */
export async function getPaperPdfDownload(actor, paperId, versionId = null) {
  const pid = Number(paperId);
  const paperRes = await pool.query(
    `SELECT id, owner_id, title, current_version_id, deleted_at FROM papers WHERE id = $1`,
    [pid]
  );
  const paper = paperRes.rows[0];
  if (!paper) throw Errors.notFound('Paper not found.');
  if (Number(paper.owner_id) !== actor.id) throw Errors.forbidden();

  const targetVersionId = versionId ? Number(versionId) : paper.current_version_id;
  if (!targetVersionId) {
    throw Errors.notFound('This paper does not have an attached PDF file yet.');
  }

  const verRes = await pool.query(
    `SELECT pv.id, pf.storage_key, pf.original_filename, pf.size_bytes
     FROM paper_versions pv
     JOIN paper_files pf ON pf.id = pv.file_id
     WHERE pv.id = $1 AND pv.paper_id = $2`,
    [targetVersionId, pid]
  );
  const ver = verRes.rows[0];
  if (!ver) throw Errors.notFound('PDF version not found.');

  const head = await headPdfObject(ver.storage_key);
  if (!head.exists) {
    throw Errors.notFound('PDF file object is missing from object storage.');
  }

  const fileStream = await getPdfStream(ver.storage_key);
  return {
    ...fileStream,
    filename: sanitizeFilename(ver.original_filename || `${paper.title}.pdf`),
    sizeBytes: Number(ver.size_bytes),
  };
}

export async function exportCitation(actor, paperId, format = 'bibtex') {
  const paper = await getPaperById(actor, paperId);
  const fmt = String(format || 'bibtex').toLowerCase();
  if (!['bibtex', 'ris'].includes(fmt)) {
    throw Errors.validation('Format must be "bibtex" or "ris".');
  }
  const content = fmt === 'ris' ? generateRis(paper) : generateBibtex(paper);
  return { format: fmt, content, paperId: paper.id };
}

export async function exportBulkCitations(actor, { paperIds = [], format = 'bibtex' }) {
  const fmt = String(format || 'bibtex').toLowerCase();
  if (!['bibtex', 'ris'].includes(fmt)) {
    throw Errors.validation('Format must be "bibtex" or "ris".');
  }
  const ids = [...new Set(paperIds.map((x) => Number(x)).filter((n) => Number.isFinite(n)))];
  if (ids.length === 0) {
    throw Errors.validation('Provide at least one valid paper ID.');
  }

  const res = await pool.query(
    `SELECT * FROM papers
     WHERE owner_id = $1 AND deleted_at IS NULL AND id = ANY($2::bigint[])
     ORDER BY publication_year DESC NULLS LAST, title ASC`,
    [actor.id, ids]
  );

  if (res.rows.length === 0) {
    throw Errors.notFound('No accessible papers found for export.');
  }

  const chunks = res.rows.map((row) => (fmt === 'ris' ? generateRis(row) : generateBibtex(row)));
  return {
    format: fmt,
    count: res.rows.length,
    content: chunks.join('\n\n'),
  };
}
