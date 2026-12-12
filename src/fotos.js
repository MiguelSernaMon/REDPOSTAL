'use strict';
// Fotos guardadas en PostgreSQL y optimizadas con sharp (libvips):
//  - se enderezan según la orientación de la cámara,
//  - se reducen a máx. 1280 px y se guardan en WebP (≈40–120 KB),
//  - se quitan los metadatos (incluida la ubicación GPS),
//  - se genera una miniatura WebP de 360 px (≈8–15 KB) para listas y tarjetas.
const express = require('express');
const sharp = require('sharp');
const { q, pool, getSettings } = require('./db');

sharp.cache(false);       // sin caché en memoria: servidores pequeños
sharp.concurrency(1);     // un hilo de libvips por imagen; varias subidas a la vez no saturan la CPU

const TIPOS = ['moto', 'selfie', 'dano', 'perfil', 'moto_registro', 'comprobante', 'vereda'];
const crypto = require('crypto');
const MAX_BYTES = 15 * 1024 * 1024; // el original puede llegar sin comprimir si el celular no pudo hacerlo
const MAX_DIA = 80;                 // fotos por usuario por día
const FULL = { size: 1280, quality: 62 };
const THUMB = { size: 360, quality: 55 };

/** Optimiza una imagen. Devuelve { data, thumb, ancho, alto, mime }. Lanza error si no es una imagen. */
async function optimize(buf) {
  const base = () => sharp(buf, { failOn: 'error', limitInputPixels: 60e6 }).rotate();
  const [full, thumb] = await Promise.all([
    base().resize({ width: FULL.size, height: FULL.size, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: FULL.quality, effort: 4, smartSubsample: true }).toBuffer({ resolveWithObject: true }),
    base().resize({ width: THUMB.size, height: THUMB.size, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: THUMB.quality, effort: 4 }).toBuffer(),
  ]);
  return { data: full.data, thumb, ancho: full.info.width, alto: full.info.height, mime: 'image/webp' };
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
        (SELECT m.sede_id FROM motos m WHERE m.foto_id=$1 LIMIT 1),
        (SELECT l.sede_id FROM liq_transferencias t JOIN liquidaciones l ON l.id=t.liquidacion_id WHERE t.foto_id=$1 LIMIT 1),
        (SELECT l.sede_id FROM liq_veredas v JOIN liquidaciones l ON l.id=v.liquidacion_id WHERE v.foto_id=$1 LIMIT 1)) AS sede_id`, [foto.id, foto.sede_id]);
    return x.sede_id != null && allowed.includes(x.sede_id);
  }
  // Mensajero: su foto de perfil o la foto de una moto que tenga o haya tenido asignada
  const { rows } = await q(`
    SELECT 1 FROM users WHERE id=$2 AND foto_id=$1
    UNION ALL SELECT 1 FROM motos m JOIN asignaciones a ON a.moto_id=m.id WHERE m.foto_id=$1 AND a.user_id=$2
    UNION ALL SELECT 1 FROM liq_transferencias t JOIN liquidaciones l ON l.id=t.liquidacion_id WHERE t.foto_id=$1 AND l.user_id=$2
    UNION ALL SELECT 1 FROM liq_veredas v JOIN liquidaciones l ON l.id=v.liquidacion_id WHERE v.foto_id=$1 AND l.user_id=$2 LIMIT 1`, [foto.id, user.id]);
  return rows.length > 0;
}

function router(requireAny) {
  const r = express.Router();

  r.post('/', requireAny, express.raw({ type: ['image/*', 'application/octet-stream'], limit: MAX_BYTES }), async (req, res) => {
    const buf = req.body;
    if (!Buffer.isBuffer(buf) || !buf.length) return res.status(400).json({ error: 'No llegó ninguna foto' });
    const tipo = TIPOS.includes(req.query.tipo) ? req.query.tipo : 'moto';
    const { rows: [c] } = await q(`SELECT count(*) AS n FROM fotos WHERE user_id=$1 AND created_at > now() - interval '1 day'`, [req.user.id]);
    if (c.n >= MAX_DIA) return res.status(429).json({ error: 'Demasiadas fotos hoy. Intenta mañana.' });
    let img;
    try { img = await optimize(buf); }
    catch { return res.status(415).json({ error: 'El archivo no es una foto válida. Toma la foto otra vez.' }); }
    const sede = req.user.role === 'mensajero' ? req.user.sede_id : null;
    const { rows: [f] } = await q(`
      INSERT INTO fotos (mime, data, thumb, bytes, bytes_original, ancho, alto, tipo, user_id, sede_id, optimizada, sha256)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,TRUE,$11) RETURNING id`,
      [img.mime, img.data, img.thumb, img.data.length, buf.length, img.ancho, img.alto, tipo, req.user.id, sede,
        crypto.createHash('sha256').update(buf).digest('hex')]); // huella del archivo original: detecta comprobantes reciclados
    res.status(201).json({ id: f.id, bytes: img.data.length });
  });

  // ?t=1 devuelve la miniatura (si existe)
  r.get('/:id', requireAny, async (req, res) => {
    const fid = Number(req.params.id);
    if (!Number.isInteger(fid) || fid < 1) return res.status(404).end();
    const { rows: [f] } = await q(`SELECT id, mime, user_id, sede_id, thumb IS NOT NULL AS has_thumb FROM fotos WHERE id=$1`, [fid]);
    if (!f || !(await canSee(req.user, f))) return res.status(404).json({ error: 'Foto no encontrada' });
    const small = req.query.t === '1' && f.has_thumb;
    const { rows: [d] } = await q(`SELECT ${small ? 'thumb' : 'data'} AS b FROM fotos WHERE id=$1`, [fid]);
    res.setHeader('Content-Type', small ? 'image/webp' : f.mime);
    res.setHeader('Cache-Control', 'private, max-age=2592000, immutable');
    res.end(d.b);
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

/** Optimiza las fotos que se subieron antes de usar sharp (de a 25 por ronda). */
async function backfill(client) {
  for (let ronda = 0; ronda < 40; ronda++) {
    const { rows } = await client.query(`SELECT id, data FROM fotos WHERE NOT optimizada ORDER BY id LIMIT 25`);
    if (!rows.length) return;
    for (const f of rows) {
      try {
        const img = await optimize(f.data);
        // Solo se reemplaza si quedó más liviana
        if (img.data.length < f.data.length)
          await client.query(`UPDATE fotos SET data=$2, mime=$3, bytes=$4, bytes_original=$5, thumb=$6, ancho=$7, alto=$8, optimizada=TRUE WHERE id=$1`,
            [f.id, img.data, img.mime, img.data.length, f.data.length, img.thumb, img.ancho, img.alto]);
        else
          await client.query(`UPDATE fotos SET thumb=$2, ancho=$3, alto=$4, optimizada=TRUE WHERE id=$1`, [f.id, img.thumb, img.ancho, img.alto]);
      } catch (e) {
        await client.query(`UPDATE fotos SET optimizada=TRUE WHERE id=$1`, [f.id]); // ilegible: no reintentar
      }
    }
  }
}

/**
 * Mantenimiento (cada 6 horas, una sola réplica a la vez):
 *  1. Borra fotos de inspecciones con más de N meses (Ajustes, por defecto 4). Las fotos de perfil y de motos se conservan.
 *  2. Borra fotos subidas que nunca se usaron (más de 3 días).
 *  3. Optimiza fotos antiguas que aún no pasaron por sharp.
 */
async function cleanup() {
  const client = await pool.connect();
  try {
    const { rows: [l] } = await client.query('SELECT pg_try_advisory_lock(727002) AS ok');
    if (!l.ok) return;
    try {
      const meses = Number((await getSettings()).meses_fotos) || 0;
      if (meses > 0) {
        const { rowCount } = await client.query(`
          DELETE FROM fotos f WHERE f.tipo IN ('moto','selfie','dano') AND f.created_at < now() - make_interval(months => $1)
            AND NOT EXISTS (SELECT 1 FROM users u WHERE u.foto_id=f.id)
            AND NOT EXISTS (SELECT 1 FROM motos m WHERE m.foto_id=f.id)`, [meses]);
        if (rowCount) console.log(`[fotos] ${rowCount} foto(s) con más de ${meses} meses borradas`);
        // Quita de las inspecciones las referencias a fotos de daño ya borradas
        await client.query(`UPDATE inspections i SET fotos_dano = ARRAY(SELECT x FROM unnest(i.fotos_dano) x WHERE EXISTS (SELECT 1 FROM fotos f WHERE f.id=x))
          WHERE cardinality(i.fotos_dano) > 0 AND EXISTS (SELECT 1 FROM unnest(i.fotos_dano) x WHERE NOT EXISTS (SELECT 1 FROM fotos f WHERE f.id=x))`);
      }
      await client.query(`
        DELETE FROM fotos f WHERE f.created_at < now() - interval '3 days'
          AND NOT EXISTS (SELECT 1 FROM users u WHERE u.foto_id=f.id)
          AND NOT EXISTS (SELECT 1 FROM motos m WHERE m.foto_id=f.id)
          AND NOT EXISTS (SELECT 1 FROM inspections i WHERE i.foto_moto_id=f.id OR i.foto_selfie_id=f.id OR f.id = ANY(i.fotos_dano))
          AND NOT EXISTS (SELECT 1 FROM liq_transferencias t WHERE t.foto_id=f.id)
          AND NOT EXISTS (SELECT 1 FROM liq_veredas v WHERE v.foto_id=f.id)`);
      await backfill(client);
    } finally { await client.query('SELECT pg_advisory_unlock(727002)'); }
  } catch (e) { console.error('[fotos] mantenimiento', e.message); }
  finally { client.release(); }
}

module.exports = { router, ownPhotos, cleanup, optimize };
