import { pool, withTransaction } from '../db/pool.js';
import { Errors } from '../utils/errors.js';
import { RELATION_TYPES } from '../utils/stateMachine.js';

export async function listRelations(actor, paperId) {
  const pid = Number(paperId);
  const paper = await pool.query(`SELECT id, owner_id FROM papers WHERE id = $1`, [pid]);
  if (!paper.rows[0]) throw Errors.notFound('Paper not found.');
  if (Number(paper.rows[0].owner_id) !== actor.id) throw Errors.forbidden();

  const res = await pool.query(
    `SELECT pr.id, pr.source_paper_id, pr.target_paper_id, pr.relation_type, pr.reason, pr.created_at,
            sp.title AS source_title, sp.publication_year AS source_year,
            tp.title AS target_title, tp.publication_year AS target_year
     FROM paper_relations pr
     JOIN papers sp ON sp.id = pr.source_paper_id
     JOIN papers tp ON tp.id = pr.target_paper_id
     WHERE pr.owner_id = $1
       AND (pr.source_paper_id = $2 OR pr.target_paper_id = $2)
       AND sp.deleted_at IS NULL
       AND tp.deleted_at IS NULL
     ORDER BY pr.created_at DESC`,
    [actor.id, pid]
  );

  return {
    items: res.rows.map((r) => ({
      id: Number(r.id),
      sourcePaperId: Number(r.source_paper_id),
      sourceTitle: r.source_title,
      sourceYear: r.source_year,
      targetPaperId: Number(r.target_paper_id),
      targetTitle: r.target_title,
      targetYear: r.target_year,
      direction: Number(r.source_paper_id) === pid ? 'OUTGOING' : 'INCOMING',
      relationType: r.relation_type,
      reason: r.reason,
      createdAt: r.created_at,
    })),
  };
}

export async function createRelation(actor, sourcePaperId, { targetPaperId, relationType = 'RELATED', reason = '' }) {
  const srcId = Number(sourcePaperId);
  const tgtId = Number(targetPaperId);
  if (!Number.isFinite(srcId) || !Number.isFinite(tgtId)) {
    throw Errors.validation('Valid source and target paper IDs are required.');
  }
  if (srcId === tgtId) {
    throw Errors.validation('A paper cannot be linked to itself.');
  }
  const type = String(relationType || 'RELATED').toUpperCase();
  if (!RELATION_TYPES.includes(type)) {
    throw Errors.validation(`Invalid relationType. Allowed: ${RELATION_TYPES.join(', ')}`);
  }

  try {
    const id = await withTransaction(async (client) => {
      const papers = await client.query(
        `SELECT id, owner_id, deleted_at FROM papers WHERE id = ANY($1::bigint[])`,
        [[srcId, tgtId]]
      );
      if (papers.rows.length !== 2) {
        throw Errors.notFound('One or both papers were not found.');
      }
      for (const p of papers.rows) {
        if (Number(p.owner_id) !== actor.id) throw Errors.forbidden();
        if (p.deleted_at) throw Errors.notFound('Cannot link a paper that is in trash.');
      }

      const res = await client.query(
        `INSERT INTO paper_relations (owner_id, source_paper_id, target_paper_id, relation_type, reason)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id`,
        [actor.id, srcId, tgtId, type, String(reason || '').trim()]
      );
      return Number(res.rows[0].id);
    });

    return {
      id,
      sourcePaperId: srcId,
      targetPaperId: tgtId,
      relationType: type,
      reason: String(reason || '').trim(),
    };
  } catch (err) {
    if (err?.code === '23505') throw Errors.duplicateRelation();
    throw err;
  }
}

export async function deleteRelation(actor, relationId) {
  const id = Number(relationId);
  const res = await pool.query(`SELECT id, owner_id FROM paper_relations WHERE id = $1`, [id]);
  if (!res.rows[0]) throw Errors.notFound('Paper relation not found.');
  if (Number(res.rows[0].owner_id) !== actor.id) throw Errors.forbidden();

  await pool.query(`DELETE FROM paper_relations WHERE id = $1`, [id]);
  return { deleted: true, id };
}
