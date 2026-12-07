'use strict';
const express = require('express');
const bcrypt = require('bcryptjs');
const { q, getSettings, saveSettings, audit } = require('./db');
const T = require('./time');
const { dashboard, alerts, docStatus, clampRange, messengerProfile, dailyReport, sedeSql } = require('./analytics');
const { CHECKS } = require('./checks');
const { exportXlsx } = require('./export');
const { changePassword } = require('./auth');

const r = express.Router();
const s = (v, max = 200) => (v == null ? null : String(v).trim().slice(0, max) || null);
const d = v => (T.isDate(v) ? v : null);
const id = v => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };
const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;
const USERNAME = /^[A-Za-z0-9._-]{3,40}$/;

// ---------- Alcance por sede ----------
// req.allowed: sedes a las que el admin tiene acceso (null = todas, administrador general)
// req.sedes:   sedes de la consulta actual (la sede elegida en el selector, o todas las permitidas)
r.use(async (req, res, next) => {
  if (req.user.super_admin) req.allowed = null;
  else {
    const { rows } = await q(`SELECT sede_id FROM admin_sedes WHERE user_id=$1`, [req.user.id]);
    req.allowed = rows.map(x => x.sede_id);
  }
  const sel = id(req.query.sede_id);
  if (sel && req.allowed && !req.allowed.includes(sel)) return res.status(403).json({ error: 'No tienes acceso a esa sede' });
  req.sedes = sel ? [sel] : req.allowed;
  next();
});
const canSede = (req, sid) => !req.allowed || (sid != null && req.allowed.includes(sid));
const superOnly = (req, res, next) => (req.user.super_admin ? next() : res.status(403).json({ error: 'Solo el administrador general puede hacer esto' }));

async function sedesVisibles(req, soloActivas) {
  const params = [];
  const { rows } = await q(`
    SELECT s.*, (SELECT count(*) FROM users u WHERE u.sede_id=s.id AND u.role='mensajero' AND u.active AND u.deleted_at IS NULL) AS mensajeros,
           (SELECT count(*) FROM admin_sedes a JOIN users u ON u.id=a.user_id WHERE a.sede_id=s.id AND u.deleted_at IS NULL) AS admins
    FROM sedes s WHERE true${soloActivas ? ' AND s.active' : ''}${sedeSql('s.id', req.allowed, params)}
    ORDER BY s.active DESC, s.nombre`, params);
  return rows;
}

// ---------- Panel ----------
r.get('/dashboard', async (req, res) => res.json(await dashboard(req.query.from, req.query.to, req.sedes)));
r.get('/alertas', async (req, res) => res.json(await alerts(req.query.from, req.query.to, req.sedes)));
r.get('/reporte-diario', async (req, res) => res.json(await dailyReport(req.query.fecha, req.sedes)));
r.get('/mensajeros/:id/perfil', async (req, res) => {
  const p = await messengerProfile(id(req.params.id), req.query.from, req.query.to, req.allowed);
  if (!p) return res.status(404).json({ error: 'Mensajero no encontrado' });
  res.json(p);
});
r.get('/meta', async (req, res) => {
  const sedes = await sedesVisibles(req, false);
  res.json({
    checks: CHECKS, hoy: T.bogota(), settings: await getSettings(),
    usuario: { id: req.user.id, nombre: req.user.full_name, username: req.user.username, super_admin: req.user.super_admin },
    sedes: sedes.map(x => ({ id: x.id, nombre: x.nombre, ciudad: x.ciudad, hora_limite: x.hora_limite, active: x.active })),
  });
});

// ---------- Sedes ----------
function sedePayload(b) {
  return {
    nombre: s(b.nombre, 80), codigo: s(b.codigo, 20), ciudad: s(b.ciudad, 80), direccion: s(b.direccion, 160),
    telefono: s(b.telefono, 30), email: s(b.email, 120), responsable: s(b.responsable, 120),
    hora_limite: HORA.test(b.hora_limite || '') ? b.hora_limite : null,
  };
}
r.get('/sedes', async (req, res) => res.json(await sedesVisibles(req, false)));

r.post('/sedes', superOnly, async (req, res) => {
  const p = sedePayload(req.body || {});
  if (!p.nombre) return res.status(400).json({ error: 'El nombre de la sede es obligatorio' });
  try {
    const { rows } = await q(`INSERT INTO sedes (nombre, codigo, ciudad, direccion, telefono, email, responsable, hora_limite)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`, [p.nombre, p.codigo, p.ciudad, p.direccion, p.telefono, p.email, p.responsable, p.hora_limite]);
    audit(req.user.id, 'sede_creada', { id: rows[0].id, nombre: p.nombre });
    res.status(201).json(rows[0]);
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Ya existe una sede con ese nombre' });
    throw e;
  }
});

r.put('/sedes/:id', async (req, res) => {
  const sid = id(req.params.id);
  if (!canSede(req, sid)) return res.status(403).json({ error: 'No tienes acceso a esa sede' });
  const b = req.body || {};
  const p = sedePayload(b);
  if (!p.nombre) return res.status(400).json({ error: 'El nombre de la sede es obligatorio' });
  // Solo el administrador general puede activar/desactivar
  const active = req.user.super_admin && typeof b.active === 'boolean' ? b.active : null;
  if (active === false) {
    const { rows: [c] } = await q(`SELECT count(*) AS n FROM users WHERE sede_id=$1 AND role='mensajero' AND deleted_at IS NULL`, [sid]);
    if (c.n) return res.status(409).json({ error: `La sede tiene ${c.n} mensajero(s). Muévelos a otra sede antes de desactivarla.` });
  }
  try {
    const { rows } = await q(`UPDATE sedes SET nombre=$2, codigo=$3, ciudad=$4, direccion=$5, telefono=$6, email=$7, responsable=$8, hora_limite=$9,
        active=COALESCE($10, active), updated_at=now() WHERE id=$1 RETURNING *`,
      [sid, p.nombre, p.codigo, p.ciudad, p.direccion, p.telefono, p.email, p.responsable, p.hora_limite, active]);
    if (!rows[0]) return res.status(404).json({ error: 'Sede no encontrada' });
    audit(req.user.id, 'sede_editada', { id: sid });
    res.json(rows[0]);
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Ya existe una sede con ese nombre' });
    throw e;
  }
});

r.delete('/sedes/:id', superOnly, async (req, res) => {
  const sid = id(req.params.id);
  const { rows: [c] } = await q(`SELECT
      (SELECT count(*) FROM users WHERE sede_id=$1 AND role='mensajero' AND deleted_at IS NULL) AS mensajeros,
      (SELECT count(*) FROM inspections WHERE sede_id=$1) AS inspecciones,
      (SELECT count(*) FROM sedes WHERE active) AS activas`, [sid]);
  if (c.mensajeros) return res.status(409).json({ error: `La sede tiene ${c.mensajeros} mensajero(s). Muévelos a otra sede primero.` });
  if (c.inspecciones) {
    await q(`UPDATE sedes SET active=false, updated_at=now() WHERE id=$1`, [sid]);
    audit(req.user.id, 'sede_desactivada', { id: sid });
    return res.json({ ok: true, modo: 'desactivada', inspecciones: c.inspecciones });
  }
  // Los mensajeros borrados que quedaron apuntando a la sede se desvinculan
  await q(`UPDATE users SET sede_id=NULL WHERE sede_id=$1`, [sid]);
  const { rowCount } = await q(`DELETE FROM sedes WHERE id=$1`, [sid]);
  if (!rowCount) return res.status(404).json({ error: 'Sede no encontrada' });
  audit(req.user.id, 'sede_borrada', { id: sid });
  res.json({ ok: true, modo: 'definitivo' });
});

// ---------- Administradores (solo administrador general) ----------
async function adminList() {
  const { rows } = await q(`
    SELECT u.id, u.username, u.full_name, u.telefono, u.super_admin, u.active, u.last_login_at, u.created_at,
      COALESCE(array_agg(a.sede_id) FILTER (WHERE a.sede_id IS NOT NULL), '{}') AS sedes
    FROM users u LEFT JOIN admin_sedes a ON a.user_id=u.id
    WHERE u.role='admin' AND u.deleted_at IS NULL GROUP BY u.id ORDER BY u.super_admin DESC, u.full_name`);
  return rows;
}
async function setAdminSedes(uid, sedes) {
  await q(`DELETE FROM admin_sedes WHERE user_id=$1`, [uid]);
  if (sedes.length) await q(`INSERT INTO admin_sedes (user_id, sede_id) SELECT $1, unnest($2::int[]) ON CONFLICT DO NOTHING`, [uid, sedes]);
}
const sedesIn = b => (Array.isArray(b.sedes) ? [...new Set(b.sedes.map(id).filter(Boolean))] : []);
async function supersActivos(excluir) {
  const { rows: [c] } = await q(`SELECT count(*) AS n FROM users WHERE role='admin' AND super_admin AND active AND deleted_at IS NULL AND id<>$1`, [excluir || 0]);
  return c.n;
}

r.get('/admins', superOnly, async (req, res) => res.json(await adminList()));

r.post('/admins', superOnly, async (req, res) => {
  const b = req.body || {};
  const username = s(b.username, 40), full_name = s(b.full_name, 120), sup = !!b.super_admin, sedes = sedesIn(b);
  if (!username || !USERNAME.test(username)) return res.status(400).json({ error: 'Usuario inválido: 3-40 caracteres (letras, números, punto, guion).' });
  if (!full_name) return res.status(400).json({ error: 'El nombre es obligatorio' });
  if (!b.password || String(b.password).length < 6) return res.status(400).json({ error: 'La contraseña debe tener al menos 6 caracteres' });
  if (!sup && !sedes.length) return res.status(400).json({ error: 'Asigna al menos una sede o márcalo como administrador general' });
  try {
    const { rows } = await q(`INSERT INTO users (username, password_hash, role, full_name, telefono, super_admin) VALUES ($1,$2,'admin',$3,$4,$5) RETURNING id`,
      [username, await bcrypt.hash(String(b.password), 10), full_name, s(b.telefono, 30), sup]);
    await setAdminSedes(rows[0].id, sup ? [] : sedes);
    audit(req.user.id, 'admin_creado', { id: rows[0].id, username, super_admin: sup, sedes });
    res.status(201).json({ id: rows[0].id });
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Ese usuario ya existe' });
    throw e;
  }
});

r.put('/admins/:id', superOnly, async (req, res) => {
  const uid = id(req.params.id), b = req.body || {};
  const full_name = s(b.full_name, 120), username = s(b.username, 40), sup = !!b.super_admin, active = b.active !== false, sedes = sedesIn(b);
  if (!full_name) return res.status(400).json({ error: 'El nombre es obligatorio' });
  if (username && !USERNAME.test(username)) return res.status(400).json({ error: 'Usuario inválido' });
  if (uid === req.user.id && (!sup || !active)) return res.status(400).json({ error: 'No puedes quitarte el rol de administrador general ni desactivarte a ti mismo' });
  if ((!sup || !active) && !(await supersActivos(uid))) return res.status(400).json({ error: 'Debe quedar al menos un administrador general activo' });
  if (!sup && !sedes.length) return res.status(400).json({ error: 'Asigna al menos una sede o márcalo como administrador general' });
  try {
    const { rowCount } = await q(`UPDATE users SET full_name=$2, username=COALESCE($3, username), telefono=$4, super_admin=$5, active=$6,
        token_version = token_version + CASE WHEN $6 = false AND active THEN 1 ELSE 0 END, updated_at=now()
      WHERE id=$1 AND role='admin' AND deleted_at IS NULL`, [uid, full_name, username, s(b.telefono, 30), sup, active]);
    if (!rowCount) return res.status(404).json({ error: 'Administrador no encontrado' });
    await setAdminSedes(uid, sup ? [] : sedes);
    audit(req.user.id, 'admin_editado', { id: uid, super_admin: sup, sedes });
    res.json({ ok: true });
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Ese usuario ya existe' });
    throw e;
  }
});

r.post('/admins/:id/password', superOnly, async (req, res) => {
  const uid = id(req.params.id), pass = String((req.body || {}).password || '');
  if (pass.length < 6) return res.status(400).json({ error: 'La contraseña debe tener al menos 6 caracteres' });
  const { rowCount } = await q(`UPDATE users SET password_hash=$2, token_version=token_version+1, updated_at=now() WHERE id=$1 AND role='admin' AND deleted_at IS NULL`,
    [uid, await bcrypt.hash(pass, 10)]);
  if (!rowCount) return res.status(404).json({ error: 'Administrador no encontrado' });
  audit(req.user.id, 'password_admin_reseteada', { id: uid });
  res.json({ ok: true });
});

r.delete('/admins/:id', superOnly, async (req, res) => {
  const uid = id(req.params.id);
  if (uid === req.user.id) return res.status(400).json({ error: 'No puedes borrarte a ti mismo' });
  const { rows: [a] } = await q(`SELECT super_admin FROM users WHERE id=$1 AND role='admin' AND deleted_at IS NULL`, [uid]);
  if (!a) return res.status(404).json({ error: 'Administrador no encontrado' });
  if (a.super_admin && !(await supersActivos(uid))) return res.status(400).json({ error: 'Debe quedar al menos un administrador general activo' });
  await q(`DELETE FROM users WHERE id=$1`, [uid]);
  audit(req.user.id, 'admin_borrado', { id: uid });
  res.json({ ok: true });
});

// ---------- Mensajeros ----------
const USER_COLS = `u.id, u.username, u.full_name, u.documento, u.telefono, u.area, u.placa, u.marca, u.modelo, u.responsable,
  u.licencia_vence, u.soat_vence, u.tecno_vence, u.active, u.last_login_at, u.created_at, u.sede_id`;

/** Mensajero dentro del alcance del admin, o null. */
async function ownMessenger(req, uid) {
  const { rows: [u] } = await q(`SELECT id, sede_id FROM users WHERE id=$1 AND role='mensajero' AND deleted_at IS NULL`, [uid]);
  return u && canSede(req, u.sede_id) ? u : null;
}

r.get('/mensajeros', async (req, res) => {
  const settings = await getSettings();
  const hoy = T.today();
  const params = [hoy];
  const { rows } = await q(`
    SELECT ${USER_COLS}, s.nombre AS sede,
      (SELECT max(fecha) FROM inspections i WHERE i.user_id=u.id) AS ultima_inspeccion,
      EXISTS (SELECT 1 FROM inspections i WHERE i.user_id=u.id AND i.fecha=$1) AS hizo_hoy
    FROM users u LEFT JOIN sedes s ON s.id=u.sede_id
    WHERE u.role='mensajero' AND u.deleted_at IS NULL${sedeSql('u.sede_id', req.sedes, params)}
    ORDER BY u.active DESC, u.full_name`, params);
  res.json(rows.map(u => ({ ...u, documentos: docStatus(u, settings, hoy) })));
});

function userPayload(b) {
  return {
    full_name: s(b.full_name, 120), documento: s(b.documento, 30), telefono: s(b.telefono, 30), area: s(b.area, 80),
    placa: s(b.placa, 12) ? s(b.placa, 12).toUpperCase().replace(/\s+/g, '') : null,
    marca: s(b.marca, 40), modelo: s(b.modelo, 40), responsable: s(b.responsable, 120),
    licencia_vence: d(b.licencia_vence), soat_vence: d(b.soat_vence), tecno_vence: d(b.tecno_vence),
    sede_id: id(b.sede_id),
  };
}

async function checkSedeDestino(req, sid) {
  if (!sid) return 'Elige la sede del mensajero';
  if (!canSede(req, sid)) return 'No tienes acceso a esa sede';
  const { rows: [x] } = await q(`SELECT active FROM sedes WHERE id=$1`, [sid]);
  if (!x) return 'Sede no encontrada';
  if (!x.active) return 'Esa sede está desactivada';
  return null;
}

r.post('/mensajeros', async (req, res) => {
  const b = req.body || {};
  const username = s(b.username, 40);
  const p = userPayload(b);
  if (!p.sede_id && req.allowed && req.allowed.length === 1) p.sede_id = req.allowed[0];
  if (!username || !USERNAME.test(username)) return res.status(400).json({ error: 'Usuario inválido: 3-40 caracteres (letras, números, punto, guion).' });
  if (!p.full_name) return res.status(400).json({ error: 'El nombre es obligatorio' });
  if (!b.password || String(b.password).length < 6) return res.status(400).json({ error: 'La contraseña debe tener al menos 6 caracteres' });
  const err = await checkSedeDestino(req, p.sede_id);
  if (err) return res.status(400).json({ error: err });
  try {
    const { rows } = await q(`
      INSERT INTO users (username, password_hash, role, full_name, documento, telefono, area, placa, marca, modelo, responsable, licencia_vence, soat_vence, tecno_vence, sede_id)
      VALUES ($1,$2,'mensajero',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
      [username, await bcrypt.hash(String(b.password), 10), p.full_name, p.documento, p.telefono, p.area, p.placa, p.marca, p.modelo, p.responsable, p.licencia_vence, p.soat_vence, p.tecno_vence, p.sede_id]);
    audit(req.user.id, 'mensajero_creado', { id: rows[0].id, username, sede_id: p.sede_id });
    res.status(201).json({ id: rows[0].id });
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Ese usuario ya existe' });
    throw e;
  }
});

r.put('/mensajeros/:id', async (req, res) => {
  const uid = id(req.params.id);
  const cur = await ownMessenger(req, uid);
  if (!cur) return res.status(404).json({ error: 'Mensajero no encontrado' });
  const b = req.body || {};
  const p = userPayload(b);
  if (!p.full_name) return res.status(400).json({ error: 'El nombre es obligatorio' });
  if (!p.sede_id) p.sede_id = cur.sede_id;
  if (p.sede_id !== cur.sede_id) { const err = await checkSedeDestino(req, p.sede_id); if (err) return res.status(400).json({ error: err }); }
  const username = s(b.username, 40);
  if (username && !USERNAME.test(username)) return res.status(400).json({ error: 'Usuario inválido' });
  try {
    await q(`
      UPDATE users SET full_name=$2, documento=$3, telefono=$4, area=$5, placa=$6, marca=$7, modelo=$8, responsable=$9,
        licencia_vence=$10, soat_vence=$11, tecno_vence=$12, active=$13, username=COALESCE($14, username), sede_id=$15,
        token_version = token_version + CASE WHEN $13 = false AND active THEN 1 ELSE 0 END, updated_at=now()
      WHERE id=$1`,
      [uid, p.full_name, p.documento, p.telefono, p.area, p.placa, p.marca, p.modelo, p.responsable,
        p.licencia_vence, p.soat_vence, p.tecno_vence, b.active !== false, username, p.sede_id]);
    audit(req.user.id, 'mensajero_editado', { id: uid, sede_id: p.sede_id });
    res.json({ ok: true });
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Ese usuario ya existe' });
    throw e;
  }
});

r.post('/mensajeros/:id/password', async (req, res) => {
  const uid = id(req.params.id);
  if (!(await ownMessenger(req, uid))) return res.status(404).json({ error: 'Mensajero no encontrado' });
  const pass = String((req.body || {}).password || '');
  if (pass.length < 6) return res.status(400).json({ error: 'La contraseña debe tener al menos 6 caracteres' });
  await q(`UPDATE users SET password_hash=$2, token_version=token_version+1, updated_at=now() WHERE id=$1`, [uid, await bcrypt.hash(pass, 10)]);
  audit(req.user.id, 'password_reseteada', { id: uid });
  res.json({ ok: true });
});

// Borrar: si tiene inspecciones se conserva el historial (registro legal) y solo se retira el usuario.
r.delete('/mensajeros/:id', async (req, res) => {
  const uid = id(req.params.id);
  if (!(await ownMessenger(req, uid))) return res.status(404).json({ error: 'Mensajero no encontrado' });
  const { rows: [c] } = await q(`SELECT count(*) AS n FROM inspections WHERE user_id=$1`, [uid]);
  if (c.n === 0) {
    await q(`DELETE FROM hallazgos WHERE user_id=$1`, [uid]);
    await q(`DELETE FROM users WHERE id=$1 AND role='mensajero'`, [uid]);
    audit(req.user.id, 'mensajero_borrado', { id: uid, modo: 'definitivo' });
    return res.json({ ok: true, modo: 'definitivo' });
  }
  await q(`UPDATE users SET deleted_at=now(), active=false, token_version=token_version+1 WHERE id=$1`, [uid]);
  audit(req.user.id, 'mensajero_borrado', { id: uid, modo: 'historial_conservado', inspecciones: c.n });
  res.json({ ok: true, modo: 'historial_conservado', inspecciones: c.n });
});

// ---------- Inspecciones ----------
function inspFilters(qs, sedes) {
  const { from, to } = clampRange(qs.from, qs.to);
  const where = ['i.fecha BETWEEN $1 AND $2'], params = [from, to];
  if (id(qs.user_id)) { params.push(id(qs.user_id)); where.push(`i.user_id=$${params.length}`); }
  if (['Apto', 'Apto con Observaciones', 'No Apto'].includes(qs.resultado)) { params.push(qs.resultado); where.push(`i.resultado=$${params.length}`); }
  if (qs.tarde === '1') where.push('i.tarde');
  if (s(qs.placa)) { params.push(`%${s(qs.placa).toUpperCase()}%`); where.push(`i.placa LIKE $${params.length}`); }
  const extra = sedeSql('i.sede_id', sedes, params);
  return { where: where.join(' AND ') + extra, params, from, to };
}

r.get('/inspecciones', async (req, res) => {
  const f = inspFilters(req.query, req.sedes);
  const limit = Math.min(Number(req.query.limit) || 50, 200);
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  const [{ rows }, { rows: [t] }] = await Promise.all([
    q(`SELECT i.id, i.fecha, i.hora_local, i.tarde, i.full_name, i.placa, i.resultado, i.tipo_hallazgo, i.fallas, i.hallazgo, s.nombre AS sede
       FROM inspections i LEFT JOIN sedes s ON s.id=i.sede_id WHERE ${f.where} ORDER BY i.fecha DESC, i.hora_local DESC LIMIT ${limit} OFFSET ${offset}`, f.params),
    q(`SELECT count(*) AS n FROM inspections i WHERE ${f.where}`, f.params),
  ]);
  res.json({ total: t.n, rows, rango: { from: f.from, to: f.to } });
});

r.get('/inspecciones/:id', async (req, res) => {
  const { rows } = await q(`
    SELECT i.*, u.documento, u.telefono, u.username, s.nombre AS sede, s.ciudad AS sede_ciudad,
      to_char(i.submitted_at AT TIME ZONE 'America/Bogota', 'YYYY-MM-DD HH24:MI:SS') AS registrado
    FROM inspections i JOIN users u ON u.id=i.user_id LEFT JOIN sedes s ON s.id=i.sede_id WHERE i.id=$1`, [id(req.params.id)]);
  if (!rows[0] || !canSede(req, rows[0].sede_id)) return res.status(404).json({ error: 'No encontrada' });
  const { rows: hallazgos } = await q(`SELECT * FROM hallazgos WHERE inspection_id=$1 ORDER BY id`, [rows[0].id]);
  res.json({ ...rows[0], hallazgos, empresa: (await getSettings()).empresa });
});

r.delete('/inspecciones/:id', async (req, res) => {
  const iid = id(req.params.id);
  const { rows: [x] } = await q(`SELECT sede_id FROM inspections WHERE id=$1`, [iid]);
  if (!x || !canSede(req, x.sede_id)) return res.status(404).json({ error: 'No encontrada' });
  const { rows } = await q(`DELETE FROM inspections WHERE id=$1 RETURNING user_id, fecha`, [iid]);
  audit(req.user.id, 'inspeccion_borrada', { id: iid, ...rows[0] });
  res.json({ ok: true });
});

r.get('/export.xlsx', async (req, res) => {
  const f = inspFilters(req.query, req.sedes);
  await exportXlsx(res, f);
});

// ---------- Hallazgos ----------
r.get('/hallazgos', async (req, res) => {
  const params = [], where = ['true'];
  if (['Abierto', 'En proceso', 'Cerrado'].includes(req.query.estado)) { params.push(req.query.estado); where.push(`h.estado=$${params.length}`); }
  else if (req.query.estado === 'pendientes') where.push(`h.estado<>'Cerrado'`);
  if (req.query.vencidos === '1') { params.push(T.today()); where.push(`h.estado<>'Cerrado' AND h.fecha_compromiso < $${params.length}`); }
  const extra = sedeSql('h.sede_id', req.sedes, params);
  const { rows } = await q(`
    SELECT h.*, u.full_name, s.nombre AS sede FROM hallazgos h JOIN users u ON u.id=h.user_id LEFT JOIN sedes s ON s.id=h.sede_id
    WHERE ${where.join(' AND ')}${extra}
    ORDER BY (h.estado='Cerrado'), h.fecha_compromiso NULLS LAST, h.id DESC LIMIT 300`, params);
  res.json(rows);
});

r.put('/hallazgos/:id', async (req, res) => {
  const hid = id(req.params.id);
  const { rows: [x] } = await q(`SELECT sede_id FROM hallazgos WHERE id=$1`, [hid]);
  if (!x || !canSede(req, x.sede_id)) return res.status(404).json({ error: 'No encontrado' });
  const b = req.body || {};
  const estado = ['Abierto', 'En proceso', 'Cerrado'].includes(b.estado) ? b.estado : 'Abierto';
  const { rows } = await q(`
    UPDATE hallazgos SET accion_requerida=$2, responsable=$3, fecha_compromiso=$4, estado=$5,
      cerrado_at = CASE WHEN $5='Cerrado' THEN COALESCE(cerrado_at, now()) ELSE NULL END, updated_at=now()
    WHERE id=$1 RETURNING *`,
    [hid, s(b.accion_requerida, 1000), s(b.responsable, 120), d(b.fecha_compromiso), estado]);
  audit(req.user.id, 'hallazgo_editado', { id: hid, estado });
  res.json(rows[0]);
});

// ---------- Ajustes generales ----------
r.get('/ajustes', async (req, res) => {
  const y = Number(T.today().slice(0, 4));
  const fest = [...T.holidays(y).entries(), ...T.holidays(y + 1).entries()].map(([fecha, nombre]) => ({ fecha, nombre }));
  res.json({ settings: await getSettings(), festivos: fest });
});

r.put('/ajustes', superOnly, async (req, res) => {
  const b = req.body || {};
  const cur = await getSettings();
  const hora = HORA.test(b.hora_limite) ? b.hora_limite : cur.hora_limite;
  const dias = Array.isArray(b.dias_laborales) ? [...new Set(b.dias_laborales.map(Number).filter(n => n >= 0 && n <= 6))].sort() : cur.dias_laborales;
  const next = {
    ...cur,
    empresa: b.empresa !== undefined ? (s(b.empresa, 120) || '') : cur.empresa,
    hora_limite: hora,
    dias_laborales: dias,
    usar_festivos: b.usar_festivos !== undefined ? !!b.usar_festivos : cur.usar_festivos,
    dias_no_laborales: Array.isArray(b.dias_no_laborales) ? [...new Set(b.dias_no_laborales.filter(T.isDate))].sort() : cur.dias_no_laborales,
    dias_aviso_docs: Math.min(Math.max(Number(b.dias_aviso_docs) || cur.dias_aviso_docs, 1), 180),
    dias_compromiso_menor: Math.min(Math.max(Number(b.dias_compromiso_menor) || cur.dias_compromiso_menor, 0), 60),
  };
  await saveSettings(next);
  audit(req.user.id, 'ajustes', next);
  res.json(next);
});

r.post('/password', changePassword);

module.exports = r;
