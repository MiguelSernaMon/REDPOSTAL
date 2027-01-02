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

/** Tarifas vigentes en una fecha para una sede (R-15). Cada sede tiene las suyas. */
async function tarifasPara(fecha, sedeId, client = { query: q }) {
  const { rows } = await client.query(`
    SELECT DISTINCT ON (codigo) codigo, valor FROM liq_tarifas WHERE sede_id=$2 AND vigente_desde <= $1 ORDER BY codigo, vigente_desde DESC`, [fecha, sedeId]);
  const t = { extraEstandar: 0, extraPrioritario: 0, vereda: 0, externoRuta: 0, externoPrioritario: 0 };
  for (const r of rows) t[TARIFA_KEY[r.codigo]] = r.valor;
  return t;
}

/** Ajustes que usa la liquidación de una sede: la hora de corte es de la sede. */
async function ajustesSede(sedeId) {
  const settings = await getSettings();
  if (!sedeId) return settings;
  const { rows: [x] } = await q(`SELECT liq_hora_corte FROM sedes WHERE id=$1`, [sedeId]);
  return { ...settings, liq_hora_corte: (x && x.liq_hora_corte) || settings.liq_hora_corte };
}

/** Campos que llena cada sede (configurables). null en la base = todos. */
const CAMPOS_DEF = { operadores: null, devoluciones: true, dobles: true, dejados: true, domicilios: true, cuotas: true, transferencias: true, veredas: true, foto_comprobante: true, zona_mensajero: true };
const CAMPOS_TXT = { total: 'Planilla', devoluciones: 'Devueltos', dobles: 'Dobles', dejados: 'En oficina', domicilios: 'Domicilios', cuotas: 'Cuotas', transferencias: 'Transferencias', veredas: 'Veredas' };
function camposSede(raw) {
  const c = { ...CAMPOS_DEF, ...(raw || {}) };
  if (!Array.isArray(c.operadores)) c.operadores = null;
  return c;
}
/** Campos de la sede, con los ajustes de la zona encima (la zona puede apagar o prender campos y limitar operadores). */
function mezclarZona(base, zonaCampos) {
  if (!zonaCampos) return base;
  const c = { ...base };
  for (const k of Object.keys(CAMPOS_DEF)) if (k !== 'operadores' && typeof zonaCampos[k] === 'boolean') c[k] = zonaCampos[k];
  if (Array.isArray(zonaCampos.operadores)) c.operadores = zonaCampos.operadores;
  return c;
}
async function camposDe(sedeId, zonaId) {
  let c = camposSede(null);
  if (sedeId) { const { rows: [x] } = await q(`SELECT liq_campos FROM sedes WHERE id=$1`, [sedeId]); c = camposSede(x && x.liq_campos); }
  if (zonaId) { const { rows: [z] } = await q(`SELECT campos FROM liq_zonas WHERE id=$1`, [zonaId]); c = mezclarZona(c, z && z.campos); }
  return c;
}

// ---------- Campos personalizados ----------
const TIPOS_EXTRA = ['numero', 'dinero', 'texto', 'sino'];
const EFECTOS = ['informativo', 'suma_pago', 'resta_pago'];
/** Campos personalizados que aplican a una sede y zona. */
async function extrasPara(sedeId, zonaId) {
  const { rows } = await q(`
    SELECT id, nombre, tipo, efecto, obligatorio, ayuda, zonas, sede_id, orden FROM liq_campos_extra
    WHERE active AND (sede_id IS NULL OR sede_id=$1) AND (zonas IS NULL OR $2::int = ANY(zonas))
    ORDER BY orden, id`, [sedeId || 0, zonaId || 0]);
  return rows;
}
const valorNum = v => { const n = parseInt(String(v == null ? '' : v).replace(/\D/g, ''), 10); return Number.isFinite(n) ? n : 0; };
/** Ajuste al pago por campos personalizados de dinero (suman o restan a "le pagamos"). */
const ajusteExtras = l => (l.extras || []).reduce((a, x) => a + (x.tipo === 'dinero' && x.efecto !== 'informativo' ? (x.efecto === 'suma_pago' ? 1 : -1) * valorNum(x.valor) : 0), 0);
function normExtra(c, v) {
  if (v == null || v === '') return null;
  if (c.tipo === 'numero') return String(Math.min(valorNum(v), 100000));
  if (c.tipo === 'dinero') return String(Math.min(valorNum(v), 100000000));
  if (c.tipo === 'sino') return ['SI', 'SÍ', 'TRUE', '1'].includes(String(v).toUpperCase()) ? 'SI' : String(v).toUpperCase() === 'NO' || v === false || v === '0' ? 'NO' : null;
  return String(v).trim().slice(0, 200) || null;
}
/** Guarda valores de campos personalizados ({campo_id: valor}); solo los que aplican a esa liquidación. */
async function guardarExtras(id, valores, quien = {}) {
  if (!valores || typeof valores !== 'object') return;
  const { rows: [l] } = await q(`SELECT sede_id, zona_id FROM liquidaciones WHERE id=$1`, [id]);
  const campos = await extrasPara(l.sede_id, l.zona_id);
  const { rows: act } = await q(`SELECT campo_id, valor FROM liq_valores_extra WHERE liquidacion_id=$1`, [id]);
  for (const [k, v] of Object.entries(valores)) {
    const c = campos.find(x => x.id === Number(k)); if (!c) continue;
    const nuevo = normExtra(c, v), antes = (act.find(a => a.campo_id === c.id) || {}).valor ?? null;
    if (nuevo === antes) continue;
    if (nuevo == null) await q(`DELETE FROM liq_valores_extra WHERE liquidacion_id=$1 AND campo_id=$2`, [id, c.id]);
    else await q(`INSERT INTO liq_valores_extra (liquidacion_id, campo_id, valor) VALUES ($1,$2,$3) ON CONFLICT (liquidacion_id, campo_id) DO UPDATE SET valor=$3`, [id, c.id, nuevo]);
    await logCambio(id, { campo: c.nombre, antes, despues: nuevo, ...quien });
  }
}
/** Qué campos aplica a un operador en una sede: lo que el operador maneja y la sede pide. */
function opCampos(o, c) {
  return {
    total: true,
    devoluciones: o.maneja_desglose && c.devoluciones, dobles: o.maneja_desglose && c.dobles, dejados: o.maneja_desglose && c.dejados,
    domicilios: o.maneja_recaudo && c.domicilios, cuotas: o.maneja_recaudo && c.cuotas, transferencias: o.maneja_recaudo && c.transferencias,
    veredas: o.maneja_veredas && c.veredas,
  };
}
/** Operadores que usa una sede, con lo que maneja en ESA sede (cobra, desglose, veredas). */
async function operadoresSede(sedeId, campos) {
  const { rows } = await q(`SELECT o.id, o.codigo, o.nombre, o.orden, so.maneja_recaudo, so.maneja_desglose, so.maneja_veredas
    FROM liq_sede_operadores so JOIN liq_operadores o ON o.id=so.operador_id
    WHERE so.sede_id=$1 AND so.activo AND o.active ORDER BY o.orden, o.id`, [sedeId]);
  return campos && Array.isArray(campos.operadores) ? rows.filter(o => campos.operadores.includes(o.id)) : rows;
}
/** Operadores con su configuración en una sede (también los que no usa, para mostrarlos). */
async function opsDeSede(sedeId, ids = null) {
  const { rows } = await q(`SELECT o.id, o.codigo, o.nombre, o.orden, o.active, COALESCE(so.activo, FALSE) AS activo,
      COALESCE(so.maneja_recaudo, TRUE) AS maneja_recaudo, COALESCE(so.maneja_desglose, TRUE) AS maneja_desglose, COALESCE(so.maneja_veredas, TRUE) AS maneja_veredas
    FROM liq_operadores o LEFT JOIN liq_sede_operadores so ON so.operador_id=o.id AND so.sede_id=$1
    WHERE ($2::int[] IS NULL OR o.id = ANY($2::int[])) ORDER BY o.orden, o.id`, [sedeId, ids]);
  return rows;
}
async function operadoresActivos(sedeId) {
  return operadoresSede(sedeId, null);
}

/** Zonas activas de una sede con el tope y las tarifas que rigen en una fecha (por defecto hoy).
 *  La fuente es liq_zona_vigencias: nunca una copia en liq_zonas. */
async function zonasPara(sedeId, fecha = T.today(), client = { query: q }) {
  const { rows } = await client.query(`
    SELECT z.id, z.nombre, z.sede_id, v.paqueteo_minimo, v.tarifa_estandar, v.tarifa_prioritario
    FROM liq_zonas z
    LEFT JOIN LATERAL (SELECT paqueteo_minimo, tarifa_estandar, tarifa_prioritario FROM liq_zona_vigencias w
      WHERE w.zona_id=z.id AND w.vigente_desde <= $2 AND (w.hasta IS NULL OR w.hasta >= $2)
      ORDER BY w.vigente_desde DESC, w.id DESC LIMIT 1) v ON TRUE
    WHERE z.active AND z.sede_id=$1 ORDER BY z.nombre`, [sedeId, fecha]);
  return rows;
}

/** Lo que falta para que una sede pueda activar la liquidación. Vacío = lista. */
async function faltantesLiq(sedeId) {
  const faltan = [];
  const { rows: [z] } = await q(`SELECT count(*)::int AS n FROM liq_zonas WHERE active AND sede_id=$1`, [sedeId]);
  if (!z.n) faltan.push('Al menos una zona');
  const { rows: tar } = await q(`SELECT DISTINCT codigo FROM liq_tarifas WHERE sede_id=$1`, [sedeId]);
  for (const c of Object.keys(TARIFA_KEY)) if (!tar.some(t => t.codigo === c)) faltan.push(`Tarifa: ${TARIFA_TXT[c]}`);
  const { rows: [o] } = await q(`SELECT count(*)::int AS n FROM liq_sede_operadores so JOIN liq_operadores op ON op.id=so.operador_id WHERE so.sede_id=$1 AND so.activo AND op.active`, [sedeId]);
  if (!o.n) faltan.push('Al menos un operador');
  return faltan;
}

/** Vista previa de copiar la configuración de una sede a otra: qué se crea, qué se reemplaza. */
async function previewCopia(origen, destino) {
  const zo = await zonasPara(origen);
  const { rows: zd } = await q(`SELECT nombre FROM liq_zonas WHERE sede_id=$1 AND active`, [destino]);
  const { rows: [t] } = await q(`SELECT count(*)::int AS n FROM liq_tarifas WHERE sede_id=$1`, [origen]);
  const { rows: [xo] } = await q(`SELECT count(*)::int AS n FROM liq_campos_extra WHERE sede_id=$1 AND active`, [origen]);
  const { rows: [so] } = await q(`SELECT hora_corte AS h FROM (SELECT liq_hora_corte AS hora_corte FROM sedes WHERE id=$1) x`, [origen]);
  const { rows: [sd] } = await q(`SELECT liq_hora_corte AS h FROM sedes WHERE id=$1`, [destino]);
  const { rows: [op] } = await q(`SELECT count(*)::int AS n FROM liq_sede_operadores WHERE sede_id=$1 AND activo`, [origen]);
  const nombres = new Set(zd.map(z => z.nombre.toUpperCase()));
  return {
    zonas_nuevas: zo.filter(z => !nombres.has(z.nombre.toUpperCase())).map(z => z.nombre),
    zonas_existentes: zo.filter(z => nombres.has(z.nombre.toUpperCase())).map(z => z.nombre),
    tarifas: t.n, operadores: op.n, campos_extra: xo.n,
    hora_corte: { antes: sd && sd.h, despues: so && so.h },
  };
}

/** Copia la configuración de una sede a otra. No copia mensajeros ni liquidaciones. */
async function copiarConfig(origen, destino, quien = {}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`UPDATE sedes SET liq_hora_corte=(SELECT liq_hora_corte FROM sedes WHERE id=$1) WHERE id=$2`, [origen, destino]);
    await client.query(`UPDATE sedes SET liq_campos=(SELECT liq_campos FROM sedes WHERE id=$1) WHERE id=$2`, [origen, destino]);
    // Zonas: si existe la misma (por nombre) se actualiza; si no, se crea
    await client.query(`
      INSERT INTO liq_zonas (nombre, sede_id, active, campos, updated_at)
      SELECT z.nombre, $2, z.active, z.campos, now() FROM liq_zonas z
      WHERE z.sede_id=$1 AND z.active AND NOT EXISTS (SELECT 1 FROM liq_zonas d WHERE d.sede_id=$2 AND upper(d.nombre)=upper(z.nombre))`, [origen, destino]);
    await client.query(`
      UPDATE liq_zonas d SET campos=z.campos, active=TRUE, updated_at=now()
      FROM liq_zonas z WHERE z.sede_id=$1 AND z.active AND d.sede_id=$2 AND upper(d.nombre)=upper(z.nombre)`, [origen, destino]);
    // Vigencia de hoy de cada zona copiada (las zonas nuevas empiezan con ese valor)
    await client.query(`
      INSERT INTO liq_zona_vigencias (zona_id, vigente_desde, paqueteo_minimo, tarifa_estandar, tarifa_prioritario, motivo)
      SELECT d.id, $3::date, ov.paqueteo_minimo, ov.tarifa_estandar, ov.tarifa_prioritario, 'Copiado de otra sede'
      FROM liq_zonas d JOIN liq_zonas o ON upper(o.nombre)=upper(d.nombre) AND o.sede_id=$1 AND o.active
      CROSS JOIN LATERAL (SELECT paqueteo_minimo, tarifa_estandar, tarifa_prioritario FROM liq_zona_vigencias v
        WHERE v.zona_id=o.id AND v.vigente_desde <= $3::date AND (v.hasta IS NULL OR v.hasta >= $3::date)
        ORDER BY v.vigente_desde DESC, v.id DESC LIMIT 1) ov
      WHERE d.sede_id=$2 AND d.active
        AND NOT EXISTS (SELECT 1 FROM liq_zona_vigencias x WHERE x.zona_id=d.id AND x.vigente_desde=$3::date AND x.motivo='Copiado de otra sede')`,
      [origen, destino, T.today()]);
    // Tarifas: todo el historial de la sede origen
    await client.query(`
      INSERT INTO liq_tarifas (sede_id, codigo, valor, vigente_desde, created_by) SELECT $2, codigo, valor, vigente_desde, $3 FROM liq_tarifas WHERE sede_id=$1
      ON CONFLICT (sede_id, codigo, vigente_desde) DO UPDATE SET valor=EXCLUDED.valor, created_by=EXCLUDED.created_by, created_at=now()`, [origen, destino, quien.userId || null]);
    // Operadores de la sede: mismos que usa el origen
    await client.query(`
      INSERT INTO liq_sede_operadores (sede_id, operador_id, activo, maneja_recaudo, maneja_desglose, maneja_veredas)
      SELECT $2, operador_id, activo, maneja_recaudo, maneja_desglose, maneja_veredas FROM liq_sede_operadores WHERE sede_id=$1
      ON CONFLICT (sede_id, operador_id) DO UPDATE SET activo=EXCLUDED.activo, maneja_recaudo=EXCLUDED.maneja_recaudo, maneja_desglose=EXCLUDED.maneja_desglose, maneja_veredas=EXCLUDED.maneja_veredas`, [origen, destino]);
    // Campos propios: los que no existan en el destino por nombre
    await client.query(`
      INSERT INTO liq_campos_extra (sede_id, nombre, tipo, efecto, obligatorio, ayuda, zonas, orden, active)
      SELECT $2, e.nombre, e.tipo, e.efecto, e.obligatorio, e.ayuda,
        CASE WHEN e.zonas IS NULL THEN NULL ELSE (SELECT COALESCE(array_agg(d.id), '{}') FROM liq_zonas o JOIN liq_zonas d ON upper(d.nombre)=upper(o.nombre) AND d.sede_id=$2 WHERE o.id = ANY(e.zonas)) END,
        e.orden, TRUE FROM liq_campos_extra e
      WHERE e.sede_id=$1 AND e.active AND NOT EXISTS (SELECT 1 FROM liq_campos_extra d WHERE d.sede_id=$2 AND d.active AND upper(d.nombre)=upper(e.nombre))`, [origen, destino]);
    await client.query('COMMIT');
  } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
}

/** Carga una liquidación completa: cabecera, mensajero, operadores con planilla, transferencias y veredas. */
async function cargar(id) {
  const { rows: [l] } = await q(`
    SELECT l.*, u.full_name, u.username, u.foto_id AS user_foto, s.nombre AS sede, ap.full_name AS aprobada_por_nombre
    FROM liquidaciones l JOIN users u ON u.id=l.user_id LEFT JOIN sedes s ON s.id=l.sede_id LEFT JOIN users ap ON ap.id=l.aprobada_por
    WHERE l.id=$1`, [id]);
  if (!l) return null;
  l.campos = await camposDe(l.sede_id, l.zona_id);
  l.conceptos = (await q(`SELECT lc.concepto_id, lc.cantidad, lc.precio, lc.origen, lc.motivo, c.nombre, c.forma
    FROM liq_liquidacion_conceptos lc JOIN liq_conceptos c ON c.id=lc.concepto_id WHERE lc.liquidacion_id=$1 ORDER BY c.nombre`, [id])).rows;
  const [extras, { rows: vals }] = await Promise.all([extrasPara(l.sede_id, l.zona_id), q(`SELECT campo_id, valor FROM liq_valores_extra WHERE liquidacion_id=$1`, [id])]);
  l.extras = extras.map(c => ({ ...c, valor: (vals.find(v => v.campo_id === c.id) || {}).valor ?? null }));
  const [ops, { rows: lineas }, { rows: trans }, { rows: ver }] = await Promise.all([
    operadoresSede(l.sede_id, l.campos),
    q(`SELECT * FROM liq_lineas WHERE liquidacion_id=$1`, [id]),
    q(`SELECT t.*, f.sha256 FROM liq_transferencias t LEFT JOIN fotos f ON f.id=t.foto_id WHERE t.liquidacion_id=$1 ORDER BY t.id`, [id]),
    q(`SELECT * FROM liq_veredas WHERE liquidacion_id=$1 ORDER BY id`, [id]),
  ]);
  // Operadores: los activos más cualquiera que ya tenga datos en esta liquidación
  const usados = new Set([...lineas.map(x => x.operador_id), ...trans.map(x => x.operador_id), ...ver.map(x => x.operador_id)]);
  let lista = ops;
  const conDatos = [...usados].filter(oid => {
    const ln = lineas.find(x => x.operador_id === oid);
    return (ln && (ln.total_planilla || ln.efectivo_domicilios || ln.efectivo_cuotas)) || trans.some(t => t.operador_id === oid) || ver.some(v => v.operador_id === oid);
  });
  if (conDatos.some(oid => !ops.some(o => o.id === oid))) {
    lista = await opsDeSede(l.sede_id, [...new Set([...ops.map(o => o.id), ...conDatos])]);
  }
  l.operadores = lista.map(o => {
    const ln = lineas.find(x => x.operador_id === o.id) || {};
    const c = opCampos(o, l.campos);
    return {
      id: o.id, codigo: o.codigo, nombre: o.nombre, campos: c,
      maneja_recaudo: c.domicilios || c.cuotas || c.transferencias, maneja_desglose: c.devoluciones || c.dobles || c.dejados, maneja_veredas: c.veredas,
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
    otrosPagos: (l.otros_pagos || 0) + ajusteExtras(l),
    conceptos: (l.conceptos || []).map(c => ({ forma: c.forma, cantidad: c.cantidad, precio: c.precio })),
    lineas: l.operadores.map(o => {
      const c = o.campos;
      return {
        operadorId: o.codigo,
        totalPlanilla: o.planilla.total, devoluciones: c.devoluciones ? o.planilla.devoluciones : 0,
        dobles: c.dobles ? o.planilla.dobles : 0, dejadosOficina: c.dejados ? o.planilla.dejados : 0,
        efectivoDomicilios: c.domicilios ? o.recaudo.domicilios : 0,
        efectivoCuotasModeradoras: c.cuotas ? o.recaudo.cuotas : 0,
        transferencias: c.transferencias ? o.transferencias.reduce((a, t) => a + t.monto, 0) : 0,
        cantidadTransferencias: c.transferencias ? o.transferencias.length : 0,
        veredas: c.veredas ? o.veredas.length : 0,
      };
    }),
  };
}

/** Bloqueantes (B-01 … B-08): impiden enviar. Función pura. */
function bloqueantes(l) {
  const out = [];
  const add = (codigo, mensaje) => { if (!out.some(p => p.codigo === codigo)) out.push({ codigo, mensaje }); };
  const nums = o => [o.planilla.total, o.planilla.devoluciones, o.planilla.dobles, o.planilla.dejados, o.recaudo.domicilios, o.recaudo.cuotas,
    ...o.transferencias.map(t => t.monto), o.veredas.length];
  if (l.operadores.some(o => nums(o).some(n => n < 0))) add('B-07', 'Ningún valor puede ser negativo.');
  if (ESQUEMAS[l.esquema] && ESQUEMAS[l.esquema].llevaZona && !l.zona_id) add('B-09', 'Falta la zona del día. Si no la puedes elegir, avísale al liquidador.');
  if (l.esquema === 'NO_LABORO' && l.operadores.some(o => nums(o).some(n => n !== 0)))
    add('B-05', "Hoy estás marcado como 'no laboró': no puedes registrar paquetes ni dinero.");
  for (const o of l.operadores) {
    if (o.planilla.dobles + o.planilla.dejados > o.planilla.total) add('B-02', `En ${o.nombre}: los dobles y los dejados en oficina suman más que el total de la planilla.`);
    if (o.planilla.devoluciones > o.planilla.total) add('B-02', `En ${o.nombre}: las devoluciones superan el total de la planilla.`);
    const gest = o.planilla.total - o.planilla.dobles - o.planilla.dejados;
    if (o.veredas.length > gest) add('B-06', `En ${o.nombre}: registraste más veredas que paquetes gestionados.`);
    if (o.transferencias.some(t => t.monto <= 0 || !String(t.referencia || '').trim())) add('B-03', 'Hay una transferencia sin monto o sin número de referencia.');
    const sinFoto = o.transferencias.find(t => !t.foto_id);
    if (sinFoto && l.campos.foto_comprobante) add('B-01', `La transferencia de ${pesos(sinFoto.monto)} no tiene foto del comprobante.`);
    const rech = o.transferencias.find(t => t.verificacion === 'RECHAZADA');
    if (rech) add('B-08', `El liquidador rechazó la transferencia de ${pesos(rech.monto)}${rech.nota ? ': ' + rech.nota : ''}. Bórrala y regístrala bien.`);
  }
  for (const x of l.extras || []) if (x.obligatorio && (x.valor == null || x.valor === '')) add('B-10:' + x.id, `Falta llenar “${x.nombre}”.`);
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
  const settings = await ajustesSede(l.sede_id);
  const sedeT = await tarifasPara(l.fecha, l.sede_id);
  const v = await valoresLiq(l, sedeT);
  l.paqueteo_minimo = v.minimo;
  const tarifas = v.tarifas;
  const r = calcular(entradaMotor(l, tarifas));
  const bloq = bloqueantes(l);
  const enviada = l.estado !== 'EN_DILIGENCIAMIENTO';
  const al = (conAlertas || enviada) ? await alertas(l, r, settings) : l.alertas;
  await q(`UPDATE liquidaciones SET resultado=$2, engine_version=$3, bloqueantes=$4, alertas=$5, semaforo=$6, tarifas=$7, paqueteo_minimo=$8, valores_origen=$9, updated_at=now() WHERE id=$1`,
    [id, JSON.stringify(r), ENGINE_VERSION, JSON.stringify(bloq), JSON.stringify(al), semaforoDe(bloq, al), JSON.stringify(tarifas), v.minimo, JSON.stringify(v.origen)]);
  Object.assign(l, { resultado: r, engine_version: ENGINE_VERSION, bloqueantes: bloq, alertas: al, semaforo: semaforoDe(bloq, al), tarifas, valores_origen: v.origen });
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
    const { rows: [z] } = await q(`SELECT nombre FROM liq_zonas WHERE id=$1 AND sede_id=$2`, [zona_id, u.sede_id]);
    if (z) { zonaNombre = z.nombre; const zv = await zonaVigente(zona_id, fecha); if (!zv) throw bad('La zona no tiene tope para esa fecha'); minimo = zv.paqueteo_minimo; } else zona_id = null;
  }
  const { rows: [l] } = await q(`
    INSERT INTO liquidaciones (user_id, sede_id, fecha, linea, esquema, zona_id, zona_nombre, paqueteo_minimo, created_by, estado)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, $10)
    ON CONFLICT (user_id, fecha, linea) DO NOTHING RETURNING id`,
    [userId, u.sede_id, fecha, linea, esquema, zona_id, zonaNombre, minimo, createdBy || userId, 'EN_DILIGENCIAMIENTO']);
  if (!l) { const { rows: [ex] } = await q(`SELECT id FROM liquidaciones WHERE user_id=$1 AND fecha=$2 AND linea=$3`, [userId, fecha, linea]); return ex.id; }
  await logCambio(l.id, { campo: 'estado', antes: null, despues: 'Creada', userId: createdBy || userId, origen: createdBy && createdBy !== userId ? 'admin' : 'mensajero' });
  await recalcular(l.id);
  return l.id;
}

/** Cambia zona/esquema/mínimo especial/otros pagos (liquidador). Recalcula. */
async function asignar(id, { esquema, zona_id, minimo, minimo_motivo, otros_pagos, otros_motivo, tarifa_manual, tarifa_motivo }, userId, origen) {
  const cur = await cargar(id);
  if (!cur) throw Object.assign(new Error('Liquidación no encontrada'), { status: 404 });
  if (cur.estado === 'APROBADA' || cur.estado === 'ANULADA') throw Object.assign(new Error('Ya está aprobada o anulada: no se puede cambiar'), { status: 409, expose: true });
  esquema = ESQUEMAS[esquema] ? esquema : cur.esquema;
  if (!ESQUEMAS[esquema].llevaZona) zona_id = null;
  else if (zona_id === undefined) zona_id = cur.zona_id;
  let zonaNombre = null, min = 0;
  if (zona_id) {
    const { rows: [z] } = await q(`SELECT nombre FROM liq_zonas WHERE id=$1 AND sede_id=$2`, [zona_id, cur.sede_id]);
    if (!z) throw Object.assign(new Error('Esa zona no es de esta sede'), { status: 400, expose: true });
    zonaNombre = z.nombre; const zv = await zonaVigente(zona_id, cur.fecha); if (!zv) throw bad('La zona no tiene tope para esa fecha'); min = zv.paqueteo_minimo;
  }
  let motivo = null;
  if (Number.isInteger(minimo) && minimo >= 0 && ESQUEMAS[esquema].llevaZona && minimo !== min) {
    if (!minimo_motivo || !String(minimo_motivo).trim()) throw Object.assign(new Error('Escribe el motivo del mínimo especial'), { status: 400, expose: true });
    min = minimo; motivo = String(minimo_motivo).trim().slice(0, 200);
  } else if (minimo === undefined && cur.minimo_motivo && zona_id === cur.zona_id) {
    // Cambiar otra cosa no borra un mínimo especial que ya estaba
    min = cur.paqueteo_minimo; motivo = cur.minimo_motivo;
  }
  // Tarifa escrita a mano en esta liquidación (solo para la jornada que usa tarifa de paquete extra)
  let tman = cur.tarifa_manual, tmot = cur.tarifa_motivo;
  if (tarifa_manual === null) { tman = null; tmot = null; }
  else if (Number.isInteger(tarifa_manual)) {
    if (tarifa_manual < 0 || tarifa_manual > 10e6) throw bad('La tarifa debe ser un valor entero en pesos');
    if (!tarifa_motivo || !String(tarifa_motivo).trim()) throw bad('Escribe el motivo de la tarifa');
    tman = tarifa_manual; tmot = String(tarifa_motivo).trim().slice(0, 200);
  }
  const otros = Number.isInteger(otros_pagos) && otros_pagos >= 0 ? otros_pagos : cur.otros_pagos;
  if (otros && !(otros_motivo || cur.otros_motivo)) throw Object.assign(new Error('Escribe el motivo del pago adicional'), { status: 400, expose: true });
  await q(`UPDATE liquidaciones SET esquema=$2, zona_id=$3, zona_nombre=$4, paqueteo_minimo=$5, minimo_motivo=$6, otros_pagos=$7, otros_motivo=$8, tarifa_manual=$9, tarifa_motivo=$10, updated_at=now() WHERE id=$1`,
    [id, esquema, zona_id, zonaNombre, min, motivo, otros, otros ? String(otros_motivo || cur.otros_motivo).slice(0, 200) : null, tman, tmot]);
  if (cur.tarifa_manual !== tman) await logCambio(id, { campo: 'tarifa de paquete extra', antes: cur.tarifa_manual, despues: tman, ...{ userId, origen: origen || 'admin' } });
  const quien = { userId, origen: origen || 'admin' };
  if (cur.esquema !== esquema) await logCambio(id, { campo: 'jornada', antes: ESQUEMAS[cur.esquema].etiqueta, despues: ESQUEMAS[esquema].etiqueta, ...quien });
  if ((cur.zona_nombre || '') !== (zonaNombre || '')) await logCambio(id, { campo: 'zona', antes: cur.zona_nombre, despues: zonaNombre, ...quien });
  if (cur.paqueteo_minimo !== min) await logCambio(id, { campo: 'mínimo', antes: cur.paqueteo_minimo, despues: min, ...quien });
  if ((cur.otros_pagos || 0) !== otros) await logCambio(id, { campo: 'otros pagos', antes: cur.otros_pagos, despues: otros, ...quien });
  const l = await recalcular(id, { conAlertas: cur.estado !== 'EN_DILIGENCIAMIENTO' });
  // "No laboró" sin datos: se aprueba sola en ceros
  if (l.esquema === 'NO_LABORO' && !tieneDatos(l)) return aprobar(id, userId);
  return l;
}

const clampInt = (v, max = 2e9) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(Math.max(n, 0), max) : 0; };

const COL = { total: 'total_planilla', devoluciones: 'devoluciones', dobles: 'dobles', dejados: 'dejados_oficina', domicilios: 'efectivo_domicilios', cuotas: 'efectivo_cuotas' };
const MAXV = { total: 5000, devoluciones: 5000, dobles: 5000, dejados: 5000, domicilios: 500e6, cuotas: 500e6 };

/**
 * Registra un cambio en el historial campo por campo. Si la misma persona cambia el mismo campo
 * varias veces en menos de 3 minutos (autoguardado mientras escribe), se actualiza el último registro.
 */
async function logCambio(liqId, { operadorId = null, campo, antes, despues, userId, origen }) {
  if (String(antes ?? '') === String(despues ?? '')) return;
  const { rowCount } = await q(`
    UPDATE liq_cambios SET despues=$5, updated_at=now() WHERE id = (
      SELECT id FROM liq_cambios WHERE liquidacion_id=$1 AND operador_id IS NOT DISTINCT FROM $2 AND campo=$3 AND user_id IS NOT DISTINCT FROM $4
        AND updated_at > now() - interval '3 minutes' ORDER BY id DESC LIMIT 1)`,
    [liqId, operadorId, campo, userId || null, despues == null ? null : String(despues)]);
  if (!rowCount) {
    await q(`INSERT INTO liq_cambios (liquidacion_id, operador_id, campo, antes, despues, user_id, origen) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [liqId, operadorId, campo, antes == null ? null : String(antes), despues == null ? null : String(despues), userId || null, origen || 'sistema']);
  }
}

/**
 * Guarda planilla y efectivo por operador. Acepta filas parciales (solo los campos enviados cambian),
 * respeta los campos de la sede y deja cada cambio en el historial.
 */
async function guardarLineas(id, lineas, { userId, origen } = {}) {
  const { rows: [l] } = await q(`SELECT sede_id, zona_id FROM liquidaciones WHERE id=$1`, [id]);
  const campos = await camposDe(l && l.sede_id, l && l.zona_id);
  const ops = await opsDeSede(l && l.sede_id);
  const { rows: actuales } = await q(`SELECT * FROM liq_lineas WHERE liquidacion_id=$1`, [id]);
  for (const x of Array.isArray(lineas) ? lineas : []) {
    const o = ops.find(op => op.id === Number(x.operador_id));
    if (!o) continue;
    const c = opCampos(o, campos);
    const cur = actuales.find(a => a.operador_id === o.id) || {};
    const nuevo = {};
    for (const k of Object.keys(COL)) {
      const antes = cur[COL[k]] || 0;
      nuevo[k] = x[k] === undefined || !c[k] ? antes : clampInt(x[k], MAXV[k]);
      if (!c[k] && x[k] !== undefined) nuevo[k] = antes; // campo apagado en la sede: no se toca
    }
    await q(`
      INSERT INTO liq_lineas (liquidacion_id, operador_id, total_planilla, devoluciones, dobles, dejados_oficina, efectivo_domicilios, efectivo_cuotas)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT (liquidacion_id, operador_id) DO UPDATE SET total_planilla=$3, devoluciones=$4, dobles=$5, dejados_oficina=$6, efectivo_domicilios=$7, efectivo_cuotas=$8`,
      [id, o.id, nuevo.total, nuevo.devoluciones, nuevo.dobles, nuevo.dejados, nuevo.domicilios, nuevo.cuotas]);
    for (const k of Object.keys(COL)) {
      const antes = cur[COL[k]] || 0;
      if (antes !== nuevo[k]) await logCambio(id, { operadorId: o.id, campo: k, antes, despues: nuevo[k], userId, origen });
    }
  }
}

/** Historial de cambios de una liquidación (más reciente primero). */
async function cambios(id) {
  const { rows } = await q(`
    SELECT c.*, u.full_name, o.nombre AS operador FROM liq_cambios c LEFT JOIN users u ON u.id=c.user_id LEFT JOIN liq_operadores o ON o.id=c.operador_id
    WHERE c.liquidacion_id=$1 ORDER BY c.updated_at DESC, c.id DESC LIMIT 300`, [id]);
  return rows.map(r => ({ ...r, campo_txt: CAMPOS_TXT[r.campo] || r.campo }));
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
  const EST = { ENVIADA: accion === 'reabrir' ? 'Reabierta' : 'Enviada', OBSERVADA: 'Devuelta al mensajero', ANULADA: 'Anulada' };
  await logCambio(id, { campo: 'estado', antes: null, despues: EST[t.a] + (nota ? ': ' + nota : ''), userId, origen: accion === 'enviar' ? 'mensajero' : 'admin' });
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
  const fijos = { minimo: l.paqueteo_minimo, tarifa_estandar: l.tarifas.extraEstandar, tarifa_prioritario: l.tarifas.extraPrioritario };
  const { rowCount } = await q(`UPDATE liquidaciones SET estado='APROBADA', aprobada_at=now(), aprobada_por=$2, valores_fijos=$4, updated_at=now() WHERE id=$1 AND estado=$3`, [id, userId, l.estado, JSON.stringify(fijos)]);
  if (!rowCount) throw Object.assign(new Error('La liquidación cambió mientras la revisabas. Ábrela de nuevo.'), { status: 409, expose: true });
  l.estado = 'APROBADA';
  await logCambio(id, { campo: 'estado', antes: null, despues: 'Aprobada', userId, origen: 'admin' });
  return l;
}

/** ¿Tiene algún dato digitado? */
const tieneDatos = l => l.operadores.some(o => o.planilla.total || o.recaudo.domicilios || o.recaudo.cuotas || o.transferencias.length || o.veredas.length);

const txt = (v, max = 200) => (v == null ? null : String(v).trim().slice(0, max) || null);
const bad = msg => Object.assign(new Error(msg), { status: 400, expose: true });

/** Agrega una transferencia (la valida igual para mensajero y liquidador). fotoId ya validada por quien llama. */
async function addTransferencia(id, b, fotoId, quien = {}) {
  const l = await cargar(id);
  const op = l.operadores.find(o => o.id === Number(b.operador_id) && o.maneja_recaudo);
  if (!op) throw bad('Elige el operador de la transferencia');
  const monto = clampInt(b.monto, 100e6);
  if (monto <= 0) throw bad('Escribe el valor de la transferencia');
  if (!CANALES.some(c => c.valor === b.canal)) throw bad('Elige por dónde llegó (Nequi, Bancolombia…)');
  const ref = txt(b.referencia, 60);
  if (!ref) throw bad('Escribe el número de referencia o aprobación');
  if (!fotoId && l.campos.foto_comprobante) throw bad('Toma la foto del comprobante');
  const hora = /^([01]\d|2[0-3]):[0-5]\d$/.test(b.hora || '') ? b.hora : T.bogota().hhmm;
  await q(`INSERT INTO liq_transferencias (liquidacion_id, operador_id, monto, canal, referencia, hora, titular, foto_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [id, op.id, monto, b.canal, ref, hora, txt(b.titular, 80), fotoId || null]);
  await logCambio(id, { operadorId: op.id, campo: 'transferencia', antes: null, despues: `+ ${pesos(monto)} ${b.canal} ref. ${ref}`, ...quien });
  return monto;
}

async function addVereda(id, b, fotoId, quien = {}) {
  const l = await cargar(id);
  const op = l.operadores.find(o => o.id === Number(b.operador_id) && o.maneja_veredas);
  if (!op) throw bad('Elige el operador de la vereda');
  const municipio = txt(b.municipio, 80);
  if (!municipio) throw bad('Escribe el municipio o vereda');
  await q(`INSERT INTO liq_veredas (liquidacion_id, operador_id, municipio, direccion, paciente, foto_id) VALUES ($1,$2,$3,$4,$5,$6)`,
    [id, op.id, municipio, txt(b.direccion, 120), txt(b.paciente, 80), fotoId || null]);
  await logCambio(id, { operadorId: op.id, campo: 'vereda', antes: null, despues: `+ ${municipio}`, ...quien });
}

/** Borra una transferencia o vereda dejando constancia. */
async function borrarItem(id, tipo, itemId, quien = {}) {
  const tabla = tipo === 'transferencias' ? 'liq_transferencias' : 'liq_veredas';
  const { rows: [x] } = await q(`DELETE FROM ${tabla} WHERE id=$1 AND liquidacion_id=$2 RETURNING *`, [itemId, id]);
  if (!x) return false;
  await logCambio(id, { operadorId: x.operador_id, campo: tipo === 'transferencias' ? 'transferencia' : 'vereda',
    antes: tipo === 'transferencias' ? `${pesos(x.monto)} ${x.canal} ref. ${x.referencia}` : x.municipio, despues: 'borrada', ...quien });
  return true;
}

/* ---------- Topes y tarifas por zona, con vigencia ---------- */
const FIN = '9999-12-31';

/** Valor de la zona que rige en una fecha: la última vigencia que cubre ese día. */
async function zonaVigente(zonaId, fecha, client = { query: q }) {
  const { rows: [v] } = await client.query(`
    SELECT paqueteo_minimo, tarifa_estandar, tarifa_prioritario FROM liq_zona_vigencias
    WHERE zona_id=$1 AND vigente_desde <= $2 AND (hasta IS NULL OR hasta >= $2)
    ORDER BY vigente_desde DESC, id DESC LIMIT 1`, [zonaId, fecha]);
  return v || null;
}

/**
 * Valores que rigen en una liquidación. Orden: escrito a mano en la liquidación (con motivo)
 * > valor congelado al aprobar > valor de la zona en su fecha > general de la sede en su fecha.
 */
async function valoresLiq(l, sedeTarifas) {
  const fijos = l.valores_fijos || null;
  const zv = l.zona_id ? await zonaVigente(l.zona_id, l.fecha) : null;
  const origen = {};
  let minimo;
  if (l.minimo_motivo) { minimo = l.paqueteo_minimo; origen.minimo = 'manual'; }
  else if (fijos && fijos.minimo != null) { minimo = fijos.minimo; origen.minimo = 'aprobado'; }
  else if (zv) { minimo = zv.paqueteo_minimo; origen.minimo = 'zona'; }
  else { minimo = l.paqueteo_minimo; origen.minimo = 'sin zona'; }
  const tarifas = { ...sedeTarifas };
  for (const [codigo, campo, esq] of [['extraEstandar', 'tarifa_estandar', 'RUTA_ESTANDAR'], ['extraPrioritario', 'tarifa_prioritario', 'PRIORITARIO']]) {
    if (l.tarifa_manual != null && l.esquema === esq) { tarifas[codigo] = l.tarifa_manual; origen[codigo] = 'manual'; }
    else if (fijos && fijos[campo] != null) { tarifas[codigo] = fijos[campo]; origen[codigo] = 'aprobado'; }
    else if (zv && zv[campo] != null) { tarifas[codigo] = zv[campo]; origen[codigo] = 'zona'; }
    else { tarifas[codigo] = sedeTarifas[codigo]; origen[codigo] = 'general'; }
  }
  return { minimo, tarifas, origen };
}

/** Primera vigencia de una zona (al crearla o copiarla). */
async function sembrarVigencia(zonaId, minimo, userId) {
  await q(`INSERT INTO liq_zona_vigencias (zona_id, vigente_desde, paqueteo_minimo, motivo, created_by)
    SELECT $1, DATE '2000-01-01', $2, 'Valor inicial', $3 WHERE NOT EXISTS (SELECT 1 FROM liq_zona_vigencias WHERE zona_id=$1)`, [zonaId, minimo, userId || null]);
}

function validarZona(b) {
  const min = Number(b.paqueteo_minimo);
  if (!Number.isInteger(min) || min < 0 || min > 500) throw bad('El mínimo debe ser un número entero entre 0 y 500');
  const t = v => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0 || n > 10e6) throw bad('La tarifa debe ser un número entero de pesos');
    return n;
  };
  return { min, std: t(b.tarifa_estandar), prio: t(b.tarifa_prioritario) };
}

/** Desde cuándo y hasta cuándo rige un cambio. Nunca toca días pasados. */
function rangoCambio(cuando, fecha) {
  const hoy = T.today();
  if (cuando === 'desde_hoy') return { desde: hoy, hasta: null, contar: FIN };
  if (cuando === 'desde_fecha') {
    if (!T.isDate(fecha) || fecha <= hoy) throw bad('La fecha debe ser posterior a hoy');
    return { desde: fecha, hasta: null, contar: FIN };
  }
  if (cuando === 'un_dia') {
    const d = T.isDate(fecha) ? fecha : hoy;
    if (d < hoy) throw bad('No se cambian días pasados: corrige esa liquidación con un motivo');
    return { desde: d, hasta: d, contar: d };
  }
  throw bad('Indica desde cuándo rige el cambio');
}

/** Vista previa: cuántas liquidaciones abiertas cambian y cuántas aprobadas quedan iguales. */
async function previewCambio(zonaId, b) {
  validarZona(b);
  const r = rangoCambio(b.cuando, b.fecha);
  const { rows } = await q(`SELECT estado NOT IN ('APROBADA','ANULADA') AS abierta, count(*)::int n FROM liquidaciones
    WHERE zona_id=$1 AND fecha BETWEEN $2 AND $3 GROUP BY 1`, [zonaId, r.desde, r.contar]);
  return {
    desde: r.desde, hasta: r.hasta,
    abiertas: (rows.find(x => x.abierta) || {}).n || 0,
    aprobadas: (rows.find(x => !x.abierta) || {}).n || 0,
  };
}

/** Registra un cambio de tope y/o tarifas de una zona y recalcula solo las liquidaciones abiertas afectadas. */
async function cambiarZona(zonaId, b, userId) {
  const v = validarZona(b);
  const r = rangoCambio(b.cuando, b.fecha);
  const motivo = b.motivo ? String(b.motivo).trim().slice(0, 200) : null;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [z] } = await client.query(`SELECT id FROM liq_zonas WHERE id=$1 FOR UPDATE`, [zonaId]);
    if (!z) throw Object.assign(new Error('Zona no encontrada'), { status: 404, expose: true });
    const antes = await zonaVigente(zonaId, r.desde, client);
    await client.query(`INSERT INTO liq_zona_vigencias (zona_id, vigente_desde, hasta, paqueteo_minimo, tarifa_estandar, tarifa_prioritario, motivo, created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [zonaId, r.desde, r.hasta, v.min, v.std, v.prio, motivo, userId]);
    await client.query('COMMIT');
    const { rows: abiertas } = await q(`SELECT id FROM liquidaciones WHERE zona_id=$1 AND fecha BETWEEN $2 AND $3 AND estado NOT IN ('APROBADA','ANULADA') ORDER BY id`, [zonaId, r.desde, r.contar]);
    for (const x of abiertas) await recalcular(x.id, { conAlertas: true });
    return { desde: r.desde, hasta: r.hasta, recalculadas: abiertas.length, antes };
  } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; } finally { client.release(); }
}

/** Actualiza a los valores de hoy una liquidación reabierta, con motivo. */
async function actualizarValores(id, motivo, userId) {
  const txt = String(motivo || '').trim();
  if (!txt) throw bad('Escribe el motivo para actualizar los valores');
  const cur = await cargar(id);
  if (!cur) throw Object.assign(new Error('Liquidación no encontrada'), { status: 404, expose: true });
  if (cur.estado === 'APROBADA' || cur.estado === 'ANULADA') throw Object.assign(new Error('Reábrela antes de actualizar sus valores'), { status: 409, expose: true });
  await q(`UPDATE liquidaciones SET valores_fijos=NULL, updated_at=now() WHERE id=$1`, [id]);
  await logCambio(id, { campo: 'valores', antes: 'congelados al aprobar', despues: 'actualizados: ' + txt.slice(0, 160), userId, origen: 'admin' });
  return recalcular(id, { conAlertas: true });
}

// ---------- Ítems de servicio (creados por cada sede; el mensajero escoge y escribe cuántos hizo) ----------
const FORMAS_CONCEPTO = ['EXTRA_SOBRE_TOPE', 'TODOS_PAQUETES', 'FIJA_JORNADA'];
const FORMA_TXT = { EXTRA_SOBRE_TOPE: 'Por paquete extra sobre el tope', TODOS_PAQUETES: 'Por todos los paquetes', FIJA_JORNADA: 'Valor fijo por jornada' };
const entero = (v, min, max, msg) => { const n = Number(v); if (!Number.isInteger(n) || n < min || n > max) throw bad(msg); return n; };

/** Ítems de una sede con el precio que rige en la fecha. Por defecto solo los activos. */
async function conceptosSede(sedeId, fecha = T.today(), { inactivos = false } = {}) {
  const { rows } = await q(`
    SELECT c.id, c.sede_id, c.nombre, c.forma, c.active,
      (SELECT p.valor FROM liq_concepto_precios p WHERE p.concepto_id=c.id AND p.vigente_desde <= $2
        ORDER BY p.vigente_desde DESC, p.id DESC LIMIT 1) AS precio
    FROM liq_conceptos c WHERE c.sede_id=$1 AND ($3::boolean OR c.active) ORDER BY c.active DESC, c.nombre`, [sedeId, fecha, inactivos]);
  return rows.map(c => ({ ...c, forma_txt: FORMA_TXT[c.forma] }));
}

/** Precio de un ítem en una fecha, o null si aún no tiene precio para esa fecha. */
async function precioConceptoEn(conceptoId, fecha) {
  const { rows: [p] } = await q(`SELECT valor FROM liq_concepto_precios WHERE concepto_id=$1 AND vigente_desde <= $2
    ORDER BY vigente_desde DESC, id DESC LIMIT 1`, [conceptoId, fecha]);
  return p ? p.valor : null;
}

/** Crea un ítem con su precio inicial. La sede escribe el nombre y el precio; nada se crea solo. */
async function crearConcepto(sedeId, b, userId) {
  const nombre = String(b.nombre || '').trim().slice(0, 60);
  if (!nombre) throw bad('Escribe el nombre del ítem');
  if (!FORMAS_CONCEPTO.includes(b.forma)) throw bad('Elige la forma de pago');
  const precio = entero(b.precio, 1, 10000000, 'Escribe el precio del ítem (un número entero mayor que 0)');
  const desde = b.vigente_desde && T.isDate(b.vigente_desde) ? b.vigente_desde : T.today();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [c] } = await client.query(`INSERT INTO liq_conceptos (sede_id, nombre, forma, created_by) VALUES ($1,$2,$3,$4) RETURNING *`, [sedeId, nombre, b.forma, userId]);
    await client.query(`INSERT INTO liq_concepto_precios (concepto_id, valor, vigente_desde, motivo, created_by) VALUES ($1,$2,$3,'Precio inicial',$4)`, [c.id, precio, desde, userId]);
    await client.query('COMMIT');
    return c;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    if (e.code === '23505') throw Object.assign(new Error('Ya hay un ítem con ese nombre en esta sede'), { status: 409, expose: true });
    throw e;
  } finally { client.release(); }
}

/** Nombre y activo. La forma solo se cambia si el ítem nunca se ha usado. Se desactiva; no se borra. */
async function editarConcepto(id, b) {
  const { rows: [c] } = await q(`SELECT * FROM liq_conceptos WHERE id=$1`, [id]);
  if (!c) throw Object.assign(new Error('Ítem no encontrado'), { status: 404, expose: true });
  const nombre = b.nombre === undefined ? c.nombre : String(b.nombre).trim().slice(0, 60);
  if (!nombre) throw bad('Escribe el nombre del ítem');
  const active = b.active === undefined ? c.active : b.active !== false;
  let forma = c.forma;
  if (b.forma !== undefined && b.forma !== c.forma) {
    if (!FORMAS_CONCEPTO.includes(b.forma)) throw bad('Forma de pago no válida');
    const { rows: [u] } = await q(`SELECT 1 FROM liq_liquidacion_conceptos WHERE concepto_id=$1 LIMIT 1`, [id]);
    if (u) throw Object.assign(new Error('Ese ítem ya se usó: no se cambia su forma de pago. Desactívalo y crea otro.'), { status: 409, expose: true });
    forma = b.forma;
  }
  try {
    const { rows: [x] } = await q(`UPDATE liq_conceptos SET nombre=$2, active=$3, forma=$4, updated_at=now() WHERE id=$1 RETURNING *`, [id, nombre, active, forma]);
    return x;
  } catch (e) {
    if (e.code === '23505') throw Object.assign(new Error('Ya hay un ítem con ese nombre en esta sede'), { status: 409, expose: true });
    throw e;
  }
}

/** Cambia el precio desde hoy o desde una fecha futura. No toca días pasados ni liquidaciones aprobadas. */
async function cambiarPrecioConcepto(id, b, userId) {
  const valor = entero(b.valor, 1, 10000000, 'Escribe el precio (un número entero mayor que 0)');
  if (b.cuando === 'un_dia') throw bad('Para un precio de un solo día, usa un cambio desde esa fecha y otro desde el día siguiente');
  const r = rangoCambio(b.cuando, b.fecha);
  const motivo = b.motivo ? String(b.motivo).trim().slice(0, 200) : null;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [c] } = await client.query(`SELECT id FROM liq_conceptos WHERE id=$1 FOR UPDATE`, [id]);
    if (!c) throw Object.assign(new Error('Ítem no encontrado'), { status: 404, expose: true });
    const antes = await precioConceptoEn(id, r.desde);
    await client.query(`INSERT INTO liq_concepto_precios (concepto_id, valor, vigente_desde, motivo, created_by) VALUES ($1,$2,$3,$4,$5)`, [id, valor, r.desde, motivo, userId]);
    // Líneas abiertas de precio vigente desde esa fecha toman el precio nuevo; las manuales y las aprobadas no
    const { rows: tocadas } = await client.query(`SELECT DISTINCT lc.liquidacion_id FROM liq_liquidacion_conceptos lc JOIN liquidaciones l ON l.id=lc.liquidacion_id
      WHERE lc.concepto_id=$1 AND lc.origen='vigente' AND l.fecha >= $2 AND l.estado NOT IN ('APROBADA','ANULADA')`, [id, r.desde]);
    await client.query(`UPDATE liq_liquidacion_conceptos lc SET precio=$3 FROM liquidaciones l
      WHERE l.id=lc.liquidacion_id AND lc.concepto_id=$1 AND lc.origen='vigente' AND l.fecha >= $2 AND l.estado NOT IN ('APROBADA','ANULADA')`, [id, r.desde, valor]);
    await client.query('COMMIT');
    for (const x of tocadas) await recalcular(x.liquidacion_id, { conAlertas: true });
    return { desde: r.desde, antes, nuevo: valor, recalculadas: tocadas.length };
  } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; } finally { client.release(); }
}

/** Ítems que escoge una liquidación, con cantidades. Precio: el de la fecha de la liquidación, o uno escrito a mano con motivo.
 *  Los ítems de paquete no pueden sumar más paquetes que los gestionados del día. */
async function asignarConceptos(liqId, items, quien = {}) {
  const l = await cargar(liqId);
  if (!l) throw Object.assign(new Error('Liquidación no encontrada'), { status: 404, expose: true });
  if (l.estado === 'APROBADA' || l.estado === 'ANULADA') throw Object.assign(new Error('Esta liquidación ya no se puede cambiar'), { status: 409, expose: true });
  const nuevas = new Map();
  for (const it of Array.isArray(items) ? items : []) {
    const cant = entero(it.cantidad === undefined || it.cantidad === '' || it.cantidad === null ? 0 : it.cantidad, 0, 10000, 'La cantidad de cada ítem debe ser un número entero de 0 o más');
    if (!cant) continue;
    const { rows: [c] } = await q(`SELECT id, nombre, forma, active FROM liq_conceptos WHERE id=$1 AND sede_id=$2`, [Number(it.concepto_id), l.sede_id]);
    if (!c) throw bad('Ese ítem no es de esta sede');
    if (!c.active) throw bad(`El ítem "${c.nombre}" está desactivado`);
    let precio, origen = 'vigente', motivo = null;
    if (it.precio !== undefined && it.precio !== null && it.precio !== '') {
      precio = entero(it.precio, 0, 10000000, 'Precio a mano no válido');
      motivo = String(it.motivo || '').trim().slice(0, 200);
      if (!motivo) throw bad(`Escribe el motivo del precio a mano de "${c.nombre}"`);
      origen = 'manual';
    } else {
      precio = await precioConceptoEn(c.id, l.fecha);
      if (precio === null) throw bad(`"${c.nombre}" no tiene precio para esa fecha`);
    }
    nuevas.set(c.id, { concepto_id: c.id, nombre: c.nombre, forma: c.forma, cantidad: c.forma === 'FIJA_JORNADA' ? 1 : cant, precio, origen, motivo });
  }
  const v = await valoresLiq(l, await tarifasPara(l.fecha, l.sede_id));
  const e = entradaMotor(l, v.tarifas); e.conceptos = [];
  const gestionados = calcular(e).gestionadosTotales;
  const paquetes = [...nuevas.values()].filter(x => x.forma !== 'FIJA_JORNADA').reduce((a, x) => a + x.cantidad, 0);
  if (paquetes > gestionados) throw bad(`Los ítems suman ${paquetes} paquetes y solo hay ${gestionados} gestionados`);
  const txt = arr => arr.map(x => `${x.nombre} ×${x.cantidad}`).join(', ') || 'ninguno';
  const antes = txt(l.conceptos || []), despues = txt([...nuevas.values()]);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`DELETE FROM liq_liquidacion_conceptos WHERE liquidacion_id=$1`, [liqId]);
    for (const x of nuevas.values()) {
      await client.query(`INSERT INTO liq_liquidacion_conceptos (liquidacion_id, concepto_id, cantidad, precio, origen, motivo) VALUES ($1,$2,$3,$4,$5,$6)`,
        [liqId, x.concepto_id, x.cantidad, x.precio, x.origen, x.motivo]);
    }
    await client.query('COMMIT');
  } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; } finally { client.release(); }
  await logCambio(liqId, { campo: 'servicios', antes, despues, userId: quien.userId || null, origen: quien.origen || null });
  return recalcular(liqId, { conAlertas: true });
}


module.exports = {
  addTransferencia, addVereda, borrarItem, guardarExtras, extrasPara, mezclarZona, ajusteExtras, TIPOS_EXTRA, EFECTOS, valorNum, logCambio, cambios, camposSede, camposDe, opCampos, operadoresSede, CAMPOS_DEF, CAMPOS_TXT,
  CANALES, TARIFA_KEY, TARIFA_TXT, ESQUEMAS, EDITABLE_MENSAJERO,
  tarifasPara, operadoresActivos, opsDeSede, zonasPara, ajustesSede, faltantesLiq, previewCopia, copiarConfig, zonaVigente, valoresLiq, sembrarVigencia, previewCambio, cambiarZona, actualizarValores, cargar, entradaMotor, bloqueantes, alertas, recalcular,
  crear, asignar, guardarLineas, transicion, aprobar, tieneDatos, defaultsPara, clampInt, semaforoDe,
};

Object.assign(module.exports, { conceptosSede, precioConceptoEn, crearConcepto, editarConcepto, cambiarPrecioConcepto, asignarConceptos, FORMAS_CONCEPTO, FORMA_TXT });
