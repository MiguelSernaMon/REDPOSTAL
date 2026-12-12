'use strict';
const express = require('express');
const { q, pool, getSettings, audit } = require('./db');
const T = require('./time');
const { CHECKS, VALUES, TIPOS, evaluate, labelOf } = require('./checks');
const { changePassword } = require('./auth');
const { normPlaca, asignacionesVigentes } = require('./motos');
const { ownPhotos } = require('./fotos');

const r = express.Router();
// Sede del mensajero y su hora límite efectiva
async function sedeOf(u, settings) {
  const { rows } = u.sede_id ? await q(`SELECT id, nombre, hora_limite, liquidacion_activa FROM sedes WHERE id=$1`, [u.sede_id]) : { rows: [] };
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
  const motos = (await asignacionesVigentes([u.id], now.date)).map(m => ({
    id: m.id, placa: m.placa, marca: m.marca, modelo: m.modelo, color: m.color, propiedad: m.propiedad,
    tipo: m.tipo, hasta: m.hasta, principal: m.principal, foto_id: m.foto_id,
  }));
  res.json({
    user: { id: u.id, nombre: u.full_name, username: u.username, area: u.area, responsable: u.responsable, role: u.role, sede: sede && sede.nombre, foto_id: u.foto_id },
    hoy: { fecha: now.date, hora: now.hhmm, hora_limite: limite, laboral: T.isWorkday(now.date, settings), festivo: T.holidayName(now.date), inspeccion: rows[0] || null },
    motos,
    fotos: { moto: !!settings.foto_moto_obligatoria, selfie: !!settings.selfie_obligatoria },
    liquidacion: { activa: !!(sede && sede.liquidacion_activa) },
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
  const settings = await getSettings();
  const now = T.bogota();

  // --- Moto del día: una asignada, o "otra" (alquilada / prestada) escrita por el mensajero ---
  const mias = await asignacionesVigentes([u.id], now.date);
  let moto = null, origen = null, nueva = null;
  const motoId = Number(b.moto_id);
  if (motoId) {
    moto = mias.find(m => m.id === motoId);
    if (!moto) return res.status(400).json({ error: 'Esa moto no está asignada a ti hoy. Elige otra o usa "Otra moto".' });
    origen = moto.tipo; // fija | temporal
  } else {
    const o = b.otra_moto || {};
    const placa = normPlaca(o.placa || b.placa); // b.placa: compatibilidad con la versión anterior
    if (!placa || placa.length < 5) return res.status(400).json({ error: 'Escribe la placa de la moto' });
    nueva = { placa, marca: s(o.marca || b.marca, 40), modelo: s(o.modelo || b.modelo, 40), alquilada: !!o.alquilada, propietario: s(o.propietario, 120) };
    origen = 'otra';
  }

  // --- Fotos ---
  const [fMoto] = await ownPhotos(u.id, [b.foto_moto_id]);
  const [fSelfie] = await ownPhotos(u.id, [b.foto_selfie_id]);
  const fDano = (await ownPhotos(u.id, b.fotos_dano)).slice(0, 4);
  if (settings.foto_moto_obligatoria && !fMoto) return res.status(400).json({ error: 'Falta la foto de la moto' });
  if (settings.selfie_obligatoria && !fSelfie) return res.status(400).json({ error: 'Falta tu foto' });

  const tipoElegido = TIPOS.includes(b.tipo_hallazgo) ? b.tipo_hallazgo : 'No Aplica';
  const ev = evaluate(checks, tipoElegido);
  const { limite } = await sedeOf(u, settings);
  const hallazgo = s(b.hallazgo, 1000) || (ev.fallas.length ? `No cumple: ${ev.fallas.map(labelOf).join(', ')}` : null);
  const responsable = s(b.responsable, 120) || u.responsable;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (nueva) {
      // Si la placa ya existe se usa esa moto; si no, se crea marcada "por revisar" para que el admin la complete
      const { rows: [ex] } = await client.query(`SELECT * FROM motos WHERE upper(placa)=$1`, [nueva.placa]);
      if (ex) moto = ex;
      else {
        const { rows: [m] } = await client.query(`
          INSERT INTO motos (placa, marca, modelo, propiedad, propietario, sede_id, por_revisar, foto_id)
          VALUES ($1,$2,$3,$4,$5,$6,TRUE,$7) RETURNING *`,
          [nueva.placa, nueva.marca, nueva.modelo, nueva.alquilada ? 'alquilada' : 'propia', nueva.propietario, u.sede_id, fMoto || null]);
        moto = m;
      }
    }
    const ins = await client.query(`
      INSERT INTO inspections (user_id, fecha, hora_local, tarde, full_name, area, placa, marca, modelo, checks, fallas, criticas,
        hallazgo, tipo_hallazgo, resultado, alerta, observaciones, responsable, client_id, sede_id,
        moto_id, moto_origen, foto_moto_id, foto_selfie_id, fotos_dano)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25)
      ON CONFLICT (user_id, fecha) DO NOTHING
      RETURNING id, fecha, hora_local, tarde, resultado, alerta, tipo_hallazgo, fallas, criticas`,
      [u.id, now.date, now.hhmm, T.isLate(now.hhmm, limite), u.full_name, u.area, moto.placa,
        moto.marca || (nueva && nueva.marca), moto.modelo || (nueva && nueva.modelo),
        JSON.stringify(checks), ev.fallas, ev.criticas, hallazgo, ev.tipo, ev.resultado, ev.alerta, s(b.observaciones, 1000), responsable, s(b.client_id, 64), u.sede_id,
        moto.id, origen, fMoto || null, fSelfie || null, fDano]);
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
        [row.id, u.id, now.date, moto.placa, hallazgo || 'Hallazgo reportado por el mensajero', ev.tipo, responsable, compromiso, u.sede_id]);
    }
    // La primera selfie queda como foto de perfil; la foto de la moto, si la moto no tenía
    if (fSelfie) await client.query(`UPDATE users SET foto_id=$2 WHERE id=$1 AND foto_id IS NULL`, [u.id, fSelfie]);
    if (fMoto) await client.query(`UPDATE motos SET foto_id=$2 WHERE id=$1 AND foto_id IS NULL`, [moto.id, fMoto]);
    // Las fotos quedan en la sede del mensajero (permisos de lectura)
    const ids = [fMoto, fSelfie, ...fDano].filter(Boolean);
    if (ids.length) await client.query(`UPDATE fotos SET sede_id=$2 WHERE id = ANY($1::bigint[])`, [ids, u.sede_id]);
    await client.query('COMMIT');
    audit(u.id, 'inspeccion_creada', { id: row.id, resultado: row.resultado, moto_id: moto.id, origen });
    res.status(201).json({ inspeccion: row, fallas: ev.fallas.map(labelOf), placa: moto.placa });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { client.release(); }
});

r.post('/password', changePassword);

module.exports = r;
