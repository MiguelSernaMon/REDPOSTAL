'use strict';
const express = require('express');
const { q, pool, getSettings, audit } = require('./db');
const T = require('./time');
const { CHECKS, VALUES, TIPOS, evaluate, labelOf } = require('./checks');
const { changePassword } = require('./auth');

const r = express.Router();
// Sede del mensajero y su hora límite efectiva
async function sedeOf(u, settings) {
  const { rows } = u.sede_id ? await q(`SELECT id, nombre, hora_limite FROM sedes WHERE id=$1`, [u.sede_id]) : { rows: [] };
  const sede = rows[0] || null;
  return { sede, limite: (sede && sede.hora_limite) || settings.hora_limite };
}
const s = (v, max = 500) => (v == null ? null : String(v).trim().slice(0, max) || null);

r.get('/me', async (req, res) => {
  const u = req.user;
  const settings = await getSettings();
  const now = T.bogota();
  const { sede, limite } = await sedeOf(u, settings);
  const { rows } = await q(`SELECT id, hora_local, tarde, resultado, alerta, placa FROM inspections WHERE user_id=$1 AND fecha=$2`, [u.id, now.date]);
  res.json({
    user: { id: u.id, nombre: u.full_name, username: u.username, area: u.area, placa: u.placa, marca: u.marca, modelo: u.modelo, responsable: u.responsable, role: u.role, sede: sede && sede.nombre },
    hoy: { fecha: now.date, hora: now.hhmm, hora_limite: limite, laboral: T.isWorkday(now.date, settings), festivo: T.holidayName(now.date), inspeccion: rows[0] || null },
    checks: CHECKS.map(({ key, label, group, critical }) => ({ key, label, group, critical })),
  });
});

r.get('/mis-inspecciones', async (req, res) => {
  const { rows } = await q(`SELECT id, fecha, hora_local, tarde, resultado, placa FROM inspections WHERE user_id=$1 ORDER BY fecha DESC LIMIT 15`, [req.user.id]);
  res.json(rows);
});

r.post('/inspecciones', async (req, res) => {
  const u = req.user;
  const b = req.body || {};
  const checks = {};
  for (const c of CHECKS) {
    const v = b.checks && b.checks[c.key];
    if (!VALUES.includes(v)) return res.status(400).json({ error: `Falta responder: ${c.label}` });
    checks[c.key] = v;
  }
  const placa = s(b.placa, 12) ? s(b.placa, 12).toUpperCase().replace(/\s+/g, '') : null;
  if (!placa) return res.status(400).json({ error: 'La placa es obligatoria' });
  const tipoElegido = TIPOS.includes(b.tipo_hallazgo) ? b.tipo_hallazgo : 'No Aplica';
  const ev = evaluate(checks, tipoElegido);
  const settings = await getSettings();
  const { limite } = await sedeOf(u, settings);
  const now = T.bogota();
  const hallazgo = s(b.hallazgo, 1000) || (ev.fallas.length ? `No cumple: ${ev.fallas.map(labelOf).join(', ')}` : null);
  const responsable = s(b.responsable, 120) || u.responsable;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const ins = await client.query(`
      INSERT INTO inspections (user_id, fecha, hora_local, tarde, full_name, area, placa, marca, modelo, checks, fallas, criticas,
        hallazgo, tipo_hallazgo, resultado, alerta, observaciones, responsable, client_id, sede_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
      ON CONFLICT (user_id, fecha) DO NOTHING
      RETURNING id, fecha, hora_local, tarde, resultado, alerta, tipo_hallazgo, fallas, criticas`,
      [u.id, now.date, now.hhmm, T.isLate(now.hhmm, limite), u.full_name, u.area, placa, s(b.marca, 40), s(b.modelo, 40),
        JSON.stringify(checks), ev.fallas, ev.criticas, hallazgo, ev.tipo, ev.resultado, ev.alerta, s(b.observaciones, 1000), responsable, s(b.client_id, 64), u.sede_id]);
    if (!ins.rowCount) {
      await client.query('ROLLBACK');
      const ex = await q(`SELECT id, fecha, hora_local, tarde, resultado, alerta FROM inspections WHERE user_id=$1 AND fecha=$2`, [u.id, now.date]);
      return res.status(409).json({ error: 'Ya registraste la inspección de hoy.', inspeccion: ex.rows[0] });
    }
    const row = ins.rows[0];
    if (ev.resultado !== 'Apto') {
      const compromiso = ev.tipo === 'Crítico' ? now.date : T.addDays(now.date, settings.dias_compromiso_menor);
      await client.query(`
        INSERT INTO hallazgos (inspection_id, user_id, fecha, placa, descripcion, tipo, responsable, fecha_compromiso, sede_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [row.id, u.id, now.date, placa, hallazgo || 'Hallazgo reportado por el mensajero', ev.tipo, responsable, compromiso, u.sede_id]);
    }
    // Actualiza datos de la moto en el perfil si estaban vacíos
    await client.query(`UPDATE users SET placa=COALESCE(placa,$2), marca=COALESCE(marca,$3), modelo=COALESCE(modelo,$4) WHERE id=$1`,
      [u.id, placa, s(b.marca, 40), s(b.modelo, 40)]);
    await client.query('COMMIT');
    audit(u.id, 'inspeccion_creada', { id: row.id, resultado: row.resultado });
    res.status(201).json({ inspeccion: row, fallas: ev.fallas.map(labelOf) });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { client.release(); }
});

r.post('/password', changePassword);

module.exports = r;
