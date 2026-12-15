import { pool } from '../db/pool.js';

export async function recordAudit(
  { actorId = null, action, targetType, targetId = null, beforeState = null, afterState = null, reason = null },
  dbClient = pool
) {
  await dbClient.query(
    `INSERT INTO audit_logs (actor_id, action, target_type, target_id, before_state, after_state, reason)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7)`,
    [
      actorId,
      action,
      targetType,
      targetId,
      beforeState ? JSON.stringify(beforeState) : null,
      afterState ? JSON.stringify(afterState) : null,
      reason,
    ]
  );
}
