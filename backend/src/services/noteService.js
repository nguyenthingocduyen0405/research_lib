import { pool, withTransaction } from '../db/pool.js';
import { Errors } from '../utils/errors.js';
import { recordAudit } from './auditService.js';

function serializeNote(row) {
  return {
    id: Number(row.id),
    paperId: Number(row.paper_id),
    ownerId: Number(row.owner_id),
    title: row.title,
    contentMarkdown: row.content_markdown,
    researchProblem: row.research_problem,
    motivation: row.motivation,
    proposedMethod: row.proposed_method,
    contributions: row.contributions,
    experimentalResults: row.experimental_results,
    limitations: row.limitations,
    futureWork: row.future_work,
    researchIdeas: row.research_ideas,
    version: Number(row.version),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function listNotes(actor, paperId) {
  const pid = Number(paperId);
  const paper = await pool.query(`SELECT id, owner_id FROM papers WHERE id = $1`, [pid]);
  if (!paper.rows[0]) throw Errors.notFound('Paper not found.');
  if (Number(paper.rows[0].owner_id) !== actor.id) throw Errors.forbidden();

  const res = await pool.query(
    `SELECT * FROM research_notes WHERE paper_id = $1 ORDER BY updated_at DESC`,
    [pid]
  );
  return { items: res.rows.map(serializeNote) };
}

export async function createNote(actor, paperId, data = {}) {
  const pid = Number(paperId);
  const title = String(data.title || 'Research Note').trim() || 'Research Note';

  const noteId = await withTransaction(async (client) => {
    const paper = await client.query(`SELECT id, owner_id, deleted_at FROM papers WHERE id = $1`, [pid]);
    if (!paper.rows[0] || paper.rows[0].deleted_at) throw Errors.notFound('Paper not found.');
    if (Number(paper.rows[0].owner_id) !== actor.id) throw Errors.forbidden();

    const res = await client.query(
      `INSERT INTO research_notes (
         paper_id, owner_id, title, content_markdown,
         research_problem, motivation, proposed_method, contributions,
         experimental_results, limitations, future_work, research_ideas
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       RETURNING id`,
      [
        pid,
        actor.id,
        title,
        String(data.contentMarkdown || ''),
        String(data.researchProblem || ''),
        String(data.motivation || ''),
        String(data.proposedMethod || ''),
        String(data.contributions || ''),
        String(data.experimentalResults || ''),
        String(data.limitations || ''),
        String(data.futureWork || ''),
        String(data.researchIdeas || ''),
      ]
    );
    const id = Number(res.rows[0].id);

    await recordAudit(
      {
        actorId: actor.id,
        action: 'NOTE_CREATED',
        targetType: 'research_note',
        targetId: id,
        afterState: { paperId: pid, title },
      },
      client
    );
    return id;
  });

  const out = await pool.query(`SELECT * FROM research_notes WHERE id = $1`, [noteId]);
  return serializeNote(out.rows[0]);
}

/**
 * Rule R6 & Concurrency Scenario #3:
 * Optimistic locking on research_notes using integer `version`.
 * Two devices editing the same note concurrently cannot silently overwrite each other.
 */
export async function updateNote(actor, noteId, data = {}) {
  const id = Number(noteId);
  const expectedVersion = Number.parseInt(data.version, 10);
  if (!Number.isFinite(expectedVersion) || expectedVersion < 1) {
    throw Errors.validation('Optimistic locking requires a valid integer "version" field.');
  }

  await withTransaction(async (client) => {
    const existingRes = await client.query(`SELECT * FROM research_notes WHERE id = $1`, [id]);
    const existing = existingRes.rows[0];
    if (!existing) throw Errors.notFound('Research note not found.');
    if (Number(existing.owner_id) !== actor.id) throw Errors.forbidden();

    const nextTitle =
      data.title !== undefined ? String(data.title).trim() || 'Research Note' : existing.title;

    const updateRes = await client.query(
      `UPDATE research_notes
       SET title = $1,
           content_markdown = $2,
           research_problem = $3,
           motivation = $4,
           proposed_method = $5,
           contributions = $6,
           experimental_results = $7,
           limitations = $8,
           future_work = $9,
           research_ideas = $10,
           version = version + 1,
           updated_at = now()
       WHERE id = $11 AND owner_id = $12 AND version = $13
       RETURNING id, version`,
      [
        nextTitle,
        data.contentMarkdown !== undefined ? String(data.contentMarkdown) : existing.content_markdown,
        data.researchProblem !== undefined ? String(data.researchProblem) : existing.research_problem,
        data.motivation !== undefined ? String(data.motivation) : existing.motivation,
        data.proposedMethod !== undefined ? String(data.proposedMethod) : existing.proposed_method,
        data.contributions !== undefined ? String(data.contributions) : existing.contributions,
        data.experimentalResults !== undefined
          ? String(data.experimentalResults)
          : existing.experimental_results,
        data.limitations !== undefined ? String(data.limitations) : existing.limitations,
        data.futureWork !== undefined ? String(data.futureWork) : existing.future_work,
        data.researchIdeas !== undefined ? String(data.researchIdeas) : existing.research_ideas,
        id,
        actor.id,
        expectedVersion,
      ]
    );

    if (updateRes.rowCount === 0) {
      const latestRes = await client.query(`SELECT * FROM research_notes WHERE id = $1`, [id]);
      const latest = latestRes.rows[0];
      throw Errors.versionConflict(latest ? Number(latest.version) : null, latest ? serializeNote(latest) : null);
    }

    await recordAudit(
      {
        actorId: actor.id,
        action: 'NOTE_UPDATED',
        targetType: 'research_note',
        targetId: id,
        beforeState: { version: expectedVersion },
        afterState: { version: expectedVersion + 1 },
      },
      client
    );
  });

  const out = await pool.query(`SELECT * FROM research_notes WHERE id = $1`, [id]);
  return serializeNote(out.rows[0]);
}

export async function deleteNote(actor, noteId) {
  const id = Number(noteId);
  await withTransaction(async (client) => {
    const existing = await client.query(`SELECT id, owner_id, paper_id FROM research_notes WHERE id = $1`, [
      id,
    ]);
    if (!existing.rows[0]) throw Errors.notFound('Research note not found.');
    if (Number(existing.rows[0].owner_id) !== actor.id) throw Errors.forbidden();

    await client.query(`DELETE FROM research_notes WHERE id = $1`, [id]);
    await recordAudit(
      {
        actorId: actor.id,
        action: 'NOTE_DELETED',
        targetType: 'research_note',
        targetId: id,
        beforeState: { paperId: Number(existing.rows[0].paper_id) },
      },
      client
    );
  });
  return { deleted: true, id };
}
