import { pool, withTransaction } from '../db/pool.js';
import { Errors } from '../utils/errors.js';
import { assertReadingStatus } from '../utils/stateMachine.js';
import { parsePositiveInt } from '../utils/normalizers.js';
import { recordAudit } from './auditService.js';

function serializeProgress(row) {
  return {
    paperId: Number(row.paper_id),
    status: row.status,
    currentPage: Number(row.current_page),
    totalPages: row.total_pages !== null ? Number(row.total_pages) : null,
    progressPercent: Number(row.progress_percent),
    lastReadAt: row.last_read_at,
    completedAt: row.completed_at,
    updatedAt: row.updated_at,
  };
}

export async function updateReadingProgress(
  actor,
  paperId,
  { status, currentPage, totalPages, progressPercent }
) {
  const pid = Number(paperId);
  if (!Number.isFinite(pid)) throw Errors.validation('Invalid paper ID.');

  await withTransaction(async (client) => {
    const paperRes = await client.query(
      `SELECT p.id, p.owner_id, p.deleted_at, pf.page_count
       FROM papers p
       LEFT JOIN paper_versions pv ON pv.id = p.current_version_id
       LEFT JOIN paper_files pf ON pf.id = pv.file_id
       WHERE p.id = $1 FOR UPDATE OF p`,
      [pid]
    );
    const paper = paperRes.rows[0];
    if (!paper) throw Errors.notFound('Paper not found.');
    if (Number(paper.owner_id) !== actor.id) throw Errors.forbidden();
    if (paper.deleted_at) throw Errors.notFound('Paper is in trash.');

    const existingRes = await client.query(
      `SELECT * FROM reading_progress WHERE paper_id = $1 FOR UPDATE`,
      [pid]
    );
    const prev = existingRes.rows[0] || {
      status: 'UNREAD',
      current_page: 1,
      total_pages: paper.page_count || null,
      progress_percent: 0,
      completed_at: null,
    };

    let nextStatus = status !== undefined ? String(status).toUpperCase() : prev.status;
    assertReadingStatus(nextStatus);

    const nextTotalPages =
      totalPages !== undefined && totalPages !== null
        ? Math.max(1, Number.parseInt(totalPages, 10) || 1)
        : prev.total_pages || paper.page_count || null;

    let nextCurrentPage =
      currentPage !== undefined && currentPage !== null
        ? Math.max(1, Number.parseInt(currentPage, 10) || 1)
        : prev.current_page;

    if (nextTotalPages && nextCurrentPage > nextTotalPages) {
      nextCurrentPage = nextTotalPages;
    }

    let nextProgress = prev.progress_percent;
    if (progressPercent !== undefined && progressPercent !== null) {
      const p = Number.parseInt(progressPercent, 10);
      if (!Number.isFinite(p) || p < 0 || p > 100) {
        throw Errors.validation('progressPercent must be an integer between 0 and 100.');
      }
      nextProgress = p;
    } else if (nextTotalPages && currentPage !== undefined) {
      nextProgress = Math.min(100, Math.max(0, Math.round((nextCurrentPage / nextTotalPages) * 100)));
    }

    // Automatic status alignment when user reads pages without explicitly specifying status
    if (status === undefined && currentPage !== undefined) {
      if (nextStatus === 'UNREAD' && (nextCurrentPage > 1 || nextProgress > 0)) {
        nextStatus = 'READING';
      }
      if (nextTotalPages && nextCurrentPage >= nextTotalPages && nextProgress >= 100) {
        nextStatus = 'COMPLETED';
      }
    }

    if (nextStatus === 'COMPLETED') {
      nextProgress = 100;
      if (nextTotalPages) nextCurrentPage = nextTotalPages;
    } else if (nextStatus === 'UNREAD' && status === 'UNREAD') {
      nextProgress = 0;
      nextCurrentPage = 1;
    }

    const completedAt =
      nextStatus === 'COMPLETED' ? prev.completed_at || new Date().toISOString() : null;
    const lastReadAt = nextStatus === 'UNREAD' && status === 'UNREAD' ? prev.last_read_at : new Date().toISOString();

    await client.query(
      `INSERT INTO reading_progress
         (paper_id, owner_id, status, current_page, total_pages, progress_percent, last_read_at, completed_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())
       ON CONFLICT (paper_id) DO UPDATE SET
         status = EXCLUDED.status,
         current_page = EXCLUDED.current_page,
         total_pages = EXCLUDED.total_pages,
         progress_percent = EXCLUDED.progress_percent,
         last_read_at = EXCLUDED.last_read_at,
         completed_at = EXCLUDED.completed_at,
         updated_at = now()`,
      [pid, actor.id, nextStatus, nextCurrentPage, nextTotalPages, nextProgress, lastReadAt, completedAt]
    );

    await client.query(
      `INSERT INTO reading_history (owner_id, paper_id, from_status, to_status, page_number, progress_percent)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [actor.id, pid, prev.status, nextStatus, nextCurrentPage, nextProgress]
    );

    await recordAudit(
      {
        actorId: actor.id,
        action: 'READING_PROGRESS_UPDATED',
        targetType: 'paper',
        targetId: pid,
        beforeState: { status: prev.status, currentPage: prev.current_page },
        afterState: { status: nextStatus, currentPage: nextCurrentPage, progressPercent: nextProgress },
      },
      client
    );
  });

  const out = await pool.query(`SELECT * FROM reading_progress WHERE paper_id = $1`, [pid]);
  return serializeProgress(out.rows[0]);
}

export async function getReadingHistory(actor, query = {}) {
  const page = parsePositiveInt(query.page, 1, { min: 1, max: 1000 });
  const limit = parsePositiveInt(query.limit, 20, { min: 1, max: 100 });
  const offset = (page - 1) * limit;

  const [countRes, listRes] = await Promise.all([
    pool.query(
      `SELECT COUNT(*)::int AS total
       FROM reading_history rh
       JOIN papers p ON p.id = rh.paper_id
       WHERE rh.owner_id = $1 AND p.deleted_at IS NULL`,
      [actor.id]
    ),
    pool.query(
      `SELECT rh.id, rh.paper_id, rh.from_status, rh.to_status, rh.page_number, rh.progress_percent, rh.recorded_at,
              p.title AS paper_title, p.publication_year, p.venue
       FROM reading_history rh
       JOIN papers p ON p.id = rh.paper_id
       WHERE rh.owner_id = $1 AND p.deleted_at IS NULL
       ORDER BY rh.recorded_at DESC
       LIMIT $2 OFFSET $3`,
      [actor.id, limit, offset]
    ),
  ]);

  const total = countRes.rows[0].total;
  return {
    items: listRes.rows.map((r) => ({
      id: Number(r.id),
      paperId: Number(r.paper_id),
      paperTitle: r.paper_title,
      publicationYear: r.publication_year,
      venue: r.venue,
      fromStatus: r.from_status,
      toStatus: r.to_status,
      pageNumber: r.page_number,
      progressPercent: r.progress_percent,
      recordedAt: r.recorded_at,
    })),
    meta: {
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    },
  };
}
