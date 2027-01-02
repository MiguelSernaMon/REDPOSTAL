'use strict';
// Liquidación diaria — lado del liquidador (/api/admin/liq). Usa el alcance por sede de routes-admin (req.allowed / req.sedes).
const express = require('express');
const { q, getSettings, saveSettings, audit } = require('./db');
const T = require('./time');
const S = require('./liq/service');
const { sedeSql } = require('./analytics');
const { exportDia, exportPeriodo } = require('./liq/export');
const R = require('./liq/reportes');
const { ownPhotos } = require('./fotos');

const r = express.Router();
const s = (v, max = 200) => (v == null ? null : String(v).trim().slice(0, max) || null);
const id = v => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };
const canSede = (req, sid) => !req.allowed || (sid != null && req.allowed.includes(sid));
const superOnly = (req, res, next) => (req.user.super_admin ? next() : res.status(403).json({ error: 'Solo el administrador general puede hacer esto' }));
const fail = (res, e) => res.status(e.status || 500).json({ error: e.expose ? e.message : 'Error interno' });

/** Liquidación dentro del alcance del admin. */
async function own(req, res) {
  const { rows: [x] } = await q(`SELECT id, sede_id, estado, user_id FROM liquidaciones WHERE id=$1`, [id(req.params.id)]);
  if (!x || !canSede(req, x.sede_id)) { res.status(404).json({ error: 'Liquidación no encontrada' }); return null; }
  return x;
}

// ---------- Configuración ----------
r.get('/config', async (req, res) => {
  const p = [T.today()];
  const [{ rows: operadores }, { rows: zonas }, { rows: tarifas }, { rows: sedes }, { rows: extras }] = await Promise.all([
    q(`SELECT id, codigo, nombre, orden, active FROM liq_operadores ORDER BY active DESC, orden, id`),
    q(`SELECT z.*, s.nombre AS sede, v.paqueteo_minimo, v.tarifa_estandar, v.tarifa_prioritario FROM liq_zonas z JOIN sedes s ON s.id=z.sede_id
       LEFT JOIN LATERAL (SELECT paqueteo_minimo, tarifa_estandar, tarifa_prioritario FROM liq_zona_vigencias w
         WHERE w.zona_id=z.id AND w.vigente_desde <= $1 AND (w.hasta IS NULL OR w.hasta >= $1) ORDER BY w.vigente_desde DESC, w.id DESC LIMIT 1) v ON TRUE
       WHERE z.sede_id IS NOT NULL${sedeSql('z.sede_id', req.allowed, p)} ORDER BY z.active DESC, z.nombre`, p),
    q(`SELECT t.*, s.nombre AS sede, u.full_name AS autor FROM liq_tarifas t JOIN sedes s ON s.id=t.sede_id LEFT JOIN users u ON u.id=t.created_by
       WHERE true${sedeSql('t.sede_id', req.allowed, [])} ORDER BY t.sede_id, t.codigo, t.vigente_desde DESC`),
    q(`SELECT s.id, s.nombre, s.liquidacion_activa, s.liq_campos, s.liq_hora_corte, (SELECT count(*) FROM users u WHERE u.sede_id=s.id AND u.role='mensajero' AND u.active AND u.deleted_at IS NULL) AS mensajeros
       FROM sedes s WHERE s.active${sedeSql('s.id', req.allowed, [])} ORDER BY s.nombre`),
    q(`SELECT * FROM liq_campos_extra WHERE active AND sede_id IS NOT NULL${sedeSql('sede_id', req.allowed, [])} ORDER BY sede_id, orden, id`),
  ]);
  // Ítems de servicio de las sedes visibles: precio de hoy, usos y el historial de precios
  const cp = [T.today()];
  const { rows: conceptos } = await q(`SELECT c.id, c.sede_id, c.nombre, c.forma, c.active, s.nombre AS sede,
      (SELECT p.valor FROM liq_concepto_precios p WHERE p.concepto_id=c.id AND p.vigente_desde <= $1 ORDER BY p.vigente_desde DESC, p.id DESC LIMIT 1) AS precio,
      (SELECT count(*)::int FROM liq_liquidacion_conceptos x WHERE x.concepto_id=c.id) AS usos
    FROM liq_conceptos c JOIN sedes s ON s.id=c.sede_id WHERE true${sedeSql('c.sede_id', req.allowed, cp)} ORDER BY c.sede_id, c.active DESC, c.nombre`, cp);
  const { rows: precios } = await q(`SELECT p.concepto_id, p.valor, p.vigente_desde, p.motivo, u.full_name AS autor
    FROM liq_concepto_precios p LEFT JOIN users u ON u.id=p.created_by ORDER BY p.concepto_id, p.vigente_desde DESC, p.id DESC`);
  for (const c of conceptos) c.historial = precios.filter(p => p.concepto_id === c.id);
  const pv = [];
  const { rows: vigencias } = await q(`SELECT v.*, u.full_name AS autor FROM liq_zona_vigencias v JOIN liq_zonas z ON z.id=v.zona_id
    LEFT JOIN users u ON u.id=v.created_by WHERE z.sede_id IS NOT NULL${sedeSql('z.sede_id', req.allowed, pv)} ORDER BY v.zona_id, v.vigente_desde DESC, v.id DESC`, pv);
  // Cada sede lleva su configuración: hora de corte, operadores que usa y lo que le falta para activar
  const operadoresSede = {}, vigentes = {};
  for (const x of sedes) {
    x.campos = S.camposSede(x.liq_campos); delete x.liq_campos;
    x.hora_corte = x.liq_hora_corte; delete x.liq_hora_corte;
    x.faltan = await S.faltantesLiq(x.id);
    operadoresSede[x.id] = await S.opsDeSede(x.id);
    vigentes[x.id] = await S.tarifasPara(T.today(), x.id);
  }
  res.json({
    operadores, zonas, sedes, extras, tarifas, vigencias, conceptos, operadores_sede: operadoresSede, tarifas_vigentes: vigentes,
    tipos_extra: S.TIPOS_EXTRA, campos_def: S.CAMPOS_DEF, tarifa_txt: S.TARIFA_TXT, tarifa_key: S.TARIFA_KEY,
    esquemas: Object.entries(S.ESQUEMAS).map(([k, v]) => ({ valor: k, ...v })), canales: S.CANALES,
  });
});

/** Sede de la configuración: la pedida, con acceso. Cada cambio dice de qué sede es. */
function sedeDeCfg(req, res, sid) {
  if (!sid) { res.status(400).json({ error: 'Elige la sede' }); return false; }
  if (!canSede(req, sid)) { res.status(403).json({ error: 'No tienes acceso a esa sede' }); return false; }
  return true;
}

r.put('/sedes/:id', async (req, res) => {
  const sid = id(req.params.id);
  if (!sedeDeCfg(req, res, sid)) return;
  const activa = !!(req.body || {}).activa;
  if (activa) {
    const faltan = await S.faltantesLiq(sid);
    if (faltan.length) return res.status(400).json({ error: 'Para activar faltan: ' + faltan.join('; ') + '.', faltan });
  }
  await q(`UPDATE sedes SET liquidacion_activa=$2, updated_at=now() WHERE id=$1`, [sid, activa]);
  audit(req.user.id, activa ? 'liq_activada' : 'liq_desactivada', { sede_id: sid });
  res.json({ ok: true });
});

r.put('/sedes/:id/hora-corte', async (req, res) => {
  const sid = id(req.params.id);
  if (!sedeDeCfg(req, res, sid)) return;
  const h = (req.body || {}).hora_corte;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(h || '')) return res.status(400).json({ error: 'Hora inválida' });
  const { rows: [antes] } = await q(`SELECT liq_hora_corte AS h, nombre FROM sedes WHERE id=$1`, [sid]);
  await q(`UPDATE sedes SET liq_hora_corte=$2, updated_at=now() WHERE id=$1`, [sid, h]);
  audit(req.user.id, 'liq_hora_corte', { sede_id: sid, antes: antes.h, despues: h });
  res.json({ ok: true, sede: antes.nombre, antes: antes.h, despues: h });
});

// Operadores: el nombre y el código son comunes (para que los Excel coincidan)
function opPayload(b) {
  return { codigo: s(b.codigo, 30) && s(b.codigo, 30).toUpperCase().replace(/\s+/g, '_'), nombre: s(b.nombre, 60),
    orden: Number.isInteger(Number(b.orden)) ? Number(b.orden) : 0 };
}
r.post('/operadores', superOnly, async (req, res) => {
  const p = opPayload(req.body || {});
  if (!p.codigo || !p.nombre) return res.status(400).json({ error: 'Escribe código y nombre' });
  try {
    const { rows: [o] } = await q(`INSERT INTO liq_operadores (codigo, nombre, orden) VALUES ($1,$2,$3) RETURNING *`, [p.codigo, p.nombre, p.orden]);
    // Cada sede decide si lo usa: empieza apagado en todas
    await q(`INSERT INTO liq_sede_operadores (sede_id, operador_id, activo) SELECT id, $1, FALSE FROM sedes WHERE active`, [o.id]);
    audit(req.user.id, 'liq_operador_creado', o); res.status(201).json(o);
  } catch (e) { if (e.code === '23505') return res.status(409).json({ error: 'Ya existe un operador con ese código' }); throw e; }
});
r.put('/operadores/:id', superOnly, async (req, res) => {
  const p = opPayload(req.body || {});
  if (!p.codigo || !p.nombre) return res.status(400).json({ error: 'Escribe código y nombre' });
  try {
    const { rows: [o] } = await q(`UPDATE liq_operadores SET codigo=$2, nombre=$3, orden=$4, active=$5 WHERE id=$1 RETURNING *`,
      [id(req.params.id), p.codigo, p.nombre, p.orden, (req.body || {}).active !== false]);
    if (!o) return res.status(404).json({ error: 'Operador no encontrado' });
    audit(req.user.id, 'liq_operador_editado', o); res.json(o);
  } catch (e) { if (e.code === '23505') return res.status(409).json({ error: 'Ya existe un operador con ese código' }); throw e; }
});
// Lo que hace un operador en una sede: si lo usa, si cobra dinero, si lleva desglose y si tiene veredas
r.put('/sedes/:sid/operadores/:oid', async (req, res) => {
  const sid = id(req.params.sid), oid = id(req.params.oid);
  if (!sedeDeCfg(req, res, sid)) return;
  const b = req.body || {};
  const flag = (v, d) => (typeof v === 'boolean' ? v : d);
  const { rows: [cur] } = await q(`SELECT activo, maneja_recaudo, maneja_desglose, maneja_veredas FROM liq_sede_operadores WHERE sede_id=$1 AND operador_id=$2`, [sid, oid]);
  const v = { activo: flag(b.activo, cur ? cur.activo : false), maneja_recaudo: flag(b.maneja_recaudo, cur ? cur.maneja_recaudo : true),
    maneja_desglose: flag(b.maneja_desglose, cur ? cur.maneja_desglose : true), maneja_veredas: flag(b.maneja_veredas, cur ? cur.maneja_veredas : true) };
  const { rows: [op] } = await q(`SELECT id FROM liq_operadores WHERE id=$1`, [oid]);
  if (!op) return res.status(404).json({ error: 'Operador no encontrado' });
  await q(`INSERT INTO liq_sede_operadores (sede_id, operador_id, activo, maneja_recaudo, maneja_desglose, maneja_veredas) VALUES ($1,$2,$3,$4,$5,$6)
    ON CONFLICT (sede_id, operador_id) DO UPDATE SET activo=$3, maneja_recaudo=$4, maneja_desglose=$5, maneja_veredas=$6`, [sid, oid, v.activo, v.maneja_recaudo, v.maneja_desglose, v.maneja_veredas]);
  // Las liquidaciones abiertas de esa sede se recalculan con la nueva configuración
  const { rows } = await q(`SELECT id FROM liquidaciones WHERE sede_id=$1 AND estado IN ('EN_DILIGENCIAMIENTO','ENVIADA','OBSERVADA')`, [sid]);
  for (const x of rows) await S.recalcular(x.id);
  audit(req.user.id, 'liq_operador_sede', { sede_id: sid, operador_id: oid, ...v });
  res.json({ ok: true, recalculadas: rows.length });
});

// Copiar la configuración de otra sede: vista previa y confirmación
function copiaPermitida(req, res, destino, origen) {
  if (!sedeDeCfg(req, res, destino)) return false;
  if (!origen || origen === destino) { res.status(400).json({ error: 'Elige otra sede de la que copiar' }); return false; }
  if (!canSede(req, origen)) { res.status(403).json({ error: 'No tienes acceso a la sede de origen' }); return false; }
  return true;
}
r.get('/origen-preview', superOnly, async (req, res) => {
  const origen = id(req.query.desde);
  if (!origen || !canSede(req, origen)) return res.status(400).json({ error: 'Elige la sede de la que copiar' });
  res.json(await S.previewCopia(origen, null));
});
r.get('/sedes/:id/copia-preview', async (req, res) => {
  const destino = id(req.params.id), origen = id(req.query.desde);
  if (!copiaPermitida(req, res, destino, origen)) return;
  res.json(await S.previewCopia(origen, destino));
});
r.post('/sedes/:id/copiar', async (req, res) => {
  const destino = id(req.params.id), origen = id((req.body || {}).desde);
  if (!copiaPermitida(req, res, destino, origen)) return;
  if ((req.body || {}).confirmar !== true) return res.status(400).json({ error: 'Confirma la copia después de revisar la vista previa' });
  await S.copiarConfig(origen, destino, { userId: req.user.id });
  audit(req.user.id, 'liq_copia_config', { desde: origen, hacia: destino });
  res.json({ ok: true });
});

r.post('/zonas', async (req, res) => {
  const b = req.body || {};
  const nombre = s(b.nombre, 80), min = Number(b.paqueteo_minimo), sede = id(b.sede_id);
  if (!nombre || !Number.isInteger(min) || min < 0 || min > 500) return res.status(400).json({ error: 'Escribe el nombre y un mínimo de paquetes válido' });
  if (!sede) return res.status(400).json({ error: 'Elige la sede de la zona' });
  if (!sedeDeCfg(req, res, sede)) return;
  try {
    const { rows: [z] } = await q(`INSERT INTO liq_zonas (nombre, sede_id) VALUES ($1,$2) RETURNING *`, [nombre.toUpperCase(), sede]);
    await S.sembrarVigencia(z.id, min, req.user.id);
    audit(req.user.id, 'liq_zona_creada', z); res.status(201).json(z);
  } catch (e) { if (e.code === '23505') return res.status(409).json({ error: 'Ya existe esa zona en esta sede' }); throw e; }
});
// Cambiar el mínimo de una zona aplica a las líneas abiertas de hoy en adelante (las aprobadas no cambian, R-03)
r.put('/zonas/:id', async (req, res) => {
  const zid = id(req.params.id);
  const { rows: [cur] } = await q(`SELECT * FROM liq_zonas WHERE id=$1`, [zid]);
  if (!cur || !canSede(req, cur.sede_id)) return res.status(403).json({ error: 'No puedes editar esta zona' });
  const b = req.body || {};
  const hoyV = await S.zonaVigente(zid, T.today());
  const nombre = s(b.nombre, 80) || cur.nombre, min = b.paqueteo_minimo === undefined ? (hoyV ? hoyV.paqueteo_minimo : NaN) : Number(b.paqueteo_minimo);
  // Ajustes de campos de la zona: null = igual a la sede; objeto con true/false por campo
  let campos = cur.campos;
  if (b.campos !== undefined) {
    if (b.campos === null) campos = null;
    else {
      campos = {};
      for (const k of Object.keys(S.CAMPOS_DEF)) if (k !== 'operadores' && k !== 'zona_mensajero' && typeof b.campos[k] === 'boolean') campos[k] = b.campos[k];
      if (Array.isArray(b.campos.operadores) && b.campos.operadores.length) campos.operadores = b.campos.operadores.map(Number).filter(Boolean);
      if (!Object.keys(campos).length) campos = null;
    }
  }
  if (!Number.isInteger(min) || min < 0 || min > 500) return res.status(400).json({ error: 'Mínimo de paquetes inválido' });
  try {
    const { rows: [z] } = await q(`UPDATE liq_zonas SET nombre=$2, active=$3, campos=$4, updated_at=now() WHERE id=$1 RETURNING *`,
      [zid, nombre.toUpperCase(), b.active === undefined ? cur.active : b.active !== false, campos ? JSON.stringify(campos) : null]);
    if (b.campos !== undefined) {
      const { rows } = await q(`SELECT id FROM liquidaciones WHERE zona_id=$1 AND estado IN ('EN_DILIGENCIAMIENTO','ENVIADA','OBSERVADA')`, [zid]);
      for (const x of rows) await S.recalcular(x.id);
    }
    // Un cambio de mínimo crea una vigencia desde hoy: no borra el valor anterior ni toca días pasados
    let aplicadas = 0;
    if (b.paqueteo_minimo !== undefined && (!hoyV || min !== hoyV.paqueteo_minimo)) {
      const c = await S.cambiarZona(zid, { paqueteo_minimo: min, tarifa_estandar: hoyV ? hoyV.tarifa_estandar : null,
        tarifa_prioritario: hoyV ? hoyV.tarifa_prioritario : null, cuando: 'desde_hoy', motivo: s(b.motivo, 200) }, req.user.id);
      aplicadas = c.recalculadas;
    }
    audit(req.user.id, 'liq_zona_editada', { id: zid, antes: hoyV ? hoyV.paqueteo_minimo : null, despues: min, aplicadas });
    res.json({ ...z, paqueteo_minimo: min, aplicadas });
  } catch (e) { if (e.code === '23505') return res.status(409).json({ error: 'Ya existe esa zona' }); throw e; }
});

// ---------- Ítems de servicio (tarifas creadas por la sede) ----------
r.post('/conceptos', async (req, res) => {
  const b = req.body || {}, sede = id(b.sede_id);
  if (!sede) return res.status(400).json({ error: 'Elige la sede del ítem' });
  if (!sedeDeCfg(req, res, sede)) return;
  try { const c = await S.crearConcepto(sede, b, req.user.id); audit(req.user.id, 'liq_item_creado', c); res.status(201).json(c); }
  catch (e) { fail(res, e); }
});
async function conceptoDe(req, res) {
  const { rows: [c] } = await q(`SELECT * FROM liq_conceptos WHERE id=$1`, [id(req.params.id)]);
  if (!c || !canSede(req, c.sede_id)) { res.status(404).json({ error: 'Ítem no encontrado' }); return null; }
  return c;
}
r.put('/conceptos/:id', async (req, res) => {
  const c = await conceptoDe(req, res); if (!c) return;
  try { const x = await S.editarConcepto(c.id, req.body || {}); audit(req.user.id, 'liq_item_editado', { antes: c, despues: x }); res.json(x); }
  catch (e) { fail(res, e); }
});
r.post('/conceptos/:id/precio', async (req, res) => {
  const c = await conceptoDe(req, res); if (!c) return;
  try { const x = await S.cambiarPrecioConcepto(c.id, req.body || {}, req.user.id); audit(req.user.id, 'liq_item_precio', { id: c.id, ...x }); res.json(x); }
  catch (e) { fail(res, e); }
});
// El liquidador escoge o corrige los ítems de una liquidación (puede poner precio a mano con motivo)
r.put('/:id/servicios', async (req, res) => {
  const x = await own(req, res); if (!x) return;
  try {
    const l = await S.asignarConceptos(x.id, (req.body || {}).items, { userId: req.user.id, origen: 'liquidador' });
    audit(req.user.id, 'liq_servicios', { id: x.id });
    res.json(l);
  } catch (e) { fail(res, e); }
});

// ---------- Campos personalizados ----------
function extraPayload(b) {
  return {
    nombre: s(b.nombre, 60), tipo: S.TIPOS_EXTRA.includes(b.tipo) ? b.tipo : 'numero',
    efecto: b.tipo === 'dinero' && S.EFECTOS.includes(b.efecto) ? b.efecto : 'informativo',
    obligatorio: !!b.obligatorio, ayuda: s(b.ayuda, 160),
    zonas: Array.isArray(b.zonas) && b.zonas.length ? b.zonas.map(Number).filter(Boolean) : null,
    orden: Number.isInteger(Number(b.orden)) ? Number(b.orden) : 0, sede_id: id(b.sede_id),
  };
}
const puedeExtra = (req, sedeId) => !!sedeId && canSede(req, sedeId);
r.post('/campos-extra', async (req, res) => {
  const p = extraPayload(req.body || {});
  if (!p.nombre) return res.status(400).json({ error: 'Escribe el nombre del campo' });
  if (!p.sede_id) return res.status(400).json({ error: 'Elige la sede del campo: cada campo es de una sede' });
  if (!puedeExtra(req, p.sede_id)) return res.status(403).json({ error: 'No tienes acceso a esa sede' });
  const { rows: [x] } = await q(`INSERT INTO liq_campos_extra (sede_id, nombre, tipo, efecto, obligatorio, ayuda, zonas, orden) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [p.sede_id, p.nombre, p.tipo, p.efecto, p.obligatorio, p.ayuda, p.zonas, p.orden]);
  audit(req.user.id, 'liq_campo_creado', x);
  res.status(201).json(x);
});
r.put('/campos-extra/:id', async (req, res) => {
  const { rows: [cur] } = await q(`SELECT * FROM liq_campos_extra WHERE id=$1`, [id(req.params.id)]);
  if (!cur || !puedeExtra(req, cur.sede_id)) return res.status(404).json({ error: 'Campo no encontrado' });
  const p = extraPayload({ ...cur, ...(req.body || {}), sede_id: cur.sede_id });
  if (!p.nombre) return res.status(400).json({ error: 'Escribe el nombre del campo' });
  const { rows: [x] } = await q(`UPDATE liq_campos_extra SET nombre=$2, tipo=$3, efecto=$4, obligatorio=$5, ayuda=$6, zonas=$7, orden=$8, active=$9 WHERE id=$1 RETURNING *`,
    [cur.id, p.nombre, p.tipo, p.efecto, p.obligatorio, p.ayuda, p.zonas, p.orden, (req.body || {}).active !== false]);
  const { rows } = await q(`SELECT id FROM liquidaciones WHERE estado IN ('EN_DILIGENCIAMIENTO','ENVIADA','OBSERVADA') AND ($1::int IS NULL OR sede_id=$1) AND fecha >= $2`, [cur.sede_id, T.addDays(T.today(), -7)]);
  for (const l of rows) await S.recalcular(l.id);
  audit(req.user.id, 'liq_campo_editado', x);
  res.json(x);
});
r.delete('/campos-extra/:id', async (req, res) => {
  const { rows: [cur] } = await q(`SELECT * FROM liq_campos_extra WHERE id=$1`, [id(req.params.id)]);
  if (!cur || !puedeExtra(req, cur.sede_id)) return res.status(404).json({ error: 'Campo no encontrado' });
  // Se desactiva (no se borra) para conservar lo que ya se llenó
  await q(`UPDATE liq_campos_extra SET active=false WHERE id=$1`, [cur.id]);
  audit(req.user.id, 'liq_campo_quitado', { id: cur.id, nombre: cur.nombre });
  res.json({ ok: true });
});

r.post('/tarifas', async (req, res) => {
  const b = req.body || {};
  const valor = Number(b.valor), sede = id(b.sede_id);
  if (!S.TARIFA_KEY[b.codigo] || !Number.isInteger(valor) || valor < 0 || valor > 10e6 || !T.isDate(b.vigente_desde))
    return res.status(400).json({ error: 'Revisa la tarifa, el valor y la fecha desde la que rige' });
  if (!sedeDeCfg(req, res, sede)) return;
  const { rows: [antes] } = await q(`SELECT valor FROM liq_tarifas WHERE sede_id=$1 AND codigo=$2 AND vigente_desde=$3`, [sede, b.codigo, b.vigente_desde]);
  await q(`INSERT INTO liq_tarifas (sede_id, codigo, valor, vigente_desde, created_by) VALUES ($1,$2,$3,$4,$5)
    ON CONFLICT (sede_id, codigo, vigente_desde) DO UPDATE SET valor=$3, created_by=$5, created_at=now()`, [sede, b.codigo, valor, b.vigente_desde, req.user.id]);
  // Solo las liquidaciones abiertas de esa sede y esas fechas toman la nueva tarifa
  const { rows } = await q(`SELECT id FROM liquidaciones WHERE sede_id=$1 AND fecha >= $2 AND estado IN ('EN_DILIGENCIAMIENTO','ENVIADA','OBSERVADA')`, [sede, b.vigente_desde]);
  for (const x of rows) await S.recalcular(x.id);
  audit(req.user.id, 'liq_tarifa', { sede_id: sede, codigo: b.codigo, antes: antes ? antes.valor : null, valor, desde: b.vigente_desde });
  res.json({ ok: true, recalculadas: rows.length });
});

// ---------- Vistas por sede (la liquidación siempre se mira de una sede a la vez) ----------
/** Sede de la consulta: la pedida (si tiene acceso) o la única que tiene. */
function unaSede(req, res) {
  let sid = id(req.query.sede_id);
  if (!sid && req.allowed && req.allowed.length === 1) sid = req.allowed[0];
  if (!sid) { res.status(400).json({ error: 'Elige una sede' }); return null; }
  if (!canSede(req, sid)) { res.status(403).json({ error: 'No tienes acceso a esa sede' }); return null; }
  return sid;
}
const rango = (req, dias = 29) => {
  const to = T.isDate(req.query.to) ? req.query.to : T.today();
  let from = T.isDate(req.query.from) ? req.query.from : T.addDays(to, -dias);
  if (from > to) from = to;
  if (T.addDays(from, 366) < to) from = T.addDays(to, -366);
  return [from, to];
};
r.get('/hoja', async (req, res) => {
  const sid = unaSede(req, res); if (!sid) return;
  res.json(await R.hoja(sid, T.isDate(req.query.fecha) ? req.query.fecha : T.today()));
});
r.get('/historial', async (req, res) => {
  const sid = unaSede(req, res); if (!sid) return;
  res.json(await R.historial(sid, ...rango(req)));
});
r.get('/informe', async (req, res) => {
  const sid = unaSede(req, res); if (!sid) return;
  res.json({ ...(await R.informe(sid, ...rango(req))), sede: await R.sedeInfo(sid) });
});
r.get('/seguimiento', async (req, res) => {
  const sid = unaSede(req, res); if (!sid) return;
  res.json(await R.seguimiento(sid, ...rango(req)));
});
r.get('/seguimiento/:uid', async (req, res) => {
  const sid = unaSede(req, res); if (!sid) return;
  const out = await R.seguimiento(sid, ...rango(req, 59), id(req.params.uid));
  if (!out.mensajeros.length) return res.status(404).json({ error: 'Mensajero no encontrado' });
  res.json({ ...out.mensajeros[0], from: out.from, to: out.to, novedades: out.novedades });
});

// ---------- Excusas (novedades): por qué un mensajero no llenó un día ----------
r.post('/novedades', async (req, res) => {
  const b = req.body || {};
  const uid = id(b.user_id), fecha = T.isDate(b.fecha) ? b.fecha : null;
  const { rows: [u] } = await q(`SELECT id, sede_id FROM users WHERE id=$1 AND role='mensajero' AND deleted_at IS NULL`, [uid]);
  if (!u || !canSede(req, u.sede_id)) return res.status(404).json({ error: 'Mensajero no encontrado' });
  if (!fecha || fecha > T.addDays(T.today(), 60)) return res.status(400).json({ error: 'Fecha inválida' });
  if (!R.NOVEDADES[b.tipo]) return res.status(400).json({ error: 'Elige el motivo' });
  const { rows: [ya] } = await q(`SELECT 1 FROM liquidaciones WHERE user_id=$1 AND fecha=$2 AND estado<>'ANULADA' LIMIT 1`, [uid, fecha]);
  if (ya) return res.status(409).json({ error: 'Ese día ya tiene liquidación. Anúlala primero si de verdad no trabajó.' });
  const { rows: [nv] } = await q(`
    INSERT INTO liq_novedades (user_id, sede_id, fecha, tipo, nota, created_by) VALUES ($1,$2,$3,$4,$5,$6)
    ON CONFLICT (user_id, fecha) DO UPDATE SET tipo=$4, nota=$5, created_by=$6, created_at=now() RETURNING *`,
    [uid, u.sede_id, fecha, b.tipo, s(b.nota, 300), req.user.id]);
  audit(req.user.id, 'liq_novedad', { user_id: uid, fecha, tipo: b.tipo });
  res.status(201).json(nv);
});
r.delete('/novedades/:nid', async (req, res) => {
  const { rows: [nv] } = await q(`SELECT * FROM liq_novedades WHERE id=$1`, [id(req.params.nid)]);
  if (!nv || !canSede(req, nv.sede_id)) return res.status(404).json({ error: 'Excusa no encontrada' });
  await q(`DELETE FROM liq_novedades WHERE id=$1`, [nv.id]);
  audit(req.user.id, 'liq_novedad_borrada', { user_id: nv.user_id, fecha: nv.fecha });
  res.json({ ok: true });
});

// ---------- Campos que se llenan en cada sede ----------
r.put('/sedes/:id/campos', async (req, res) => {
  const sid = id(req.params.id);
  if (!canSede(req, sid)) return res.status(403).json({ error: 'No tienes acceso a esa sede' });
  const b = req.body || {}, c = {};
  for (const k of Object.keys(S.CAMPOS_DEF)) if (k !== 'operadores') c[k] = b[k] !== false;
  // Los operadores no se guardan aquí: cada sede los escoge en liq_sede_operadores (Configuración → Operadores)
  await q(`UPDATE sedes SET liq_campos=$2, updated_at=now() WHERE id=$1`, [sid, JSON.stringify(c)]);
  // Las liquidaciones abiertas de esa sede se recalculan con los campos nuevos
  const { rows } = await q(`SELECT id FROM liquidaciones WHERE sede_id=$1 AND estado IN ('EN_DILIGENCIAMIENTO','ENVIADA','OBSERVADA')`, [sid]);
  for (const x of rows) await S.recalcular(x.id);
  audit(req.user.id, 'liq_campos', { sede_id: sid, campos: c });
  res.json({ ok: true, campos: S.camposSede(c), recalculadas: rows.length });
});

r.post('/crear', async (req, res) => {
  const b = req.body || {};
  const uid = id(b.user_id), fecha = T.isDate(b.fecha) ? b.fecha : T.today();
  const { rows: [u] } = await q(`SELECT id, sede_id FROM users WHERE id=$1 AND role='mensajero' AND deleted_at IS NULL`, [uid]);
  if (!u || !canSede(req, u.sede_id)) return res.status(404).json({ error: 'Mensajero no encontrado' });
  const esquema = S.ESQUEMAS[b.esquema] ? b.esquema : undefined;
  if (esquema && S.ESQUEMAS[esquema].llevaZona && !id(b.zona_id)) return res.status(400).json({ error: 'Elige la zona' });
  const { rows: [m] } = await q(`SELECT COALESCE(max(linea),0) AS n FROM liquidaciones WHERE user_id=$1 AND fecha=$2`, [uid, fecha]);
  try {
    await q(`DELETE FROM liq_novedades WHERE user_id=$1 AND fecha=$2`, [uid, fecha]);
    const lid = await S.crear(uid, fecha, { linea: m.n + 1, esquema, zona_id: esquema ? id(b.zona_id) : undefined, createdBy: req.user.id });
    let l = await S.cargar(lid);
    if (l.esquema === 'NO_LABORO' && !S.tieneDatos(l)) l = await S.aprobar(lid, req.user.id);
    audit(req.user.id, 'liq_linea_creada', { id: lid, user_id: uid, fecha, esquema: l.esquema });
    res.status(201).json({ id: lid });
  } catch (e) { fail(res, e); }
});

r.post('/aprobar-lote', async (req, res) => {
  const fecha = T.isDate((req.body || {}).fecha) ? req.body.fecha : T.today();
  const p = [fecha];
  const { rows } = await q(`SELECT id FROM liquidaciones l WHERE fecha=$1 AND estado='ENVIADA' AND semaforo<>'ROJA' AND jsonb_array_length(bloqueantes)=0${sedeSql('l.sede_id', req.sedes, p)}`, p);
  let ok = 0; const errores = [];
  for (const x of rows) {
    try {
      const l = await S.aprobar(x.id, req.user.id); // recalcula: si aparece una alerta roja nueva, no se aprueba
      if (l.semaforo === 'ROJA') errores.push(x.id); else ok++;
    } catch (e) { errores.push(x.id); }
  }
  audit(req.user.id, 'liq_aprobacion_lote', { fecha, aprobadas: ok });
  res.json({ aprobadas: ok, no_aprobadas: errores.length });
});

// ---------- Una liquidación ----------
r.get('/:id', async (req, res) => {
  const x = await own(req, res); if (!x) return;
  const l = await S.recalcular(x.id);
  const { rows: hist } = await q(`SELECT a.action, a.detail, a.created_at, u.full_name FROM audit_log a LEFT JOIN users u ON u.id=a.user_id
    WHERE a.action LIKE 'liq_%' AND $1 IN (a.detail->>'id', a.detail->>'liquidacion_id') ORDER BY a.id DESC LIMIT 20`, [String(x.id)]);
  res.json({ ...l, cambios: await S.cambios(x.id), esquema_txt: S.ESQUEMAS[l.esquema].etiqueta, lleva_zona: S.ESQUEMAS[l.esquema].llevaZona, zonas: await S.zonasPara(l.sede_id, l.fecha), historial: hist,
    settings: { empresa: (await getSettings()).empresa } });
});

// Topes y tarifas por zona con vigencia (la zona debe ser de una sede a la que tienes acceso)
async function zonaDe(req, res, zid) {
  const { rows: [z] } = await q(`SELECT id, sede_id FROM liq_zonas WHERE id=$1`, [zid]);
  if (!z || !canSede(req, z.sede_id)) { res.status(404).json({ error: 'Zona no encontrada' }); return null; }
  return z;
}
r.post('/zonas/:id/vigencias/preview', async (req, res) => {
  const zid = id(req.params.id);
  if (!await zonaDe(req, res, zid)) return;
  try { res.json(await S.previewCambio(zid, req.body || {})); } catch (e) { fail(res, e); }
});
r.post('/zonas/:id/vigencias', async (req, res) => {
  const zid = id(req.params.id);
  if (!await zonaDe(req, res, zid)) return;
  try {
    const out = await S.cambiarZona(zid, req.body || {}, req.user.id);
    audit(req.user.id, 'liq_zona_vigencia', { zona_id: zid, desde: out.desde, hasta: out.hasta, recalculadas: out.recalculadas });
    res.json({ ok: true, ...out });
  } catch (e) { fail(res, e); }
});
r.put('/:id/actualizar-valores', async (req, res) => {
  const x = await own(req, res); if (!x) return;
  try {
    const l = await S.actualizarValores(x.id, (req.body || {}).motivo, req.user.id);
    audit(req.user.id, 'liq_valores_actualizados', { id: x.id, motivo: String((req.body || {}).motivo || '').slice(0, 200) });
    res.json({ ok: true, valores: l.valores_origen });
  } catch (e) { fail(res, e); }
});
r.put('/:id/asignar', async (req, res) => {
  const x = await own(req, res); if (!x) return;
  const b = req.body || {};
  try {
    const l = await S.asignar(x.id, {
      esquema: b.esquema, zona_id: b.zona_id === undefined ? undefined : id(b.zona_id),
      minimo: b.minimo === '' || b.minimo == null ? undefined : Number(b.minimo), minimo_motivo: b.minimo_motivo,
      otros_pagos: b.otros_pagos === '' || b.otros_pagos == null ? undefined : Number(b.otros_pagos), otros_motivo: b.otros_motivo,
      tarifa_manual: b.tarifa_manual === undefined ? undefined : (b.tarifa_manual === null || b.tarifa_manual === '' ? null : Number(b.tarifa_manual)),
      tarifa_motivo: b.tarifa_motivo,
    }, req.user.id, 'admin');
    audit(req.user.id, 'liq_asignacion', { id: x.id, esquema: l.esquema, zona: l.zona_nombre, minimo: l.paqueteo_minimo, otros: l.otros_pagos });
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});

for (const accion of ['observar', 'anular', 'reabrir']) {
  r.post(`/:id/${accion}`, async (req, res) => {
    const x = await own(req, res); if (!x) return;
    const nota = s((req.body || {}).nota, 500);
    if (!nota) return res.status(400).json({ error: accion === 'observar' ? 'Escribe qué debe corregir el mensajero' : 'Escribe el motivo' });
    try {
      await S.transicion(x.id, accion, { userId: req.user.id, nota });
      audit(req.user.id, 'liq_' + accion, { id: x.id, nota });
      res.json({ ok: true });
    } catch (e) { fail(res, e); }
  });
}

r.post('/:id/aprobar', async (req, res) => {
  const x = await own(req, res); if (!x) return;
  try {
    const l = await S.aprobar(x.id, req.user.id);
    audit(req.user.id, 'liq_aprobar', { id: x.id, neto: l.resultado.efectivoNeto });
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});

// ---------- El liquidador llena o corrige los datos (mientras esté abierta) ----------
async function abierta(req, res) {
  const x = await own(req, res); if (!x) return null;
  if (x.estado === 'APROBADA' || x.estado === 'ANULADA') { res.status(409).json({ error: 'Está aprobada o anulada. Reábrela para corregir.' }); return null; }
  return x;
}
r.put('/:id/lineas', async (req, res) => {
  const x = await abierta(req, res); if (!x) return;
  await S.guardarLineas(x.id, (req.body || {}).lineas, { userId: req.user.id, origen: 'admin' });
  await S.guardarExtras(x.id, (req.body || {}).extras, { userId: req.user.id, origen: 'admin' });
  const l = await S.recalcular(x.id, { conAlertas: x.estado !== 'EN_DILIGENCIAMIENTO' });
  res.json({ ok: true, resultado: l.resultado, semaforo: l.semaforo, alertas: l.alertas, bloqueantes: l.bloqueantes, estado: l.estado });
});
r.post('/:id/transferencias', async (req, res) => {
  const x = await abierta(req, res); if (!x) return;
  const b = req.body || {};
  const [foto] = await ownPhotos(req.user.id, [b.foto_id]);
  try {
    const monto = await S.addTransferencia(x.id, b, foto, { userId: req.user.id, origen: 'admin' });
    audit(req.user.id, 'liq_transferencia', { id: x.id, monto, por_admin: true });
  } catch (e) { return fail(res, e); }
  await S.recalcular(x.id, { conAlertas: x.estado !== 'EN_DILIGENCIAMIENTO' });
  res.status(201).json({ ok: true });
});
r.post('/:id/veredas', async (req, res) => {
  const x = await abierta(req, res); if (!x) return;
  const b = req.body || {};
  const [foto] = await ownPhotos(req.user.id, [b.foto_id]);
  try { await S.addVereda(x.id, b, foto, { userId: req.user.id, origen: 'admin' }); } catch (e) { return fail(res, e); }
  await S.recalcular(x.id, { conAlertas: x.estado !== 'EN_DILIGENCIAMIENTO' });
  res.status(201).json({ ok: true });
});
for (const path of ['transferencias', 'veredas']) {
  r.delete(`/:id/${path}/:sub`, async (req, res) => {
    const x = await abierta(req, res); if (!x) return;
    await S.borrarItem(x.id, path, id(req.params.sub), { userId: req.user.id, origen: 'admin' });
    await S.recalcular(x.id, { conAlertas: x.estado !== 'EN_DILIGENCIAMIENTO' });
    audit(req.user.id, 'liq_datos_editados', { id: x.id, borrado: path });
    res.json({ ok: true });
  });
}

r.put('/transferencias/:tid', async (req, res) => {
  const { rows: [t] } = await q(`SELECT t.id, l.id AS lid, l.sede_id, l.estado FROM liq_transferencias t JOIN liquidaciones l ON l.id=t.liquidacion_id WHERE t.id=$1`, [id(req.params.tid)]);
  if (!t || !canSede(req, t.sede_id)) return res.status(404).json({ error: 'Transferencia no encontrada' });
  if (t.estado === 'APROBADA' || t.estado === 'ANULADA') return res.status(409).json({ error: 'La liquidación ya está cerrada' });
  const b = req.body || {};
  const v = ['PENDIENTE', 'VERIFICADA', 'RECHAZADA'].includes(b.verificacion) ? b.verificacion : 'PENDIENTE';
  if (v === 'RECHAZADA' && !s(b.nota)) return res.status(400).json({ error: 'Escribe por qué la rechazas' });
  await q(`UPDATE liq_transferencias SET verificacion=$2, nota=$3 WHERE id=$1`, [t.id, v, v === 'RECHAZADA' ? s(b.nota, 300) : null]);
  await S.logCambio(t.lid, { campo: 'verificación', antes: null, despues: `Transferencia ${v.toLowerCase()}${v === 'RECHAZADA' ? ': ' + s(b.nota, 300) : ''}`, userId: req.user.id, origen: 'admin' });
  await S.recalcular(t.lid);
  audit(req.user.id, 'liq_verificacion', { id: t.lid, transferencia: t.id, verificacion: v });
  res.json({ ok: true });
});

// ---------- Excel ----------
r.get('/export/dia.xlsx', async (req, res) => {
  const fecha = T.isDate(req.query.fecha) ? req.query.fecha : T.today();
  await exportDia(res, fecha, req.sedes);
});
r.get('/export/periodo.xlsx', async (req, res) => {
  const to = T.isDate(req.query.to) ? req.query.to : T.today();
  let from = T.isDate(req.query.from) ? req.query.from : T.addDays(to, -29);
  if (from > to) from = to;
  if (T.addDays(from, 366) < to) from = T.addDays(to, -366);
  await exportPeriodo(res, from, to, req.sedes);
});

module.exports = r;
