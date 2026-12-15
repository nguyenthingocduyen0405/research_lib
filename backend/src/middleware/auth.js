import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { Errors } from '../utils/errors.js';
import { pool } from '../db/pool.js';

export async function requireAuth(req, _res, next) {
  try {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : req.query.token
        ? String(req.query.token).trim()
        : '';

    if (!token) {
      throw Errors.unauthenticated();
    }

    let payload;
    try {
      payload = jwt.verify(token, env.jwtSecret);
    } catch (err) {
      if (err?.name === 'TokenExpiredError') {
        throw Errors.tokenExpired();
      }
      throw Errors.unauthenticated('Invalid authentication token.');
    }

    const userId = Number(payload.sub);
    const res = await pool.query(
      `SELECT id, email, name, role, preferred_language FROM users WHERE id = $1`,
      [userId]
    );
    if (!res.rows[0]) {
      throw Errors.unauthenticated('User account no longer exists.');
    }

    req.user = {
      id: Number(res.rows[0].id),
      email: res.rows[0].email,
      name: res.rows[0].name,
      role: res.rows[0].role,
      preferredLanguage: res.rows[0].preferred_language,
    };
    next();
  } catch (err) {
    next(err);
  }
}

export function requireAdmin(req, _res, next) {
  if (!req.user) {
    return next(Errors.unauthenticated());
  }
  if (req.user.role !== 'ADMIN') {
    return next(Errors.forbidden('Administrator privileges are required.'));
  }
  return next();
}
