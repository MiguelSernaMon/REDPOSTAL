'use strict';
const express = require('express');
const bcrypt = require('bcryptjs');
const { q, getSettings, saveSettings, audit } = require('./db');
const T = require('./time');
const { dashboard, alerts, docStatus, clampRange, messengerProfile, dailyReport } = require('./analytics');
const { CHECKS } = require('./checks');
const { exportXlsx } = require('./export');
const { changePassword } = require('./auth');

const r = express.Router();
const s = (v, max = 200) => (v == null ? null : String(v).trim().slice(0, max) || null);
const d = v => (T.isDate(v) ? v : null);
const id = v => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };

// ---------- Panel ----------
r.get('/dashboard', async (req, res) => res.json(await dashboard(req.query.from, req.query.to)));
r.get('/alertas', async (req, res) => res.json(await alerts(req.query.from, req.query.to)));
r.get('/reporte-diario', async (req, res) => res.json(await dailyReport(req.query.fecha)));
r.get('/mensajeros/:id/perfil', async (req, res) => {
  const p = await messengerProfile(id(req.params.id), req.query.from, req.query.to);
  if (!p) return res.status(404).json({ error: 'Mensajero no encontrado' });
  res.json(p);
});
r.get('/meta', async (req, res) => res.json({ checks: CHECKS, hoy: T.bogota(), settings: await getSettings(), usuario: { nombre: req.user.full_name, username: req.user.username } }));

// ---------- Mensajeros ----------
const USER_COLS = `id, username, full_name, documento, telefono, area, placa, marca, modelo, responsable,
  licencia_vence, soat_vence, tecno_vence, active, last_login_at, created_at`;

r.get('/mensajeros', async (req, res) => {
  const settings = await getSettings();
  const hoy = T.today();
  const { rows } = await q(`
    SELECT ${USER_COLS},
      (SELECT max(fecha) FROM inspections i WHERE i.user_id=u.id) AS ultima_inspeccion,
      EXISTS (SELECT 1 FROM inspections i WHERE i.user_id=u.id AND i.fecha=$1) AS hizo_hoy
    FROM users u WHERE role='mensajero' AND deleted_at IS NULL ORDER BY active DESC, full_name`, [hoy]);
  res.json(rows.map(u => ({ ...u, documentos: docStatus(u, settings, hoy) })));
});

function userPayload(b) {
  return {
    full_name: s(b.full_name, 120), documento: s(b.documento, 30), telefono: s(b.telefono, 30), area: s(b.area, 80),
    placa: s(b.placa, 12) ? s(b.placa, 12).toUpperCase().replace(/\s+/g, '') : null,
    marca: s(b.marca, 40), modelo: s(b.modelo, 40), responsable: s(b.responsable, 120),
    licencia_vence: d(b.licencia_vence), soat_vence: d(b.soat_vence), tecno_vence: d(b.tecno_vence),
  };
}

r.post('/mensajeros', async (req, res) => {
  const b = req.body || {};
  const username = s(b.username, 40);
  const p = userPayload(b);
  if (!username || !/^[A-Za-z0-9._-]{3,40}$/.test(username)) return res.status(400).json({ error: 'Usuario inválido: 3-40 caracteres (letras, números, punto, guion).' });
  if (!p.full_name) return res.status(400).json({ error: 'El nombre es obligatorio' });
  if (!b.password || String(b.password).length < 6) return res.status(400).json({ error: 'La contraseña debe tener al menos 6 caracteres' });
  try {
    const { rows } = await q(`
      INSERT INTO users (username, password_hash, role, full_name, documento, telefono, area, placa, marca, modelo, responsable, licencia_vence, soat_vence, tecno_vence)
      VALUES ($1,$2,'mensajero',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING ${USER_COLS}`,
      [username, await bcrypt.hash(String(b.password), 10), p.full_name, p.documento, p.telefono, p.area, p.placa, p.marca, p.modelo, p.responsable, p.licencia_vence, p.soat_vence, p.tecno_vence]);
    audit(req.user.id, 'mensajero_creado', { id: rows[0].id, username });
    res.status(201).json(rows[0]);
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Ese usuario ya existe' });
    throw e;
  }
});

r.put('/mensajeros/:id', async (req, res) => {
  const uid = id(req.params.id);
  const b = req.body || {};
  const p = userPayload(b);
  if (!p.full_name) return res.status(400).json({ error: 'El nombre es obligatorio' });
  const username = s(b.username, 40);
  if (username && !/^[A-Za-z0-9._-]{3,40}$/.test(username)) return res.status(400).json({ error: 'Usuario inválido' });
  try {
    const { rows } = await q(`
      UPDATE users SET full_name=$2, documento=$3, telefono=$4, area=$5, placa=$6, marca=$7, modelo=$8, responsable=$9,
        licencia_vence=$10, soat_vence=$11, tecno_vence=$12, active=$13, username=COALESCE($14, username),
        token_version = token_version + CASE WHEN $13 = false AND active THEN 1 ELSE 0 END, updated_at=now()
      WHERE id=$1 AND role='mensajero' AND deleted_at IS NULL RETURNING ${USER_COLS}`,
      [uid, p.full_name, p.documento, p.telefono, p.area, p.placa, p.marca, p.modelo, p.responsable,
        p.licencia_vence, p.soat_vence, p.tecno_vence, b.active !== false, username]);
    if (!rows[0]) return res.status(404).json({ error: 'Mensajero no encontrado' });
    audit(req.user.id, 'mensajero_editado', { id: uid });
    res.json(rows[0]);
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Ese usuario ya existe' });
    throw e;
  }
});

r.post('/mensajeros/:id/password', async (req, res) => {
  const uid = id(req.params.id);
  const pass = String((req.body || {}).password || '');
  if (pass.length < 6) return res.status(400).json({ error: 'La contraseña debe tener al menos 6 caracteres' });
  const { rowCount } = await q(`UPDATE users SET password_hash=$2, token_version=token_version+1, updated_at=now() WHERE id=$1 AND role='mensajero' AND deleted_at IS NULL`,
    [uid, await bcrypt.hash(pass, 10)]);
  if (!rowCount) return res.status(404).json({ error: 'Mensajero no encontrado' });
  audit(req.user.id, 'password_reseteada', { id: uid });
  res.json({ ok: true });
});

// Borrar: si tiene inspecciones se conserva el historial (registro legal) y solo se retira el usuario.
r.delete('/mensajeros/:id', async (req, res) => {
  const uid = id(req.params.id);
  const { rows: [c] } = await q(`SELECT count(*) AS n FROM inspections WHERE user_id=$1`, [uid]);
  if (c.n === 0) {
    await q(`DELETE FROM hallazgos WHERE user_id=$1`, [uid]);
    const { rowCount } = await q(`DELETE FROM users WHERE id=$1 AND role='mensajero'`, [uid]);
    if (!rowCount) return res.status(404).json({ error: 'Mensajero no encontrado' });
    audit(req.user.id, 'mensajero_borrado', { id: uid, modo: 'definitivo' });
    return res.json({ ok: true, modo: 'definitivo' });
  }
  const { rowCount } = await q(`UPDATE users SET deleted_at=now(), active=false, token_version=token_version+1 WHERE id=$1 AND role='mensajero' AND deleted_at IS NULL`, [uid]);
  if (!rowCount) return res.status(404).json({ error: 'Mensajero no encontrado' });
  audit(req.user.id, 'mensajero_borrado', { id: uid, modo: 'historial_conservado', inspecciones: c.n });
  res.json({ ok: true, modo: 'historial_conservado', inspecciones: c.n });
});

// ---------- Inspecciones ----------
function inspFilters(qs) {
  const { from, to } = clampRange(qs.from, qs.to);
  const where = ['i.fecha BETWEEN $1 AND $2'], params = [from, to];
  if (id(qs.user_id)) { params.push(id(qs.user_id)); where.push(`i.user_id=$${params.length}`); }
  if (['Apto', 'Apto con Observaciones', 'No Apto'].includes(qs.resultado)) { params.push(qs.resultado); where.push(`i.resultado=$${params.length}`); }
  if (qs.tarde === '1') where.push('i.tarde');
  if (s(qs.placa)) { params.push(`%${s(qs.placa).toUpperCase()}%`); where.push(`i.placa LIKE $${params.length}`); }
  return { where: where.join(' AND '), params, from, to };
}

r.get('/inspecciones', async (req, res) => {
  const f = inspFilters(req.query);
  const limit = Math.min(Number(req.query.limit) || 50, 200);
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  const [{ rows }, { rows: [t] }] = await Promise.all([
    q(`SELECT i.id, i.fecha, i.hora_local, i.tarde, i.full_name, i.placa, i.resultado, i.tipo_hallazgo, i.fallas, i.hallazgo
       FROM inspections i WHERE ${f.where} ORDER BY i.fecha DESC, i.hora_local DESC LIMIT ${limit} OFFSET ${offset}`, f.params),
    q(`SELECT count(*) AS n FROM inspections i WHERE ${f.where}`, f.params),
  ]);
  res.json({ total: t.n, rows, rango: { from: f.from, to: f.to } });
});

r.get('/inspecciones/:id', async (req, res) => {
  const { rows } = await q(`
    SELECT i.*, u.documento, u.telefono, u.username, to_char(i.submitted_at AT TIME ZONE 'America/Bogota', 'YYYY-MM-DD HH24:MI:SS') AS registrado
    FROM inspections i JOIN users u ON u.id=i.user_id WHERE i.id=$1`, [id(req.params.id)]);
  if (!rows[0]) return res.status(404).json({ error: 'No encontrada' });
  const { rows: hallazgos } = await q(`SELECT * FROM hallazgos WHERE inspection_id=$1 ORDER BY id`, [rows[0].id]);
  res.json({ ...rows[0], hallazgos, empresa: (await getSettings()).empresa });
});

r.delete('/inspecciones/:id', async (req, res) => {
  const { rows } = await q(`DELETE FROM inspections WHERE id=$1 RETURNING user_id, fecha`, [id(req.params.id)]);
  if (!rows[0]) return res.status(404).json({ error: 'No encontrada' });
  audit(req.user.id, 'inspeccion_borrada', { id: req.params.id, ...rows[0] });
  res.json({ ok: true });
});

r.get('/export.xlsx', async (req, res) => {
  const f = inspFilters(req.query);
  await exportXlsx(res, f);
});

// ---------- Hallazgos ----------
r.get('/hallazgos', async (req, res) => {
  const params = [], where = [];
  if (['Abierto', 'En proceso', 'Cerrado'].includes(req.query.estado)) { params.push(req.query.estado); where.push(`h.estado=$${params.length}`); }
  else if (req.query.estado === 'pendientes') where.push(`h.estado<>'Cerrado'`);
  if (req.query.vencidos === '1') { params.push(T.today()); where.push(`h.estado<>'Cerrado' AND h.fecha_compromiso < $${params.length}`); }
  const { rows } = await q(`
    SELECT h.*, u.full_name FROM hallazgos h JOIN users u ON u.id=h.user_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY (h.estado='Cerrado'), h.fecha_compromiso NULLS LAST, h.id DESC LIMIT 300`, params);
  res.json(rows);
});

r.put('/hallazgos/:id', async (req, res) => {
  const b = req.body || {};
  const estado = ['Abierto', 'En proceso', 'Cerrado'].includes(b.estado) ? b.estado : 'Abierto';
  const { rows } = await q(`
    UPDATE hallazgos SET accion_requerida=$2, responsable=$3, fecha_compromiso=$4, estado=$5,
      cerrado_at = CASE WHEN $5='Cerrado' THEN COALESCE(cerrado_at, now()) ELSE NULL END, updated_at=now()
    WHERE id=$1 RETURNING *`,
    [id(req.params.id), s(b.accion_requerida, 1000), s(b.responsable, 120), d(b.fecha_compromiso), estado]);
  if (!rows[0]) return res.status(404).json({ error: 'No encontrado' });
  audit(req.user.id, 'hallazgo_editado', { id: req.params.id, estado });
  res.json(rows[0]);
});

// ---------- Ajustes ----------
r.get('/ajustes', async (req, res) => {
  const y = Number(T.today().slice(0, 4));
  const fest = [...T.holidays(y).entries(), ...T.holidays(y + 1).entries()].map(([fecha, nombre]) => ({ fecha, nombre }));
  res.json({ settings: await getSettings(), festivos: fest });
});

r.put('/ajustes', async (req, res) => {
  const b = req.body || {};
  const cur = await getSettings();
  const hora = /^([01]\d|2[0-3]):[0-5]\d$/.test(b.hora_limite) ? b.hora_limite : cur.hora_limite;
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
