'use strict';
// Fotos guardadas en PostgreSQL (el celular las comprime antes de subirlas).
const express = require('express');
const { q, pool, getSettings } = require('./db');

const TIPOS = ['moto', 'selfie', 'dano', 'perfil', 'moto_registro'];
const MAX_BYTES = 3 * 1024 * 1024;
const MAX_DIA = 80; // fotos por usuario por día

function sniff(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 8 && buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length > 12 && buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') return 'image/webp';
  return null;
}

async function allowedSedes(user) {
  if (user.role !== 'admin' || user.super_admin) return null;
  const { rows } = await q(`SELECT sede_id FROM admin_sedes WHERE user_id=$1`, [user.id]);
  return rows.map(r => r.sede_id);
}

/** ¿Puede este usuario ver la foto? */
async function canSee(user, foto) {
  if (foto.user_id === user.id) return true;
  if (user.role === 'admin') {
    const allowed = await allowedSedes(user);
    if (!allowed) return true;
    // La sede de la foto, o la sede de la persona o moto a la que está ligada
    const { rows: [x] } = await q(`
      SELECT COALESCE($2::int, (SELECT u.sede_id FROM users u WHERE u.foto_id=$1 LIMIT 1),
        (SELECT m.sede_id FROM motos m WHERE m.foto_id=$1 LIMIT 1)) AS sede_id`, [foto.id, foto.sede_id]);
    return x.sede_id != null && allowed.includes(x.sede_id);
  }
  // Mensajero: su foto de perfil o la foto de una moto que tenga o haya tenido asignada
  const { rows } = await q(`
    SELECT 1 FROM users WHERE id=$2 AND foto_id=$1
    UNION ALL SELECT 1 FROM motos m JOIN asignaciones a ON a.moto_id=m.id WHERE m.foto_id=$1 AND a.user_id=$2 LIMIT 1`, [foto.id, user.id]);
  return rows.length > 0;
}

function router(requireAny) {
  const r = express.Router();

  r.post('/', requireAny, express.raw({ type: ['image/*', 'application/octet-stream'], limit: MAX_BYTES }), async (req, res) => {
    const buf = req.body;
    if (!Buffer.isBuffer(buf) || !buf.length) return res.status(400).json({ error: 'No llegó ninguna foto' });
    const mime = sniff(buf);
    if (!mime) return res.status(415).json({ error: 'El archivo no es una foto válida (JPG, PNG o WEBP)' });
    const tipo = TIPOS.includes(req.query.tipo) ? req.query.tipo : 'moto';
    const { rows: [c] } = await q(`SELECT count(*) AS n FROM fotos WHERE user_id=$1 AND created_at > now() - interval '1 day'`, [req.user.id]);
    if (c.n >= MAX_DIA) return res.status(429).json({ error: 'Demasiadas fotos hoy. Intenta mañana.' });
    const sede = req.user.role === 'mensajero' ? req.user.sede_id : null;
    const { rows: [f] } = await q(`INSERT INTO fotos (mime, data, bytes, tipo, user_id, sede_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [mime, buf, buf.length, tipo, req.user.id, sede]);
    res.status(201).json({ id: f.id });
  });

  r.get('/:id', requireAny, async (req, res) => {
    const fid = Number(req.params.id);
    if (!Number.isInteger(fid) || fid < 1) return res.status(404).end();
    const { rows: [f] } = await q(`SELECT id, mime, user_id, sede_id FROM fotos WHERE id=$1`, [fid]);
    if (!f || !(await canSee(req.user, f))) return res.status(404).json({ error: 'Foto no encontrada' });
    const { rows: [d] } = await q(`SELECT data FROM fotos WHERE id=$1`, [fid]);
    res.setHeader('Content-Type', f.mime);
    res.setHeader('Cache-Control', 'private, max-age=604800, immutable');
    res.end(d.data);
  });

  return r;
}

/** Comprueba que las fotos existan y las haya subido este usuario. */
async function ownPhotos(userId, ids) {
  const list = [...new Set((ids || []).map(Number).filter(n => Number.isInteger(n) && n > 0))];
  if (!list.length) return [];
  const { rows } = await q(`SELECT id FROM fotos WHERE id = ANY($1::bigint[]) AND user_id=$2`, [list, userId]);
  const ok = new Set(rows.map(r => Number(r.id)));
  return list.filter(i => ok.has(i));
}

/** Limpieza: fotos huérfanas (nunca usadas) y, si se configuró, fotos de inspecciones antiguas. */
async function cleanup() {
  const client = await pool.connect();
  try {
    const { rows: [l] } = await client.query('SELECT pg_try_advisory_lock(727002) AS ok');
    if (!l.ok) return;
    try {
      await client.query(`
        DELETE FROM fotos f WHERE f.created_at < now() - interval '3 days'
          AND NOT EXISTS (SELECT 1 FROM users u WHERE u.foto_id=f.id)
          AND NOT EXISTS (SELECT 1 FROM motos m WHERE m.foto_id=f.id)
          AND NOT EXISTS (SELECT 1 FROM inspections i WHERE i.foto_moto_id=f.id OR i.foto_selfie_id=f.id OR f.id = ANY(i.fotos_dano))`);
      const meses = Number((await getSettings()).meses_fotos) || 0;
      if (meses > 0) {
        await client.query(`
          DELETE FROM fotos f WHERE f.tipo IN ('moto','selfie','dano') AND f.created_at < now() - make_interval(months => $1)
            AND NOT EXISTS (SELECT 1 FROM users u WHERE u.foto_id=f.id)
            AND NOT EXISTS (SELECT 1 FROM motos m WHERE m.foto_id=f.id)`, [meses]);
      }
    } finally { await client.query('SELECT pg_advisory_unlock(727002)'); }
  } catch (e) { console.error('[fotos] limpieza', e.message); }
  finally { client.release(); }
}

module.exports = { router, ownPhotos, cleanup };
