import { pool, withTransaction } from '../db/pool.js';
import { Errors } from '../utils/errors.js';
import { normalizeTagName } from '../utils/normalizers.js';

function serializeTag(row) {
  return {
    id: Number(row.id),
    ownerId: Number(row.owner_id),
    name: row.name,
    color: row.color,
    paperCount: Number(row.paper_count || 0),
    createdAt: row.created_at,
  };
}

export async function listTags(actor) {
  const res = await pool.query(
    `SELECT t.id, t.owner_id, t.name, t.color, t.created_at,
            COUNT(p.id) FILTER (WHERE p.deleted_at IS NULL) AS paper_count
     FROM tags t
     LEFT JOIN paper_tags pt ON pt.tag_id = t.id
     LEFT JOIN papers p ON p.id = pt.paper_id
     WHERE t.owner_id = $1
     GROUP BY t.id
     ORDER BY lower(t.name) ASC`,
    [actor.id]
  );
  return { items: res.rows.map(serializeTag) };
}

export async function createTag(actor, { name, color = '#4f46e5' }) {
  const cleanName = String(name || '').trim();
  const normalized = normalizeTagName(cleanName);
  if (!normalized || cleanName.length > 50) {
    throw Errors.validation('Tag name is required (1-50 characters).');
  }

  try {
    const res = await pool.query(
      `INSERT INTO tags (owner_id, name, normalized_name, color)
       VALUES ($1, $2, $3, $4)
       RETURNING *, 0 AS paper_count`,
      [actor.id, cleanName, normalized, String(color || '#4f46e5')]
    );
    return serializeTag(res.rows[0]);
  } catch (err) {
    if (err?.code === '23505') {
      throw Errors.duplicateTag();
    }
    throw err;
  }
}

export async function updateTag(actor, tagId, { name, color }) {
  const id = Number(tagId);
  const existing = await pool.query(`SELECT * FROM tags WHERE id = $1`, [id]);
  if (!existing.rows[0]) throw Errors.notFound('Tag not found.');
  if (Number(existing.rows[0].owner_id) !== actor.id) throw Errors.forbidden();

  const nextName = name !== undefined ? String(name).trim() : existing.rows[0].name;
  const nextNorm = normalizeTagName(nextName);
  if (!nextNorm || nextName.length > 50) {
    throw Errors.validation('Tag name must be 1-50 characters.');
  }
  const nextColor = color !== undefined ? String(color).trim() || '#4f46e5' : existing.rows[0].color;

  try {
    const res = await pool.query(
      `UPDATE tags SET name = $1, normalized_name = $2, color = $3 WHERE id = $4 RETURNING *`,
      [nextName, nextNorm, nextColor, id]
    );
    return serializeTag(res.rows[0]);
  } catch (err) {
    if (err?.code === '23505') throw Errors.duplicateTag();
    throw err;
  }
}

export async function deleteTag(actor, tagId) {
  const id = Number(tagId);
  const existing = await pool.query(`SELECT id, owner_id FROM tags WHERE id = $1`, [id]);
  if (!existing.rows[0]) throw Errors.notFound('Tag not found.');
  if (Number(existing.rows[0].owner_id) !== actor.id) throw Errors.forbidden();

  await pool.query(`DELETE FROM tags WHERE id = $1`, [id]);
  return { deleted: true, id };
}

export async function attachTagToPaper(actor, paperId, { tagId, tagName, color }) {
  const pid = Number(paperId);
  return withTransaction(async (client) => {
    const paper = await client.query(`SELECT id, owner_id, deleted_at FROM papers WHERE id = $1`, [pid]);
    if (!paper.rows[0] || paper.rows[0].deleted_at) throw Errors.notFound('Paper not found.');
    if (Number(paper.rows[0].owner_id) !== actor.id) throw Errors.forbidden();

    let resolvedTagId = tagId ? Number(tagId) : null;
    if (!resolvedTagId) {
      const cleanName = String(tagName || '').trim();
      const normalized = normalizeTagName(cleanName);
      if (!normalized) throw Errors.validation('Provide either tagId or tagName.');
      const upsert = await client.query(
        `INSERT INTO tags (owner_id, name, normalized_name, color)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (owner_id, normalized_name) DO UPDATE SET name = tags.name
         RETURNING id`,
        [actor.id, cleanName, normalized, String(color || '#4f46e5')]
      );
      resolvedTagId = Number(upsert.rows[0].id);
    } else {
      const tagRes = await client.query(`SELECT id, owner_id FROM tags WHERE id = $1`, [resolvedTagId]);
      if (!tagRes.rows[0]) throw Errors.notFound('Tag not found.');
      if (Number(tagRes.rows[0].owner_id) !== actor.id) throw Errors.forbidden();
    }

    await client.query(
      `INSERT INTO paper_tags (paper_id, tag_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [pid, resolvedTagId]
    );
    return { paperId: pid, tagId: resolvedTagId };
  });
}

export async function detachTagFromPaper(actor, paperId, tagId) {
  const pid = Number(paperId);
  const tid = Number(tagId);
  const paper = await pool.query(`SELECT id, owner_id FROM papers WHERE id = $1`, [pid]);
  if (!paper.rows[0]) throw Errors.notFound('Paper not found.');
  if (Number(paper.rows[0].owner_id) !== actor.id) throw Errors.forbidden();

  await pool.query(`DELETE FROM paper_tags WHERE paper_id = $1 AND tag_id = $2`, [pid, tid]);
  return { paperId: pid, tagId: tid, removed: true };
}
