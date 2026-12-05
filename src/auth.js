'use strict';
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { q, audit } = require('./db');

let SECRET = process.env.JWT_SECRET;
if (!SECRET || SECRET.length < 16) {
  SECRET = crypto.randomBytes(32).toString('hex');
  console.warn('[auth] JWT_SECRET no definido: se usa uno temporal. Las sesiones se cerrarán al reiniciar y NO funcionará con varias réplicas. Defina JWT_SECRET.');
}
const COOKIE = 'sid';
const MAX_AGE_DAYS = Number(process.env.SESSION_DAYS || 30);

function issue(res, req, user) {
  const token = jwt.sign({ uid: user.id, v: user.token_version }, SECRET, { expiresIn: `${MAX_AGE_DAYS}d` });
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: req.secure,
    maxAge: MAX_AGE_DAYS * 864e5,
    path: '/',
  });
}

async function loadUser(req) {
  const token = req.cookies && req.cookies[COOKIE];
  if (!token) return null;
  try {
    const p = jwt.verify(token, SECRET);
    const { rows } = await q(
      `SELECT * FROM users WHERE id=$1 AND active AND deleted_at IS NULL AND token_version=$2`, [p.uid, p.v]);
    return rows[0] || null;
  } catch { return null; }
}

const requireRole = role => async (req, res, next) => {
  try {
    const u = await loadUser(req);
    if (!u) return res.status(401).json({ error: 'Sesión expirada. Ingresa de nuevo.' });
    if (role && u.role !== role) return res.status(403).json({ error: 'No autorizado' });
    req.user = u;
    next();
  } catch (e) { next(e); }
};

// Límite simple de intentos de ingreso (por instancia)
const attempts = new Map();
function tooMany(key) {
  const now = Date.now(), a = attempts.get(key);
  if (!a || now - a.t > 15 * 60e3) return false;
  return a.n >= 8;
}
function fail(key) {
  const now = Date.now(), a = attempts.get(key);
  if (!a || now - a.t > 15 * 60e3) attempts.set(key, { n: 1, t: now }); else a.n++;
  if (attempts.size > 10000) attempts.clear();
}

async function login(req, res) {
  const username = String((req.body || {}).username || '').trim();
  const password = String((req.body || {}).password || '');
  const key = `${req.ip}|${username.toLowerCase()}`;
  if (tooMany(key)) return res.status(429).json({ error: 'Demasiados intentos. Espera 15 minutos.' });
  const { rows } = await q(`SELECT * FROM users WHERE lower(username)=lower($1) AND deleted_at IS NULL`, [username]);
  const u = rows[0];
  if (!u || !(await bcrypt.compare(password, u.password_hash))) {
    fail(key);
    return res.status(401).json({ error: 'Usuario o contraseña incorrectos' });
  }
  if (!u.active) return res.status(403).json({ error: 'Usuario inactivo. Contacta al administrador.' });
  attempts.delete(key);
  await q('UPDATE users SET last_login_at=now() WHERE id=$1', [u.id]);
  issue(res, req, u);
  audit(u.id, 'login');
  res.json({ role: u.role, redirect: u.role === 'admin' ? '/admin' : '/m' });
}

function logout(req, res) {
  res.clearCookie(COOKIE, { path: '/' });
  res.json({ ok: true });
}

async function changePassword(req, res) {
  const { actual, nueva } = req.body || {};
  if (!nueva || String(nueva).length < 6) return res.status(400).json({ error: 'La nueva contraseña debe tener al menos 6 caracteres' });
  if (!(await bcrypt.compare(String(actual || ''), req.user.password_hash)))
    return res.status(400).json({ error: 'La contraseña actual no es correcta' });
  const { rows } = await q(
    `UPDATE users SET password_hash=$1, token_version=token_version+1, updated_at=now() WHERE id=$2 RETURNING *`,
    [await bcrypt.hash(String(nueva), 10), req.user.id]);
  issue(res, req, rows[0]);
  audit(req.user.id, 'cambio_password');
  res.json({ ok: true });
}

module.exports = { requireRole, loadUser, login, logout, changePassword };
