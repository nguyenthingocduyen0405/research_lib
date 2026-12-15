import { pool } from '../db/pool.js';
import { parsePositiveInt } from '../utils/normalizers.js';
import { reconcileStorageAndJobs } from './workerService.js';

export async function getAdminOverview() {
  const [usersRes, papersRes, jobsRes, storageRes] = await Promise.all([
    pool.query(`SELECT COUNT(*)::int AS total_users FROM users`),
    pool.query(
      `SELECT
         COUNT(*) FILTER (WHERE deleted_at IS NULL)::int AS active_papers,
         COUNT(*) FILTER (WHERE deleted_at IS NOT NULL)::int AS trashed_papers,
         COUNT(*) FILTER (WHERE processing_status = 'FAILED' AND deleted_at IS NULL)::int AS failed_papers
       FROM papers`
    ),
    pool.query(
      `SELECT status, COUNT(*)::int AS count FROM processing_jobs GROUP BY status`
    ),
    pool.query(
      `SELECT COALESCE(SUM(used_bytes), 0)::bigint AS total_used_bytes,
              COALESCE(SUM(quota_bytes), 0)::bigint AS total_quota_bytes
       FROM storage_quotas`
    ),
  ]);

  const jobCounts = {};
  for (const r of jobsRes.rows) {
    jobCounts[r.status] = r.count;
  }

  return {
    totalUsers: usersRes.rows[0].total_users,
    papers: papersRes.rows[0],
    processingJobs: jobCounts,
    storage: {
      totalUsedBytes: Number(storageRes.rows[0].total_used_bytes),
      totalQuotaBytes: Number(storageRes.rows[0].total_quota_bytes),
    },
  };
}

export async function listAuditLogs(query = {}) {
  const page = parsePositiveInt(query.page, 1, { min: 1, max: 1000 });
  const limit = parsePositiveInt(query.limit, 30, { min: 1, max: 100 });
  const offset = (page - 1) * limit;

  const [countRes, listRes] = await Promise.all([
    pool.query(`SELECT COUNT(*)::int AS total FROM audit_logs`),
    pool.query(
      `SELECT a.id, a.actor_id, u.email AS actor_email, a.action, a.target_type, a.target_id,
              a.before_state, a.after_state, a.reason, a.created_at
       FROM audit_logs a
       LEFT JOIN users u ON u.id = a.actor_id
       ORDER BY a.created_at DESC
       LIMIT $1 OFFSET $2`,
      [limit, offset]
    ),
  ]);

  const total = countRes.rows[0].total;
  return {
    items: listRes.rows.map((r) => ({
      id: Number(r.id),
      actorId: r.actor_id ? Number(r.actor_id) : null,
      actorEmail: r.actor_email || null,
      action: r.action,
      targetType: r.target_type,
      targetId: r.target_id ? Number(r.target_id) : null,
      beforeState: r.before_state,
      afterState: r.after_state,
      reason: r.reason,
      createdAt: r.created_at,
    })),
    meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
  };
}

export async function runAdminReconcile(actor, staleMinutes = 15) {
  return reconcileStorageAndJobs({
    staleMinutes: parsePositiveInt(staleMinutes, 15, { min: 0, max: 1440 }),
    actorId: actor.id,
  });
}
