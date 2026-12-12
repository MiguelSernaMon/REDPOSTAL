'use strict';
// Servicio de liquidación: carga, cálculo, validaciones (bloqueantes y alertas) y estados.
const { q, pool, getSettings } = require('../db');
const T = require('../time');
const { calcular, ENGINE_VERSION, ESQUEMAS } = require('./engine');

const CANALES = [
  { valor: 'NEQUI', etiqueta: 'Nequi' }, { valor: 'DAVIPLATA', etiqueta: 'Daviplata' }, { valor: 'BANCOLOMBIA', etiqueta: 'Bancolombia' },
  { valor: 'TRANSFIYA', etiqueta: 'Transfiya' }, { valor: 'PSE', etiqueta: 'PSE' }, { valor: 'OTRO', etiqueta: 'Otro' },
];
const TARIFA_KEY = { EXTRA_ESTANDAR: 'extraEstandar', EXTRA_PRIORITARIO: 'extraPrioritario', VEREDA: 'vereda', EXTERNO_RUTA: 'externoRuta', EXTERNO_PRIORITARIO: 'externoPrioritario' };
const TARIFA_TXT = { EXTRA_ESTANDAR: 'Paquete extra (ruta estándar)', EXTRA_PRIORITARIO: 'Paquete extra (prioritario)', VEREDA: 'Vereda', EXTERNO_RUTA: 'Apoyo externo ruta (por paquete)', EXTERNO_PRIORITARIO: 'Apoyo externo prioritario (por paquete)' };
const EDITABLE_MENSAJERO = ['EN_DILIGENCIAMIENTO', 'OBSERVADA'];
const pesos = n => '$' + Math.round(n).toLocaleString('es-CO');

/** Tarifas vigentes en una fecha (R-15). */
async function tarifasPara(fecha, client = { query: q }) {
  const { rows } = await client.query(`
    SELECT DISTINCT ON (codigo) codigo, valor FROM liq_tarifas WHERE vigente_desde <= $1 ORDER BY codigo, vigente_desde DESC`, [fecha]);
  const t = { extraEstandar: 0, extraPrioritario: 0, vereda: 0, externoRuta: 0, externoPrioritario: 0 };
  for (const r of rows) t[TARIFA_KEY[r.codigo]] = r.valor;
  return t;
}

async function operadoresActivos() {
  const { rows } = await q(`SELECT * FROM liq_operadores WHERE active ORDER BY orden, id`);
  return rows;
}

/** Zonas visibles para una sede (las propias y las compartidas). */
async function zonasPara(sedeId) {
  const { rows } = await q(`SELECT id, nombre, paqueteo_minimo, sede_id FROM liq_zonas WHERE active AND (sede_id IS NULL OR sede_id=$1) ORDER BY nombre`, [sedeId]);
  return rows;
}

/** Carga una liquidación completa: cabecera, mensajero, operadores con planilla, transferencias y veredas. */
async function cargar(id) {
  const { rows: [l] } = await q(`
    SELECT l.*, u.full_name, u.username, u.foto_id AS user_foto, s.nombre AS sede, ap.full_name AS aprobada_por_nombre
    FROM liquidaciones l JOIN users u ON u.id=l.user_id LEFT JOIN sedes s ON s.id=l.sede_id LEFT JOIN users ap ON ap.id=l.aprobada_por
    WHERE l.id=$1`, [id]);
  if (!l) return null;
  const [ops, { rows: lineas }, { rows: trans }, { rows: ver }] = await Promise.all([
    operadoresActivos(),
    q(`SELECT * FROM liq_lineas WHERE liquidacion_id=$1`, [id]),
    q(`SELECT t.*, f.sha256 FROM liq_transferencias t LEFT JOIN fotos f ON f.id=t.foto_id WHERE t.liquidacion_id=$1 ORDER BY t.id`, [id]),
    q(`SELECT * FROM liq_veredas WHERE liquidacion_id=$1 ORDER BY id`, [id]),
  ]);
  // Operadores: los activos más cualquiera que ya tenga datos en esta liquidación
  const usados = new Set([...lineas.map(x => x.operador_id), ...trans.map(x => x.operador_id), ...ver.map(x => x.operador_id)]);
  let lista = ops;
  if ([...usados].some(oid => !ops.some(o => o.id === oid))) {
    const { rows } = await q(`SELECT * FROM liq_operadores WHERE id = ANY($1::int[]) OR active ORDER BY orden, id`, [[...usados]]);
    lista = rows;
  }
  l.operadores = lista.map(o => {
    const ln = lineas.find(x => x.operador_id === o.id) || {};
    return {
      id: o.id, codigo: o.codigo, nombre: o.nombre, maneja_recaudo: o.maneja_recaudo, maneja_desglose: o.maneja_desglose, maneja_veredas: o.maneja_veredas,
      planilla: { total: ln.total_planilla || 0, devoluciones: ln.devoluciones || 0, dobles: ln.dobles || 0, dejados: ln.dejados_oficina || 0 },
      recaudo: { domicilios: ln.efectivo_domicilios || 0, cuotas: ln.efectivo_cuotas || 0 },
      transferencias: trans.filter(t => t.operador_id === o.id),
      veredas: ver.filter(v => v.operador_id === o.id),
    };
  });
  return l;
}

/** Entrada del motor a partir de la liquidación cargada. */
function entradaMotor(l, tarifas) {
  return {
    esquemaPago: l.esquema,
    paqueteoMinimo: l.paqueteo_minimo,
    tarifas,
    otrosPagos: l.otros_pagos || 0,
    lineas: l.operadores.map(o => ({
      operadorId: o.codigo,
      totalPlanilla: o.planilla.total, devoluciones: o.planilla.devoluciones, dobles: o.planilla.dobles, dejadosOficina: o.planilla.dejados,
      efectivoDomicilios: o.maneja_recaudo ? o.recaudo.domicilios : 0,
      efectivoCuotasModeradoras: o.maneja_recaudo ? o.recaudo.cuotas : 0,
      transferencias: o.transferencias.reduce((a, t) => a + t.monto, 0),
      cantidadTransferencias: o.transferencias.length,
      veredas: o.veredas.length,
    })),
  };
}

/** Bloqueantes (B-01 … B-08): impiden enviar. Función pura. */
function bloqueantes(l) {
  const out = [];
  const add = (codigo, mensaje) => { if (!out.some(p => p.codigo === codigo)) out.push({ codigo, mensaje }); };
  const nums = o => [o.planilla.total, o.planilla.devoluciones, o.planilla.dobles, o.planilla.dejados, o.recaudo.domicilios, o.recaudo.cuotas,
    ...o.transferencias.map(t => t.monto), o.veredas.length];
  if (l.operadores.some(o => nums(o).some(n => n < 0))) add('B-07', 'Ningún valor puede ser negativo.');
  if (l.esquema === 'NO_LABORO' && l.operadores.some(o => nums(o).some(n => n !== 0)))
    add('B-05', "Hoy estás marcado como 'no laboró': no puedes registrar paquetes ni dinero.");
  for (const o of l.operadores) {
    if (o.planilla.dobles + o.planilla.dejados > o.planilla.total) add('B-02', `En ${o.nombre}: los dobles y los dejados en oficina suman más que el total de la planilla.`);
    if (o.planilla.devoluciones > o.planilla.total) add('B-02', `En ${o.nombre}: las devoluciones superan el total de la planilla.`);
    const gest = o.planilla.total - o.planilla.dobles - o.planilla.dejados;
    if (o.veredas.length > gest) add('B-06', `En ${o.nombre}: registraste más veredas que paquetes gestionados.`);
    if (o.transferencias.some(t => t.monto <= 0 || !String(t.referencia || '').trim())) add('B-03', 'Hay una transferencia sin monto o sin número de referencia.');
    const sinFoto = o.transferencias.find(t => !t.foto_id);
    if (sinFoto) add('B-01', `La transferencia de ${pesos(sinFoto.monto)} no tiene foto del comprobante.`);
    const rech = o.transferencias.find(t => t.verificacion === 'RECHAZADA');
    if (rech) add('B-08', `El liquidador rechazó la transferencia de ${pesos(rech.monto)}${rech.nota ? ': ' + rech.nota : ''}. Bórrala y regístrala bien.`);
  }
  const gestTot = l.operadores.reduce((a, o) => a + o.planilla.total - o.planilla.dobles - o.planilla.dejados, 0);
  const efectivo = l.operadores.reduce((a, o) => a + (o.maneja_recaudo ? o.recaudo.domicilios + o.recaudo.cuotas : 0), 0);
  if (gestTot === 0 && efectivo > 0) add('B-04', 'Registraste dinero pero ningún paquete.');
  return out;
}

/** Alertas rojas y amarillas (A-01 … A-14) para el liquidador. Consultan el histórico. */
async function alertas(l, r, settings) {
  const out = [];
  const roja = (codigo, mensaje) => out.push({ codigo, severidad: 'ROJA', mensaje });
  const amarilla = (codigo, mensaje) => out.push({ codigo, severidad: 'AMARILLA', mensaje });
  const trans = l.operadores.flatMap(o => o.transferencias);
  const bruto = l.operadores.reduce((a, o) => a + (o.maneja_recaudo ? o.recaudo.domicilios + o.recaudo.cuotas : 0), 0);
  const transferido = trans.reduce((a, t) => a + t.monto, 0);
  const deRuta = l.esquema === 'RUTA_ESTANDAR' || l.esquema === 'PRIORITARIO';

  // A-01 comprobante reciclado (misma huella de archivo en otra liquidación)
  const hashes = trans.filter(t => t.sha256).map(t => t.sha256);
  if (hashes.length) {
    const { rows: [dup] } = await q(`
      SELECT u.full_name, l.fecha FROM liq_transferencias t JOIN fotos f ON f.id=t.foto_id JOIN liquidaciones l ON l.id=t.liquidacion_id JOIN users u ON u.id=l.user_id
      WHERE f.sha256 = ANY($1::text[]) AND t.liquidacion_id<>$2 AND l.estado<>'ANULADA' LIMIT 1`, [hashes, l.id]);
    if (dup) roja('A-01', `Comprobante repetido: la misma foto ya la usó ${dup.full_name} el ${dup.fecha}.`);
    const inner = hashes.filter((h, i) => hashes.indexOf(h) !== i);
    if (inner.length) roja('A-01', 'La misma foto de comprobante está en dos transferencias de esta liquidación.');
  }
  // A-02 la empresa le debe al mensajero
  if (r.efectivoNeto < 0) roja('A-02', `La empresa le debe ${pesos(-r.efectivoNeto)} al mensajero. Revisa que los paquetes estén bien digitados.`);
  // A-03 recaudo fuera de ±3σ (mín. 10 muestras del mismo mensajero en la misma zona)
  if (l.zona_id) {
    const { rows: [st] } = await q(`
      SELECT count(*) AS n, avg((resultado->>'recaudoTotal')::numeric) AS media, stddev_pop((resultado->>'recaudoTotal')::numeric) AS sd
      FROM liquidaciones WHERE user_id=$1 AND zona_id=$2 AND estado='APROBADA' AND fecha < $3 AND fecha >= $3::date - 120`, [l.user_id, l.zona_id, l.fecha]);
    if (st.n >= 10 && Number(st.sd) > 0 && Math.abs(r.recaudoTotal - Number(st.media)) > 3 * Number(st.sd))
      roja('A-03', `Recaudo de ${pesos(r.recaudoTotal)} fuera de lo normal para este mensajero (promedio ${pesos(Number(st.media))}).`);
  }
  // A-04 transferencias > 60% del recaudo bruto
  if (bruto > 0 && transferido * 10 > bruto * 6) roja('A-04', `Las transferencias son el ${Math.round(transferido * 100 / bruto)}% del recaudo (más del 60%).`);
  // A-06 más de 20 extras
  if (deRuta && r.extrasAPagar > 20) roja('A-06', `${r.extrasAPagar} paquetes extra: revisa la planilla.`);
  // A-08 misma referencia dos veces (en esta liquidación o en otra)
  const vistas = new Set();
  for (const t of trans) {
    const k = t.canal + '|' + String(t.referencia).trim().toUpperCase();
    if (vistas.has(k)) { roja('A-08', `Hay dos transferencias con la misma referencia ${String(t.referencia).toUpperCase()}.`); break; }
    vistas.add(k);
  }
  if (trans.length) {
    const { rows: [otra] } = await q(`
      SELECT t.referencia, u.full_name, l.fecha FROM liq_transferencias t JOIN liquidaciones l ON l.id=t.liquidacion_id JOIN users u ON u.id=l.user_id
      WHERE t.liquidacion_id<>$1 AND l.estado<>'ANULADA' AND (t.canal || '|' || upper(trim(t.referencia))) = ANY($2::text[]) LIMIT 1`,
      [l.id, trans.map(t => t.canal + '|' + String(t.referencia).trim().toUpperCase())]);
    if (otra) roja('A-08', `La referencia ${otra.referencia} ya se registró el ${otra.fecha} (${otra.full_name}).`);
  }
  // A-09 cambió de zona respecto a su jornada anterior
  if (l.zona_id) {
    const { rows: [ant] } = await q(`SELECT zona_id, zona_nombre FROM liquidaciones WHERE user_id=$1 AND fecha<$2 AND estado<>'ANULADA' AND zona_id IS NOT NULL ORDER BY fecha DESC LIMIT 1`, [l.user_id, l.fecha]);
    if (ant && ant.zona_id !== l.zona_id) amarilla('A-09', `Cambió de zona (antes: ${ant.zona_nombre}).`);
  }
  // A-10 devoluciones > 15 %
  const tot = l.operadores.reduce((a, o) => a + o.planilla.total, 0), dev = l.operadores.reduce((a, o) => a + o.planilla.devoluciones, 0);
  if (tot > 0 && dev * 100 > tot * 15) amarilla('A-10', `Devoluciones del ${Math.round(dev * 100 / tot)}% de la planilla (más del 15%).`);
  // A-11 enviada después de la hora de corte
  if (l.enviada_at) {
    const b = T.bogota(new Date(l.enviada_at));
    if (b.date > l.fecha || b.hhmm > settings.liq_hora_corte) amarilla('A-11', `Enviada después de la hora de corte (${settings.liq_hora_corte}).`);
  }
  // A-12 no llegó al mínimo
  if (deRuta && r.gestionadosTotales < l.paqueteo_minimo) amarilla('A-12', `No alcanzó el mínimo (${r.gestionadosTotales} de ${l.paqueteo_minimo}): no genera pago extra.`);
  // A-14 paquetes sin recaudo
  if (deRuta && r.gestionadosTotales > 0 && bruto === 0 && l.operadores.some(o => o.maneja_recaudo)) amarilla('A-14', 'Tiene paquetes gestionados pero ningún recaudo.');
  // Mínimo especial puesto a mano
  if (l.minimo_motivo) amarilla('M-01', `Mínimo especial (${l.paqueteo_minimo}): ${l.minimo_motivo}`);
  return out;
}

const semaforoDe = (bloq, al) => (bloq.length || al.some(a => a.severidad === 'ROJA') ? 'ROJA' : al.length ? 'AMARILLA' : 'LIMPIA');

/**
 * Recalcula y guarda resultado, bloqueantes y (si ya se envió) alertas. No toca una liquidación aprobada/anulada.
 * Devuelve la liquidación cargada con `resultado` y `bloqueantes`.
 */
async function recalcular(id, { conAlertas } = {}) {
  const l = await cargar(id);
  if (!l) return null;
  if (l.estado === 'APROBADA' || l.estado === 'ANULADA') return l;
  const settings = await getSettings();
  const tarifas = await tarifasPara(l.fecha);
  const r = calcular(entradaMotor(l, tarifas));
  const bloq = bloqueantes(l);
  const enviada = l.estado !== 'EN_DILIGENCIAMIENTO';
  const al = (conAlertas || enviada) ? await alertas(l, r, settings) : l.alertas;
  await q(`UPDATE liquidaciones SET resultado=$2, engine_version=$3, bloqueantes=$4, alertas=$5, semaforo=$6, tarifas=$7, updated_at=now() WHERE id=$1`,
    [id, JSON.stringify(r), ENGINE_VERSION, JSON.stringify(bloq), JSON.stringify(al), semaforoDe(bloq, al), JSON.stringify(tarifas)]);
  Object.assign(l, { resultado: r, engine_version: ENGINE_VERSION, bloqueantes: bloq, alertas: al, semaforo: semaforoDe(bloq, al), tarifas });
  return l;
}

/** Zona y esquema por defecto: los de su última liquidación, o los de su perfil. */
async function defaultsPara(userId) {
  const { rows: [ult] } = await q(`SELECT esquema, zona_id FROM liquidaciones WHERE user_id=$1 AND estado<>'ANULADA' ORDER BY fecha DESC, linea LIMIT 1`, [userId]);
  const { rows: [u] } = await q(`SELECT liq_zona_id, liq_esquema FROM users WHERE id=$1`, [userId]);
  let esquema = (ult && ult.esquema !== 'NO_LABORO' && ult.esquema) || (u && u.liq_esquema) || 'RUTA_ESTANDAR';
  let zona = (ult && ult.zona_id) || (u && u.liq_zona_id) || null;
  if (!ESQUEMAS[esquema].llevaZona) zona = null;
  return { esquema, zona };
}

/** Crea la línea de un mensajero para un día (si no existe esa línea). */
async function crear(userId, fecha, { linea = 1, esquema, zona_id, createdBy } = {}) {
  const { rows: [u] } = await q(`SELECT id, sede_id FROM users WHERE id=$1`, [userId]);
  if (!esquema) { const d = await defaultsPara(userId); esquema = d.esquema; if (zona_id === undefined) zona_id = d.zona; }
  if (!ESQUEMAS[esquema].llevaZona) zona_id = null;
  let zonaNombre = null, minimo = 0;
  if (zona_id) {
    const { rows: [z] } = await q(`SELECT nombre, paqueteo_minimo FROM liq_zonas WHERE id=$1`, [zona_id]);
    if (z) { zonaNombre = z.nombre; minimo = z.paqueteo_minimo; } else zona_id = null;
  }
  const { rows: [l] } = await q(`
    INSERT INTO liquidaciones (user_id, sede_id, fecha, linea, esquema, zona_id, zona_nombre, paqueteo_minimo, created_by, estado)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, $10)
    ON CONFLICT (user_id, fecha, linea) DO NOTHING RETURNING id`,
    [userId, u.sede_id, fecha, linea, esquema, zona_id, zonaNombre, minimo, createdBy || userId, 'EN_DILIGENCIAMIENTO']);
  if (!l) { const { rows: [ex] } = await q(`SELECT id FROM liquidaciones WHERE user_id=$1 AND fecha=$2 AND linea=$3`, [userId, fecha, linea]); return ex.id; }
  await recalcular(l.id);
  return l.id;
}

/** Cambia zona/esquema/mínimo especial/otros pagos (liquidador). Recalcula. */
async function asignar(id, { esquema, zona_id, minimo, minimo_motivo, otros_pagos, otros_motivo }, userId) {
  const cur = await cargar(id);
  if (!cur) throw Object.assign(new Error('Liquidación no encontrada'), { status: 404 });
  if (cur.estado === 'APROBADA' || cur.estado === 'ANULADA') throw Object.assign(new Error('Ya está aprobada o anulada: no se puede cambiar'), { status: 409, expose: true });
  esquema = ESQUEMAS[esquema] ? esquema : cur.esquema;
  if (!ESQUEMAS[esquema].llevaZona) zona_id = null;
  else if (zona_id === undefined) zona_id = cur.zona_id;
  let zonaNombre = null, min = 0;
  if (zona_id) {
    const { rows: [z] } = await q(`SELECT nombre, paqueteo_minimo FROM liq_zonas WHERE id=$1`, [zona_id]);
    if (!z) throw Object.assign(new Error('Zona no encontrada'), { status: 400, expose: true });
    zonaNombre = z.nombre; min = z.paqueteo_minimo;
  }
  let motivo = null;
  if (Number.isInteger(minimo) && minimo >= 0 && ESQUEMAS[esquema].llevaZona && minimo !== min) {
    if (!minimo_motivo || !String(minimo_motivo).trim()) throw Object.assign(new Error('Escribe el motivo del mínimo especial'), { status: 400, expose: true });
    min = minimo; motivo = String(minimo_motivo).trim().slice(0, 200);
  }
  const otros = Number.isInteger(otros_pagos) && otros_pagos >= 0 ? otros_pagos : cur.otros_pagos;
  if (otros && !(otros_motivo || cur.otros_motivo)) throw Object.assign(new Error('Escribe el motivo del pago adicional'), { status: 400, expose: true });
  await q(`UPDATE liquidaciones SET esquema=$2, zona_id=$3, zona_nombre=$4, paqueteo_minimo=$5, minimo_motivo=$6, otros_pagos=$7, otros_motivo=$8, updated_at=now() WHERE id=$1`,
    [id, esquema, zona_id, zonaNombre, min, motivo, otros, otros ? String(otros_motivo || cur.otros_motivo).slice(0, 200) : null]);
  const l = await recalcular(id, { conAlertas: cur.estado !== 'EN_DILIGENCIAMIENTO' });
  // "No laboró" sin datos: se aprueba sola en ceros
  if (l.esquema === 'NO_LABORO' && !tieneDatos(l)) return aprobar(id, userId);
  return l;
}

const clampInt = (v, max = 2e9) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(Math.max(n, 0), max) : 0; };

/** Guarda los números que digita el mensajero (planilla y efectivo) por operador. */
async function guardarLineas(id, lineas) {
  const ops = await operadoresActivos();
  for (const x of Array.isArray(lineas) ? lineas : []) {
    const o = ops.find(op => op.id === Number(x.operador_id));
    if (!o) continue;
    const total = clampInt(x.total, 5000);
    const vals = o.maneja_desglose
      ? [total, clampInt(x.devoluciones, 5000), clampInt(x.dobles, 5000), clampInt(x.dejados, 5000)]
      : [total, 0, 0, 0];
    const din = o.maneja_recaudo ? [clampInt(x.domicilios, 500e6), clampInt(x.cuotas, 500e6)] : [0, 0];
    await q(`
      INSERT INTO liq_lineas (liquidacion_id, operador_id, total_planilla, devoluciones, dobles, dejados_oficina, efectivo_domicilios, efectivo_cuotas)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT (liquidacion_id, operador_id) DO UPDATE SET total_planilla=$3, devoluciones=$4, dobles=$5, dejados_oficina=$6, efectivo_domicilios=$7, efectivo_cuotas=$8`,
      [id, o.id, ...vals, ...din]);
  }
}

/** Transición de estados (R-18). Devuelve la liquidación actualizada. */
const TRANSICIONES = {
  enviar: { de: ['EN_DILIGENCIAMIENTO', 'OBSERVADA'], a: 'ENVIADA' },
  observar: { de: ['ENVIADA'], a: 'OBSERVADA' },
  anular: { de: ['EN_DILIGENCIAMIENTO', 'ENVIADA', 'OBSERVADA', 'APROBADA'], a: 'ANULADA' },
  reabrir: { de: ['APROBADA', 'ANULADA'], a: 'ENVIADA' },
};
async function transicion(id, accion, { userId, nota } = {}) {
  const t = TRANSICIONES[accion];
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [cur] } = await client.query(`SELECT id, estado FROM liquidaciones WHERE id=$1 FOR UPDATE`, [id]);
    if (!cur) throw Object.assign(new Error('Liquidación no encontrada'), { status: 404, expose: true });
    if (!t.de.includes(cur.estado)) throw Object.assign(new Error(`No se puede ${accion} una liquidación en estado ${cur.estado.toLowerCase().replace('_', ' ')}`), { status: 409, expose: true });
    const sets = ['estado=$2', 'updated_at=now()'];
    const params = [id, t.a];
    if (accion === 'enviar') sets.push('enviada_at=now()');
    if (accion === 'reabrir') sets.push('aprobada_at=NULL, aprobada_por=NULL');
    if (nota !== undefined) { params.push(nota); sets.push(`nota=$${params.length}`); }
    await client.query(`UPDATE liquidaciones SET ${sets.join(', ')} WHERE id=$1`, params);
    await client.query('COMMIT');
  } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
  finally { client.release(); }
  return recalcular(id, { conAlertas: accion !== 'anular' });
}

/**
 * Aprobar (liquidador): recalcula con las tarifas de la fecha, exige cero bloqueantes y congela
 * resultado y tarifas (R-17: después de aprobar no se edita).
 */
async function aprobar(id, userId) {
  const l = await recalcular(id, { conAlertas: true });
  if (!l) throw Object.assign(new Error('Liquidación no encontrada'), { status: 404, expose: true });
  if (!['ENVIADA', 'OBSERVADA', 'EN_DILIGENCIAMIENTO'].includes(l.estado))
    throw Object.assign(new Error(`No se puede aprobar: está ${l.estado.toLowerCase().replace('_', ' ')}`), { status: 409, expose: true });
  if (l.bloqueantes.length)
    throw Object.assign(new Error('Tiene problemas sin resolver: ' + l.bloqueantes.map(b => b.mensaje).join(' ')), { status: 409, expose: true });
  const { rowCount } = await q(`UPDATE liquidaciones SET estado='APROBADA', aprobada_at=now(), aprobada_por=$2, updated_at=now() WHERE id=$1 AND estado=$3`, [id, userId, l.estado]);
  if (!rowCount) throw Object.assign(new Error('La liquidación cambió mientras la revisabas. Ábrela de nuevo.'), { status: 409, expose: true });
  l.estado = 'APROBADA';
  return l;
}

/** ¿Tiene algún dato digitado? */
const tieneDatos = l => l.operadores.some(o => o.planilla.total || o.recaudo.domicilios || o.recaudo.cuotas || o.transferencias.length || o.veredas.length);

const txt = (v, max = 200) => (v == null ? null : String(v).trim().slice(0, max) || null);
const bad = msg => Object.assign(new Error(msg), { status: 400, expose: true });

/** Agrega una transferencia (la valida igual para mensajero y liquidador). fotoId ya validada por quien llama. */
async function addTransferencia(id, b, fotoId) {
  const l = await cargar(id);
  const op = l.operadores.find(o => o.id === Number(b.operador_id) && o.maneja_recaudo);
  if (!op) throw bad('Elige el operador de la transferencia');
  const monto = clampInt(b.monto, 100e6);
  if (monto <= 0) throw bad('Escribe el valor de la transferencia');
  if (!CANALES.some(c => c.valor === b.canal)) throw bad('Elige por dónde llegó (Nequi, Bancolombia…)');
  const ref = txt(b.referencia, 60);
  if (!ref) throw bad('Escribe el número de referencia o aprobación');
  if (!fotoId) throw bad('Toma la foto del comprobante');
  const hora = /^([01]\d|2[0-3]):[0-5]\d$/.test(b.hora || '') ? b.hora : T.bogota().hhmm;
  await q(`INSERT INTO liq_transferencias (liquidacion_id, operador_id, monto, canal, referencia, hora, titular, foto_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [id, op.id, monto, b.canal, ref, hora, txt(b.titular, 80), fotoId]);
  return monto;
}

async function addVereda(id, b, fotoId) {
  const l = await cargar(id);
  const op = l.operadores.find(o => o.id === Number(b.operador_id) && o.maneja_veredas);
  if (!op) throw bad('Elige el operador de la vereda');
  const municipio = txt(b.municipio, 80);
  if (!municipio) throw bad('Escribe el municipio o vereda');
  await q(`INSERT INTO liq_veredas (liquidacion_id, operador_id, municipio, direccion, paciente, foto_id) VALUES ($1,$2,$3,$4,$5,$6)`,
    [id, op.id, municipio, txt(b.direccion, 120), txt(b.paciente, 80), fotoId || null]);
}

module.exports = {
  addTransferencia, addVereda,
  CANALES, TARIFA_KEY, TARIFA_TXT, ESQUEMAS, EDITABLE_MENSAJERO,
  tarifasPara, operadoresActivos, zonasPara, cargar, entradaMotor, bloqueantes, alertas, recalcular,
  crear, asignar, guardarLineas, transicion, aprobar, tieneDatos, defaultsPara, clampInt, semaforoDe,
};
