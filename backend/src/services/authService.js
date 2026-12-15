import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { pool, withTransaction } from '../db/pool.js';
import { env } from '../config/env.js';
import { Errors } from '../utils/errors.js';
import { normalizeEmail } from '../utils/normalizers.js';
import { recordAudit } from './auditService.js';

const BCRYPT_ROUNDS = 10;

function signToken(user) {
  return jwt.sign(
    {
      sub: Number(user.id),
      email: user.email,
      role: user.role,
    },
    env.jwtSecret,
    { expiresIn: env.jwtExpiresIn }
  );
}

function serializeUser(row) {
  return {
    id: Number(row.id),
    email: row.email,
    name: row.name,
    role: row.role,
    preferredLanguage: row.preferred_language,
    quotaBytes: row.quota_bytes !== undefined ? Number(row.quota_bytes) : undefined,
    usedBytes: row.used_bytes !== undefined ? Number(row.used_bytes) : undefined,
    createdAt: row.created_at,
  };
}

export async function signup({ email, password, name, preferredLanguage = 'ko' }) {
  const normalized = normalizeEmail(email);
  if (!normalized || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
    throw Errors.validation('Please provide a valid email address.');
  }
  if (!password || String(password).length < 8) {
    throw Errors.validation('Password must be at least 8 characters long.');
  }
  const cleanName = String(name || '').trim();
  if (!cleanName || cleanName.length > 80) {
    throw Errors.validation('Name is required (1-80 characters).');
  }
  const lang = ['ko', 'en', 'vi'].includes(preferredLanguage) ? preferredLanguage : 'ko';

  const passwordHash = await bcrypt.hash(String(password), BCRYPT_ROUNDS);

  let createdUser;
  try {
    createdUser = await withTransaction(async (client) => {
      const userRes = await client.query(
        `INSERT INTO users (email, password_hash, name, role, preferred_language)
         VALUES ($1, $2, $3, 'USER', $4)
         RETURNING id, email, name, role, preferred_language, created_at`,
        [normalized, passwordHash, cleanName, lang]
      );
      const user = userRes.rows[0];

      await client.query(
        `INSERT INTO storage_quotas (user_id, quota_bytes, used_bytes)
         VALUES ($1, $2, 0)`,
        [user.id, env.defaultQuotaBytes]
      );

      await recordAudit(
        {
          actorId: user.id,
          action: 'USER_SIGNUP',
          targetType: 'user',
          targetId: user.id,
          afterState: { email: user.email, role: user.role },
        },
        client
      );

      return {
        ...user,
        quota_bytes: env.defaultQuotaBytes,
        used_bytes: 0,
      };
    });
  } catch (err) {
    if (err?.code === '23505') {
      throw Errors.duplicateEmail();
    }
    throw err;
  }

  const user = serializeUser(createdUser);
  const token = signToken(user);
  return { user, token };
}

export async function login({ email, password }) {
  const normalized = normalizeEmail(email);
  if (!normalized || !password) {
    throw Errors.validation('Email and password are required.');
  }

  const res = await pool.query(
    `SELECT u.id, u.email, u.password_hash, u.name, u.role, u.preferred_language, u.created_at,
            q.quota_bytes, q.used_bytes
     FROM users u
     LEFT JOIN storage_quotas q ON q.user_id = u.id
     WHERE u.email = $1`,
    [normalized]
  );

  const row = res.rows[0];
  if (!row) {
    throw Errors.invalidCredentials();
  }

  const ok = await bcrypt.compare(String(password), row.password_hash);
  if (!ok) {
    throw Errors.invalidCredentials();
  }

  const user = serializeUser(row);
  const token = signToken(user);

  await recordAudit({
    actorId: user.id,
    action: 'USER_LOGIN',
    targetType: 'user',
    targetId: user.id,
  });

  return { user, token };
}

export async function getMe(userId) {
  const res = await pool.query(
    `SELECT u.id, u.email, u.name, u.role, u.preferred_language, u.created_at,
            q.quota_bytes, q.used_bytes
     FROM users u
     LEFT JOIN storage_quotas q ON q.user_id = u.id
     WHERE u.id = $1`,
    [userId]
  );
  if (!res.rows[0]) {
    throw Errors.notFound('User not found.');
  }
  return serializeUser(res.rows[0]);
}

export async function updateMe(userId, { name, preferredLanguage, currentPassword, newPassword }) {
  const updated = await withTransaction(async (client) => {
    const existingRes = await client.query(
      `SELECT id, email, password_hash, name, role, preferred_language, created_at
       FROM users WHERE id = $1 FOR UPDATE`,
      [userId]
    );
    const existing = existingRes.rows[0];
    if (!existing) throw Errors.notFound('User not found.');

    const nextName = name !== undefined ? String(name).trim() : existing.name;
    if (!nextName || nextName.length > 80) {
      throw Errors.validation('Name must be between 1 and 80 characters.');
    }

    let nextLang = existing.preferred_language;
    if (preferredLanguage !== undefined) {
      if (!['ko', 'en', 'vi'].includes(preferredLanguage)) {
        throw Errors.validation('Language must be "ko", "en", or "vi".');
      }
      nextLang = preferredLanguage;
    }

    let nextHash = existing.password_hash;
    if (newPassword !== undefined && newPassword !== '') {
      if (!currentPassword) {
        throw Errors.validation('Current password is required to change password.');
      }
      const match = await bcrypt.compare(String(currentPassword), existing.password_hash);
      if (!match) {
        throw Errors.validation('Current password is incorrect.');
      }
      if (String(newPassword).length < 8) {
        throw Errors.validation('New password must be at least 8 characters long.');
      }
      nextHash = await bcrypt.hash(String(newPassword), BCRYPT_ROUNDS);
    }

    await client.query(
      `UPDATE users
       SET name = $1, preferred_language = $2, password_hash = $3, updated_at = now()
       WHERE id = $4`,
      [nextName, nextLang, nextHash, userId]
    );

    await recordAudit(
      {
        actorId: userId,
        action: 'USER_PROFILE_UPDATED',
        targetType: 'user',
        targetId: userId,
      },
      client
    );

    return userId;
  });

  return getMe(updated);
}

export async function logout(userId) {
  await recordAudit({
    actorId: userId,
    action: 'USER_LOGOUT',
    targetType: 'user',
    targetId: userId,
  });
  return { loggedOut: true };
}
