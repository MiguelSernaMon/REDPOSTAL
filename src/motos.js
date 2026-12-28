'use strict';
// Motos, asignaciones (fijas o temporales/alquiladas) y documentos legales por persona y por moto.
const { q } = require('./db');
const T = require('./time');

const normPlaca = v => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) || null;

/** Subconsulta SQL: placa de la moto actual del usuario (principal primero). `fecha` = parámetro $n con la fecha. */
const placaActualSql = (alias, fechaParam) => `(SELECT m.placa FROM asignaciones a JOIN motos m ON m.id=a.moto_id
  WHERE a.user_id=${alias}.id AND m.active AND (a.desde IS NULL OR a.desde <= ${fechaParam}) AND (a.hasta IS NULL OR a.hasta >= ${fechaParam})
  ORDER BY a.principal DESC, (a.tipo='temporal') DESC, a.id LIMIT 1)`;

/** Asignaciones vigentes en una fecha para uno o varios usuarios. */
async function asignacionesVigentes(userIds, fecha) {
  if (!userIds.length) return [];
  const { rows } = await q(`
    SELECT a.id AS asignacion_id, a.user_id, a.tipo, a.desde, a.hasta, a.principal,
           m.id, m.placa, m.marca, m.modelo, m.color, m.propiedad, m.propietario, m.soat_vence, m.tecno_vence, m.foto_id, m.por_revisar
    FROM asignaciones a JOIN motos m ON m.id=a.moto_id
    WHERE a.user_id = ANY($1::int[]) AND m.active AND (a.desde IS NULL OR a.desde <= $2) AND (a.hasta IS NULL OR a.hasta >= $2)
    ORDER BY a.user_id, a.principal DESC, (a.tipo='temporal') DESC, a.id`, [userIds, fecha]);
  return rows;
}

function docItem(label, vence, settings, today, extra = {}) {
  const limit = T.addDays(today, settings.dias_aviso_docs);
  let estado = 'vigente';
  if (!vence) estado = 'sin_fecha';
  else if (vence < today) estado = 'vencido';
  else if (vence <= limit) estado = 'por_vencer';
  return { label, vence, estado, dias: vence ? T.diffDays(today, vence) : null, ...extra };
}

/**
 * Documentos de cada usuario: licencia (de la persona) + SOAT y tecnomecánica de cada moto vigente.
 * Devuelve Map(user_id -> [docs]) y Map(user_id -> [motos]).
 */
async function docsFor(users, settings, today) {
  const asig = await asignacionesVigentes(users.map(u => u.id), today);
  const motosBy = new Map();
  for (const a of asig) {
    if (!motosBy.has(a.user_id)) motosBy.set(a.user_id, []);
    const list = motosBy.get(a.user_id);
    if (!list.some(m => m.id === a.id)) list.push(a);
  }
  const docsBy = new Map();
  for (const u of users) {
    const docs = [docItem('Licencia de conducción', u.licencia_vence, settings, today, { tipo: 'licencia' })];
    for (const m of motosBy.get(u.id) || []) {
      docs.push(docItem('SOAT', m.soat_vence, settings, today, { tipo: 'soat', placa: m.placa, moto_id: m.id }));
      docs.push(docItem('Revisión tecnomecánica', m.tecno_vence, settings, today, { tipo: 'tecno', placa: m.placa, moto_id: m.id }));
    }
    docsBy.set(u.id, docs);
  }
  return { docsBy, motosBy };
}

module.exports = { normPlaca, placaActualSql, asignacionesVigentes, docItem, docsFor };
