import { pool, withTransaction } from '../db/pool.js';
import { Errors } from '../utils/errors.js';
import { recordAudit } from './auditService.js';

function serializeCollection(row) {
  return {
    id: Number(row.id),
    ownerId: Number(row.owner_id),
    parentId: row.parent_id ? Number(row.parent_id) : null,
    name: row.name,
    description: row.description,
    color: row.color,
    paperCount: Number(row.paper_count || 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function buildTree(items) {
  const byId = new Map();
  const roots = [];
  for (const item of items) {
    byId.set(item.id, { ...item, children: [] });
  }
  for (const node of byId.values()) {
    if (node.parentId && byId.has(node.parentId)) {
      byId.get(node.parentId).children.push(node);
    } else {
      roots.push(node);
    }
  }
  return roots;
}

export async function listCollections(actor) {
  const res = await pool.query(
    `SELECT c.id, c.owner_id, c.parent_id, c.name, c.description, c.color, c.created_at, c.updated_at,
            COUNT(p.id) FILTER (WHERE p.deleted_at IS NULL) AS paper_count
     FROM collections c
     LEFT JOIN collection_papers cp ON cp.collection_id = c.id
     LEFT JOIN papers p ON p.id = cp.paper_id
     WHERE c.owner_id = $1
     GROUP BY c.id
     ORDER BY c.parent_id NULLS FIRST, lower(c.name) ASC`,
    [actor.id]
  );

  const items = res.rows.map(serializeCollection);
  return {
    items,
    tree: buildTree(items),
  };
}

export async function createCollection(actor, { name, description = '', color = '#2563eb', parentId = null }) {
  const cleanName = String(name || '').trim();
  if (!cleanName || cleanName.length > 100) {
    throw Errors.validation('Collection name is required (1-100 characters).');
  }
  const parsedParentId = parentId ? Number(parentId) : null;

  try {
    const id = await withTransaction(async (client) => {
      if (parsedParentId !== null) {
        const parentRes = await client.query(
          `SELECT id, owner_id FROM collections WHERE id = $1`,
          [parsedParentId]
        );
        const parent = parentRes.rows[0];
        if (!parent) throw Errors.notFound('Parent collection not found.');
        if (Number(parent.owner_id) !== actor.id) {
          throw Errors.forbidden('Cannot create a sub-collection under another user\'s collection.');
        }
      }

      const res = await client.query(
        `INSERT INTO collections (owner_id, parent_id, name, description, color)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id`,
        [actor.id, parsedParentId, cleanName, String(description || '').trim(), String(color || '#2563eb')]
      );
      const newId = Number(res.rows[0].id);

      await recordAudit(
        {
          actorId: actor.id,
          action: 'COLLECTION_CREATED',
          targetType: 'collection',
          targetId: newId,
          afterState: { name: cleanName, parentId: parsedParentId },
        },
        client
      );
      return newId;
    });

    const out = await pool.query(`SELECT *, 0 AS paper_count FROM collections WHERE id = $1`, [id]);
    return serializeCollection(out.rows[0]);
  } catch (err) {
    if (err?.code === '23505') {
      throw Errors.duplicateCollection();
    }
    throw err;
  }
}

/**
 * Rule R8 & Concurrency Scenario #7:
 * Acquires deterministic row-level locks on ALL of the user's collections (ORDER BY id FOR UPDATE)
 * so two simultaneous hierarchy changes (e.g., A->B and B->A) serialize without deadlock
 * and cannot create a cycle.
 */
export async function updateCollection(actor, collectionId, { name, description, color, parentId }) {
  const targetId = Number(collectionId);
  if (!Number.isFinite(targetId)) throw Errors.validation('Invalid collection ID.');

  try {
    await withTransaction(async (client) => {
      // First check existence & ownership
      const probe = await client.query(`SELECT id, owner_id FROM collections WHERE id = $1`, [targetId]);
      if (!probe.rows[0]) throw Errors.notFound('Collection not found.');
      if (Number(probe.rows[0].owner_id) !== actor.id) {
        throw Errors.forbidden('You do not own this collection.');
      }

      // Deterministic lock ordering across the user's entire collection tree prevents deadlocks & cycles
      const lockedRes = await client.query(
        `SELECT id, parent_id, name, description, color
         FROM collections
         WHERE owner_id = $1
         ORDER BY id ASC
         FOR UPDATE`,
        [actor.id]
      );

      const byId = new Map(lockedRes.rows.map((r) => [Number(r.id), r]));
      const current = byId.get(targetId);
      if (!current) throw Errors.notFound('Collection not found.');

      const nextName = name !== undefined ? String(name).trim() : current.name;
      if (!nextName || nextName.length > 100) {
        throw Errors.validation('Collection name must be 1-100 characters.');
      }
      const nextDescription =
        description !== undefined ? String(description).trim() : current.description;
      const nextColor = color !== undefined ? String(color).trim() || '#2563eb' : current.color;

      let nextParentId = current.parent_id ? Number(current.parent_id) : null;
      if (parentId !== undefined) {
        nextParentId = parentId === null || parentId === '' ? null : Number(parentId);
      }

      if (nextParentId !== null) {
        if (nextParentId === targetId) {
          throw Errors.collectionCycle();
        }
        // Check if parent exists & belongs to actor
        if (!byId.has(nextParentId)) {
          const otherParent = await client.query(`SELECT owner_id FROM collections WHERE id = $1`, [
            nextParentId,
          ]);
          if (otherParent.rows[0] && Number(otherParent.rows[0].owner_id) !== actor.id) {
            throw Errors.forbidden('Cannot move collection under another user\'s collection.');
          }
          throw Errors.notFound('Target parent collection not found.');
        }

        // PostgreSQL recursive CTE cycle check against the locked snapshot
        const cycleRes = await client.query(
          `WITH RECURSIVE ancestors AS (
             SELECT id, parent_id FROM collections WHERE id = $1
             UNION ALL
             SELECT c.id, c.parent_id
             FROM collections c
             INNER JOIN ancestors a ON c.id = a.parent_id
           )
           SELECT 1 FROM ancestors WHERE id = $2 LIMIT 1`,
          [nextParentId, targetId]
        );
        if (cycleRes.rows.length > 0) {
          throw Errors.collectionCycle();
        }
      }

      await client.query(
        `UPDATE collections
         SET name = $1, description = $2, color = $3, parent_id = $4, updated_at = now()
         WHERE id = $5`,
        [nextName, nextDescription, nextColor, nextParentId, targetId]
      );

      await recordAudit(
        {
          actorId: actor.id,
          action: 'COLLECTION_UPDATED',
          targetType: 'collection',
          targetId,
          beforeState: { name: current.name, parentId: current.parent_id },
          afterState: { name: nextName, parentId: nextParentId },
        },
        client
      );
    });
  } catch (err) {
    if (err?.code === '23505') {
      throw Errors.duplicateCollection();
    }
    throw err;
  }

  const out = await pool.query(
    `SELECT c.*, COUNT(p.id) FILTER (WHERE p.deleted_at IS NULL) AS paper_count
     FROM collections c
     LEFT JOIN collection_papers cp ON cp.collection_id = c.id
     LEFT JOIN papers p ON p.id = cp.paper_id
     WHERE c.id = $1
     GROUP BY c.id`,
    [targetId]
  );
  return serializeCollection(out.rows[0]);
}

export async function deleteCollection(actor, collectionId) {
  const targetId = Number(collectionId);
  await withTransaction(async (client) => {
    const res = await client.query(`SELECT id, owner_id, parent_id, name FROM collections WHERE id = $1 FOR UPDATE`, [
      targetId,
    ]);
    const row = res.rows[0];
    if (!row) throw Errors.notFound('Collection not found.');
    if (Number(row.owner_id) !== actor.id) {
      throw Errors.forbidden('You do not own this collection.');
    }

    // Re-parent direct children to this collection's parent so children are preserved cleanly
    await client.query(`UPDATE collections SET parent_id = $1, updated_at = now() WHERE parent_id = $2`, [
      row.parent_id,
      targetId,
    ]);

    await client.query(`DELETE FROM collections WHERE id = $1`, [targetId]);

    await recordAudit(
      {
        actorId: actor.id,
        action: 'COLLECTION_DELETED',
        targetType: 'collection',
        targetId,
        beforeState: { name: row.name, parentId: row.parent_id },
      },
      client
    );
  });
  return { deleted: true, id: targetId };
}

export async function addPaperToCollection(actor, collectionId, paperId) {
  const cid = Number(collectionId);
  const pid = Number(paperId);

  await withTransaction(async (client) => {
    const col = await client.query(`SELECT id, owner_id FROM collections WHERE id = $1`, [cid]);
    if (!col.rows[0]) throw Errors.notFound('Collection not found.');
    if (Number(col.rows[0].owner_id) !== actor.id) throw Errors.forbidden();

    const paper = await client.query(`SELECT id, owner_id, deleted_at FROM papers WHERE id = $1`, [pid]);
    if (!paper.rows[0] || paper.rows[0].deleted_at) throw Errors.notFound('Paper not found.');
    if (Number(paper.rows[0].owner_id) !== actor.id) throw Errors.forbidden();

    await client.query(
      `INSERT INTO collection_papers (collection_id, paper_id)
       VALUES ($1, $2)
       ON CONFLICT (collection_id, paper_id) DO NOTHING`,
      [cid, pid]
    );
  });
  return { collectionId: cid, paperId: pid };
}

export async function removePaperFromCollection(actor, collectionId, paperId) {
  const cid = Number(collectionId);
  const pid = Number(paperId);

  await withTransaction(async (client) => {
    const col = await client.query(`SELECT id, owner_id FROM collections WHERE id = $1`, [cid]);
    if (!col.rows[0]) throw Errors.notFound('Collection not found.');
    if (Number(col.rows[0].owner_id) !== actor.id) throw Errors.forbidden();

    await client.query(
      `DELETE FROM collection_papers WHERE collection_id = $1 AND paper_id = $2`,
      [cid, pid]
    );
  });
  return { collectionId: cid, paperId: pid, removed: true };
}
