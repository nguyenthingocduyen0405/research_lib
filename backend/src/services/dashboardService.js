import { pool } from '../db/pool.js';

export async function getDashboard(actor) {
  const [
    totalsRes,
    readingRes,
    processingRes,
    collectionsRes,
    recentAddedRes,
    recentReadRes,
    quotaRes,
    activityRes,
    notesCountRes,
    venueRankRes,
  ] = await Promise.all([
    pool.query(
      `SELECT
         COUNT(*) FILTER (WHERE deleted_at IS NULL)::int AS total_papers,
         COUNT(*) FILTER (WHERE deleted_at IS NULL AND is_favorite = TRUE)::int AS favorite_papers,
         COUNT(*) FILTER (WHERE deleted_at IS NOT NULL)::int AS trashed_papers,
         COALESCE(SUM(citation_count) FILTER (WHERE deleted_at IS NULL), 0)::int AS total_citations
       FROM papers
       WHERE owner_id = $1`,
      [actor.id]
    ),
    pool.query(
      `SELECT
         COALESCE(rp.status, 'UNREAD') AS status,
         COUNT(*)::int AS count
       FROM papers p
       LEFT JOIN reading_progress rp ON rp.paper_id = p.id
       WHERE p.owner_id = $1 AND p.deleted_at IS NULL
       GROUP BY COALESCE(rp.status, 'UNREAD')`,
      [actor.id]
    ),
    pool.query(
      `SELECT processing_status, COUNT(*)::int AS count
       FROM papers
       WHERE owner_id = $1 AND deleted_at IS NULL
       GROUP BY processing_status`,
      [actor.id]
    ),
    pool.query(
      `SELECT c.id, c.name, c.color, c.parent_id,
              COUNT(p.id) FILTER (WHERE p.deleted_at IS NULL)::int AS paper_count
       FROM collections c
       LEFT JOIN collection_papers cp ON cp.collection_id = c.id
       LEFT JOIN papers p ON p.id = cp.paper_id
       WHERE c.owner_id = $1
       GROUP BY c.id
       ORDER BY paper_count DESC, lower(c.name) ASC`,
      [actor.id]
    ),
    pool.query(
      `SELECT p.id, p.title, p.authors_text, p.publication_year, p.venue, p.venue_rank, p.citation_count,
              p.processing_status, p.is_favorite, p.created_at, COALESCE(rp.status, 'UNREAD') AS reading_status
       FROM papers p
       LEFT JOIN reading_progress rp ON rp.paper_id = p.id
       WHERE p.owner_id = $1 AND p.deleted_at IS NULL
       ORDER BY p.created_at DESC
       LIMIT 6`,
      [actor.id]
    ),
    pool.query(
      `SELECT p.id, p.title, p.authors_text, p.publication_year, p.venue,
              rp.status AS reading_status, rp.current_page, rp.total_pages, rp.progress_percent, rp.last_read_at
       FROM reading_progress rp
       JOIN papers p ON p.id = rp.paper_id
       WHERE rp.owner_id = $1 AND p.deleted_at IS NULL AND rp.last_read_at IS NOT NULL
       ORDER BY rp.last_read_at DESC
       LIMIT 6`,
      [actor.id]
    ),
    pool.query(
      `SELECT quota_bytes, used_bytes FROM storage_quotas WHERE user_id = $1`,
      [actor.id]
    ),
    pool.query(
      `SELECT to_char(date_trunc('day', recorded_at), 'YYYY-MM-DD') AS day,
              COUNT(*)::int AS events
       FROM reading_history
       WHERE owner_id = $1 AND recorded_at >= now() - interval '14 days'
       GROUP BY 1
       ORDER BY 1 ASC`,
      [actor.id]
    ),
    pool.query(
      `SELECT COUNT(*)::int AS total_notes
       FROM research_notes rn
       JOIN papers p ON p.id = rn.paper_id
       WHERE rn.owner_id = $1 AND p.deleted_at IS NULL`,
      [actor.id]
    ),
    pool.query(
      `SELECT COALESCE(venue_rank, 'UNRANKED') AS rank, COUNT(*)::int AS count
       FROM papers
       WHERE owner_id = $1 AND deleted_at IS NULL
       GROUP BY COALESCE(venue_rank, 'UNRANKED')`,
      [actor.id]
    ),
  ]);

  const readingCounts = { UNREAD: 0, READING: 0, COMPLETED: 0 };
  for (const r of readingRes.rows) {
    readingCounts[r.status] = r.count;
  }

  const processingCounts = {};
  for (const r of processingRes.rows) {
    processingCounts[r.processing_status] = r.count;
  }

  const venueRankCounts = { 'A*': 0, A: 0, B: 0, C: 0, UNRANKED: 0 };
  for (const r of venueRankRes.rows) {
    venueRankCounts[r.rank] = r.count;
  }

  const quota = quotaRes.rows[0] || { quota_bytes: 0, used_bytes: 0 };
  const quotaBytes = Number(quota.quota_bytes);
  const usedBytes = Number(quota.used_bytes);

  return {
    summary: {
      totalPapers: totalsRes.rows[0].total_papers,
      favoritePapers: totalsRes.rows[0].favorite_papers,
      trashedPapers: totalsRes.rows[0].trashed_papers,
      totalNotes: notesCountRes.rows[0].total_notes,
      totalCitations: totalsRes.rows[0].total_citations,
      readingCounts,
      processingCounts,
      venueRankCounts,
    },
    storage: {
      usedBytes,
      quotaBytes,
      usagePercent: quotaBytes > 0 ? Math.min(100, Math.round((usedBytes / quotaBytes) * 1000) / 10) : 0,
    },
    collections: collectionsRes.rows.map((c) => ({
      id: Number(c.id),
      name: c.name,
      color: c.color,
      parentId: c.parent_id ? Number(c.parent_id) : null,
      paperCount: c.paper_count,
    })),
    recentAdded: recentAddedRes.rows.map((p) => ({
      id: Number(p.id),
      title: p.title,
      authorsText: p.authors_text,
      publicationYear: p.publication_year,
      venue: p.venue,
      venueRank: p.venue_rank || null,
      citationCount: p.citation_count !== null && p.citation_count !== undefined ? Number(p.citation_count) : null,
      processingStatus: p.processing_status,
      readingStatus: p.reading_status,
      isFavorite: p.is_favorite,
      createdAt: p.created_at,
    })),
    recentRead: recentReadRes.rows.map((p) => ({
      id: Number(p.id),
      title: p.title,
      authorsText: p.authors_text,
      publicationYear: p.publication_year,
      venue: p.venue,
      readingStatus: p.reading_status,
      currentPage: p.current_page,
      totalPages: p.total_pages,
      progressPercent: p.progress_percent,
      lastReadAt: p.last_read_at,
    })),
    activity: activityRes.rows,
  };
}
