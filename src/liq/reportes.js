'use strict';
// Consultas de liquidación por sede: hoja del día, historial por días, informe (KPIs) y seguimiento a mensajeros.
const { q, getSettings } = require('../db');
const T = require('../time');
const S = require('./service');
const { ESQUEMAS } = require('./engine');

const NOVEDADES = {
  NO_LABORO: ['No laboró'], DESCANSO: ['Descanso'], INCAPACIDAD: ['Incapacidad'], PERMISO: ['Permiso'],
  VACACIONES: ['Vacaciones'], CALAMIDAD: ['Calamidad'], OTRO: ['Otro'],
};
const n = v => Number(v) || 0;

async function sedeInfo(sedeId) {
  const { rows: [s] } = await q(`SELECT id, nombre, liquidacion_activa, liq_campos FROM sedes WHERE id=$1`, [sedeId]);
  if (!s) return null;
  s.campos = S.camposSede(s.liq_campos); delete s.liq_campos;
  return s;
}

/** ¿Se envió a tiempo? (misma fecha y antes de la hora de corte, hora Colombia) */
function aTiempo(l, corte) {
  if (!l.enviada_at) return null;
  const b = T.bogota(new Date(l.enviada_at));
  return b.date < l.fecha || (b.date === l.fecha && b.hhmm <= corte);
}

// =====================================================================
// HOJA DEL DÍA (para la vista tipo hoja de cálculo)
// =====================================================================
async function hoja(sedeId, fecha) {
  const sede = await sedeInfo(sedeId);
  const settings = await S.ajustesSede(sedeId);
  const opsRaw = await S.operadoresSede(sedeId, sede.campos);
  const ops = opsRaw.map(o => ({ id: o.id, codigo: o.codigo, nombre: o.nombre, campos: S.opCampos(o, sede.campos) }));
  const zonas = await S.zonasPara(sedeId, fecha);
  const { rows: zc } = await q(`SELECT id, campos FROM liq_zonas WHERE campos IS NOT NULL`);
  // Campos efectivos por zona: lo de la sede con los ajustes de la zona
  const camposZona = zid => {
    const z = zc.find(x => x.id === zid);
    const c = S.mezclarZona(sede.campos, z && z.campos);
    const out = {};
    for (const o of opsRaw) out[o.id] = (c.operadores && !c.operadores.includes(o.id)) ? { total: false } : S.opCampos(o, c);
    return out;
  };
  const { rows: extras } = await q(`SELECT id, nombre, tipo, efecto, obligatorio, ayuda, zonas FROM liq_campos_extra WHERE active AND (sede_id IS NULL OR sede_id=$1) ORDER BY orden, id`, [sedeId]);
  const [{ rows: liqs }, { rows: users }, { rows: novs }] = await Promise.all([
    q(`SELECT l.*, u.full_name, u.foto_id AS user_foto, cb.full_name AS creada_por, ap.full_name AS aprobada_por_nombre
       FROM liquidaciones l JOIN users u ON u.id=l.user_id LEFT JOIN users cb ON cb.id=l.created_by LEFT JOIN users ap ON ap.id=l.aprobada_por
       WHERE l.sede_id=$1 AND l.fecha=$2 ORDER BY u.full_name, l.linea`, [sedeId, fecha]),
    q(`SELECT id, full_name, foto_id, liq_zona_id, liq_esquema FROM users
       WHERE role='mensajero' AND sede_id=$1 AND active AND deleted_at IS NULL AND created_at::date <= $2 ORDER BY full_name`, [sedeId, fecha]),
    q(`SELECT nv.*, u.full_name AS autor FROM liq_novedades nv LEFT JOIN users u ON u.id=nv.created_by WHERE nv.sede_id=$1 AND nv.fecha=$2`, [sedeId, fecha]),
  ]);
  const ids = liqs.map(l => l.id);
  const [{ rows: lineas }, { rows: tr }, { rows: ve }, { rows: ch }, { rows: ov }, { rows: vx }] = await Promise.all([
    q(`SELECT * FROM liq_lineas WHERE liquidacion_id = ANY($1::bigint[])`, [ids]),
    q(`SELECT liquidacion_id, operador_id, sum(monto)::bigint AS monto, count(*)::int AS n,
         count(*) FILTER (WHERE verificacion='PENDIENTE')::int AS pend, count(*) FILTER (WHERE verificacion='RECHAZADA')::int AS rech
       FROM liq_transferencias WHERE liquidacion_id = ANY($1::bigint[]) GROUP BY 1,2`, [ids]),
    q(`SELECT liquidacion_id, operador_id, count(*)::int AS n FROM liq_veredas WHERE liquidacion_id = ANY($1::bigint[]) GROUP BY 1,2`, [ids]),
    // Cuándo llenó el mensajero (primer y último cambio) y último cambio del liquidador
    q(`SELECT liquidacion_id,
         min(created_at) FILTER (WHERE origen='mensajero' AND campo<>'estado') AS m_desde, max(updated_at) FILTER (WHERE origen='mensajero' AND campo<>'estado') AS m_hasta,
         max(updated_at) FILTER (WHERE origen='admin' AND campo<>'estado') AS a_hasta
       FROM liq_cambios WHERE liquidacion_id = ANY($1::bigint[]) GROUP BY 1`, [ids]),
    // Celdas que el liquidador cambió después de que el mensajero las llenó
    q(`SELECT DISTINCT ON (liquidacion_id, operador_id, campo) liquidacion_id, operador_id, campo, origen, antes, despues, updated_at,
         EXISTS (SELECT 1 FROM liq_cambios m WHERE m.liquidacion_id=c.liquidacion_id AND m.operador_id IS NOT DISTINCT FROM c.operador_id AND m.campo=c.campo AND m.origen='mensajero') AS habia_mensajero
       FROM liq_cambios c WHERE liquidacion_id = ANY($1::bigint[]) AND operador_id IS NOT NULL
       ORDER BY liquidacion_id, operador_id, campo, updated_at DESC`, [ids]),
    q(`SELECT * FROM liq_valores_extra WHERE liquidacion_id = ANY($1::bigint[])`, [ids]),
  ]);
  const filas = liqs.map(l => {
    const celdas = {};
    for (const o of ops) {
      const ln = lineas.find(x => x.liquidacion_id === l.id && x.operador_id === o.id) || {};
      const t = tr.find(x => x.liquidacion_id === l.id && x.operador_id === o.id) || {};
      const v = ve.find(x => x.liquidacion_id === l.id && x.operador_id === o.id) || {};
      celdas[o.id] = {
        total: ln.total_planilla || 0, devoluciones: ln.devoluciones || 0, dobles: ln.dobles || 0, dejados: ln.dejados_oficina || 0,
        domicilios: ln.efectivo_domicilios || 0, cuotas: ln.efectivo_cuotas || 0,
        transferencias: n(t.monto), ntrans: t.n || 0, tpend: t.pend || 0, trech: t.rech || 0, veredas: v.n || 0,
      };
    }
    const c = ch.find(x => x.liquidacion_id === l.id) || {};
    return {
      id: l.id, user_id: l.user_id, nombre: l.full_name, foto_id: l.user_foto, linea: l.linea, estado: l.estado,
      esquema: l.esquema, zona_id: l.zona_id, zona: l.zona_nombre, minimo: l.paqueteo_minimo, minimo_motivo: l.minimo_motivo,
      otros_pagos: l.otros_pagos || 0, otros_motivo: l.otros_motivo, nota: l.nota,
      resultado: l.resultado || {}, semaforo: l.semaforo, alertas: l.alertas || [], bloqueantes: l.bloqueantes || [], tarifas: l.tarifas,
      creada_at: l.created_at, creada_por: l.created_by === l.user_id ? null : l.creada_por, enviada_at: l.enviada_at,
      a_tiempo: aTiempo(l, settings.liq_hora_corte), aprobada_por: l.aprobada_por_nombre, aprobada_at: l.aprobada_at,
      llenado: { mensajero_desde: c.m_desde || null, mensajero_hasta: c.m_hasta || null, admin_hasta: c.a_hasta || null },
      editadas: ov.filter(x => x.liquidacion_id === l.id && x.origen === 'admin' && x.habia_mensajero).map(x => ({ op: x.operador_id, campo: x.campo, antes: x.antes, despues: x.despues, at: x.updated_at })),
      celdas, campos_op: camposZona(l.zona_id),
      extras: Object.fromEntries(vx.filter(x => x.liquidacion_id === l.id).map(x => [x.campo_id, x.valor])),
    };
  });
  const sinLiq = users.filter(u => !liqs.some(l => l.user_id === u.id)).map(u => {
    const nv = novs.find(x => x.user_id === u.id);
    return { user_id: u.id, nombre: u.full_name, foto_id: u.foto_id, novedad: nv ? { id: nv.id, tipo: nv.tipo, nota: nv.nota, autor: nv.autor } : null };
  });
  // Novedades de personas que no están en la lista de activos (por ejemplo, desactivadas después)
  const laborable = T.isWorkday(fecha, settings);
  const vivas = filas.filter(f => f.estado !== 'ANULADA');
  const sum = k => vivas.reduce((a, f) => a + n(f.resultado[k]), 0);
  const cnt = p => vivas.filter(p).length;
  const faltan = sinLiq.filter(u => !u.novedad).length;
  return {
    fecha, sede, laborable, festivo: T.holidayName(fecha), hora_corte: settings.liq_hora_corte, hoy: T.today(),
    operadores: ops, filas, sin_liquidacion: sinLiq,
    zonas: zonas.map(z => ({ ...z, campos_op: camposZona(z.id) })), campos_sede_op: camposZona(null), extras, tarifas: await S.tarifasPara(fecha, sedeId),
    esquemas: Object.entries(ESQUEMAS).map(([k, v]) => ({ valor: k, ...v })), canales: S.CANALES, novedades: NOVEDADES,
    resumen: {
      mensajeros: users.length, lineas: vivas.length, faltan, excusas: sinLiq.filter(u => u.novedad).length,
      sin_enviar: cnt(f => f.estado === 'EN_DILIGENCIAMIENTO'), devueltas: cnt(f => f.estado === 'OBSERVADA'),
      por_revisar: cnt(f => f.estado === 'ENVIADA'), aprobadas: cnt(f => f.estado === 'APROBADA'),
      rojas: cnt(f => f.estado === 'ENVIADA' && f.semaforo === 'ROJA'), amarillas: cnt(f => f.estado === 'ENVIADA' && f.semaforo === 'AMARILLA'),
      aprobables: cnt(f => f.estado === 'ENVIADA' && f.semaforo !== 'ROJA' && !f.bloqueantes.length),
      gestionados: sum('gestionadosTotales'), extras: sum('extrasAPagar'), pagamos: sum('totalAPagar'), recaudo: sum('recaudoTotal'), neto: sum('efectivoNeto'),
      transferencias: vivas.reduce((a, f) => a + Object.values(f.celdas).reduce((b, c) => b + c.transferencias, 0), 0),
    },
  };
}

// =====================================================================
// Base común para historial, informe y seguimiento
// =====================================================================
async function base(sedeId, from, to) {
  const settings = await S.ajustesSede(sedeId);
  const [{ rows: liqs }, { rows: users }, { rows: novs }] = await Promise.all([
    q(`SELECT l.id, l.user_id, l.fecha, l.linea, l.estado, l.esquema, l.zona_nombre, l.semaforo, l.alertas, l.resultado, l.enviada_at, l.created_by, l.otros_pagos
       FROM liquidaciones l WHERE l.sede_id=$1 AND l.fecha BETWEEN $2 AND $3 ORDER BY l.fecha`, [sedeId, from, to]),
    q(`SELECT id, full_name, foto_id, active, created_at::date AS creado FROM users WHERE role='mensajero' AND deleted_at IS NULL
       AND (sede_id=$1 OR id IN (SELECT user_id FROM liquidaciones WHERE sede_id=$1 AND fecha BETWEEN $2 AND $3)) ORDER BY full_name`, [sedeId, from, to]),
    q(`SELECT * FROM liq_novedades WHERE sede_id=$1 AND fecha BETWEEN $2 AND $3`, [sedeId, from, to]),
  ]);
  for (const l of liqs) { l.r = l.resultado || {}; l.a_tiempo = aTiempo(l, settings.liq_hora_corte); l.por_admin = !l.enviada_at && l.created_by !== l.user_id; }
  return { settings, liqs, users, novs, hoy: T.today(), dias: [...T.eachDay(from, to)] };
}
/** Estado de un mensajero en un día (para el calendario de seguimiento). */
function estadoDia(u, d, ctx) {
  const ls = ctx.liqs.filter(l => l.user_id === u.id && l.fecha === d && l.estado !== 'ANULADA');
  const nv = ctx.novs.find(x => x.user_id === u.id && x.fecha === d);
  const laborable = T.isWorkday(d, ctx.settings);
  const esperado = laborable && d >= u.creado && u.active && d <= ctx.hoy && !(d === ctx.hoy && T.bogota().hhmm <= ctx.settings.liq_hora_corte);
  if (ls.length) {
    const l = ls[0];
    const st = l.estado === 'APROBADA' ? (l.esquema === 'NO_LABORO' ? 'nolab' : 'aprobada') : l.estado === 'ENVIADA' ? 'revisar' : l.estado === 'OBSERVADA' ? 'devuelta' : 'borrador';
    return { d, st, id: l.id, tarde: l.a_tiempo === false, admin: l.por_admin, neto: ls.reduce((a, x) => a + n(x.r.efectivoNeto), 0), gest: ls.reduce((a, x) => a + n(x.r.gestionadosTotales), 0), lineas: ls.length };
  }
  if (nv) return { d, st: 'excusa', tipo: nv.tipo, nota: nv.nota, nid: nv.id };
  if (esperado) return { d, st: 'falta' };
  return { d, st: laborable ? (d > ctx.hoy || d === ctx.hoy ? 'futuro' : 'na') : 'nolaboral' };
}

// =====================================================================
// HISTORIAL POR DÍAS
// =====================================================================
async function historial(sedeId, from, to) {
  const ctx = await base(sedeId, from, to);
  const dias = ctx.dias.slice().reverse().map(d => {
    const ls = ctx.liqs.filter(l => l.fecha === d && l.estado !== 'ANULADA');
    const est = ctx.users.map(u => estadoDia(u, d, ctx));
    const s = k => ls.reduce((a, l) => a + n(l.r[k]), 0);
    const faltan = est.filter(e => e.st === 'falta').length;
    const pend = ls.filter(l => l.estado !== 'APROBADA').length;
    return {
      fecha: d, laborable: T.isWorkday(d, ctx.settings), festivo: T.holidayName(d), lineas: ls.length,
      aprobadas: ls.filter(l => l.estado === 'APROBADA').length, por_revisar: ls.filter(l => l.estado === 'ENVIADA').length,
      sin_enviar: ls.filter(l => ['EN_DILIGENCIAMIENTO', 'OBSERVADA'].includes(l.estado)).length,
      faltan, excusas: est.filter(e => e.st === 'excusa').length, rojas: ls.filter(l => l.semaforo === 'ROJA' && l.estado === 'ENVIADA').length,
      tarde: ls.filter(l => l.a_tiempo === false).length,
      gestionados: s('gestionadosTotales'), pagamos: s('totalAPagar'), recaudo: s('recaudoTotal'), neto: s('efectivoNeto'),
      cerrado: ls.length > 0 && !pend && !faltan, futuro: d > ctx.hoy,
    };
  }).filter(x => !x.futuro && (x.lineas || x.faltan || x.excusas));
  return { from, to, dias };
}

// =====================================================================
// INFORME (KPIs)
// =====================================================================
async function informe(sedeId, from, to) {
  const ctx = await base(sedeId, from, to);
  const vivas = ctx.liqs.filter(l => l.estado !== 'ANULADA');
  const s = (k, list = vivas) => list.reduce((a, l) => a + n(l.r[k]), 0);
  const est = ctx.users.flatMap(u => ctx.dias.map(d => estadoDia(u, d, ctx)));
  const esperadas = est.filter(e => ['aprobada', 'revisar', 'devuelta', 'borrador', 'falta'].includes(e.st)).length;
  const llenadas = est.filter(e => ['aprobada', 'revisar', 'devuelta', 'borrador'].includes(e.st)).length;
  const enviadas = vivas.filter(l => l.enviada_at);
  const ids = vivas.map(l => l.id);
  const [{ rows: porOp }, { rows: trans }] = await Promise.all([
    q(`SELECT o.nombre, sum(ln.total_planilla - ln.dobles - ln.dejados_oficina)::int AS gestionados, sum(ln.devoluciones)::int AS devoluciones,
         sum(ln.efectivo_domicilios + ln.efectivo_cuotas)::bigint AS cobrado
       FROM liq_lineas ln JOIN liq_operadores o ON o.id=ln.operador_id WHERE ln.liquidacion_id = ANY($1::bigint[]) GROUP BY o.nombre, o.orden ORDER BY o.orden`, [ids]),
    q(`SELECT canal, verificacion, sum(monto)::bigint AS monto, count(*)::int AS n FROM liq_transferencias WHERE liquidacion_id = ANY($1::bigint[]) GROUP BY 1,2`, [ids]),
  ]);
  const totTrans = trans.reduce((a, t) => a + n(t.monto), 0);
  const cobrado = porOp.reduce((a, o) => a + n(o.cobrado), 0);
  const alertas = {};
  for (const l of vivas) for (const a of l.alertas || []) alertas[a.codigo] = (alertas[a.codigo] || 0) + 1;
  const porDia = ctx.dias.filter(d => d <= ctx.hoy).map(d => {
    const ls = vivas.filter(l => l.fecha === d);
    return { fecha: d, neto: s('efectivoNeto', ls), pagamos: s('totalAPagar', ls), gestionados: s('gestionadosTotales', ls), lineas: ls.length };
  });
  const porMens = ctx.users.map(u => {
    const ls = vivas.filter(l => l.user_id === u.id);
    return { user_id: u.id, nombre: u.full_name, foto_id: u.foto_id, jornadas: ls.length, gestionados: s('gestionadosTotales', ls), pagamos: s('totalAPagar', ls), neto: s('efectivoNeto', ls), rojas: ls.filter(l => l.semaforo === 'ROJA').length };
  }).filter(x => x.jornadas);
  const ruta = vivas.filter(l => ['RUTA_ESTANDAR', 'PRIORITARIO'].includes(l.esquema));
  return {
    from, to,
    kpis: {
      liquidaciones: vivas.length, aprobadas: vivas.filter(l => l.estado === 'APROBADA').length,
      pendientes: vivas.filter(l => l.estado !== 'APROBADA').length,
      cumplimiento: esperadas ? Math.round(llenadas * 100 / esperadas) : null, esperadas, llenadas,
      faltantes: est.filter(e => e.st === 'falta').length, excusas: est.filter(e => e.st === 'excusa').length,
      a_tiempo: enviadas.length ? Math.round(enviadas.filter(l => l.a_tiempo).length * 100 / enviadas.length) : null,
      por_admin: vivas.filter(l => l.por_admin).length,
      gestionados: s('gestionadosTotales'), extras: s('extrasAPagar'), veredas: s('veredasTotales'),
      prom_paquetes: ruta.length ? Math.round(s('gestionadosTotales', ruta) / ruta.length) : null,
      pago_paquetes: s('pagoPaquetes'), pago_veredas: s('pagoVeredas'), otros: vivas.reduce((a, l) => a + n(l.otros_pagos), 0), pagamos: s('totalAPagar'),
      cobrado, transferencias: totTrans, pct_transferencias: cobrado ? Math.round(totTrans * 100 / cobrado) : null,
      recaudo: s('recaudoTotal'), neto: s('efectivoNeto'), dias_negativos: vivas.filter(l => n(l.r.efectivoNeto) < 0).length,
      rojas: vivas.filter(l => l.semaforo === 'ROJA').length,
      rechazadas: trans.filter(t => t.verificacion === 'RECHAZADA').reduce((a, t) => a + t.n, 0),
      mensajeros: new Set(vivas.map(l => l.user_id)).size,
    },
    por_dia: porDia, por_operador: porOp,
    por_canal: Object.values(trans.reduce((acc, t) => { const x = acc[t.canal] || (acc[t.canal] = { canal: t.canal, monto: 0, n: 0 }); x.monto += n(t.monto); x.n += t.n; return acc; }, {})).sort((a, b) => b.monto - a.monto),
    por_mensajero: porMens.sort((a, b) => b.gestionados - a.gestionados),
    alertas: Object.entries(alertas).map(([codigo, veces]) => ({ codigo, veces })).sort((a, b) => b.veces - a.veces),
  };
}

// =====================================================================
// SEGUIMIENTO A MENSAJEROS
// =====================================================================
async function seguimiento(sedeId, from, to, userId) {
  const ctx = await base(sedeId, from, to);
  const lista = (userId ? ctx.users.filter(u => u.id === userId) : ctx.users).map(u => {
    const dias = ctx.dias.map(d => estadoDia(u, d, ctx));
    const ls = ctx.liqs.filter(l => l.user_id === u.id && l.estado !== 'ANULADA');
    const c = st => dias.filter(x => x.st === st).length;
    const esperadas = dias.filter(x => ['aprobada', 'revisar', 'devuelta', 'borrador', 'falta'].includes(x.st)).length;
    const llenadas = esperadas - c('falta');
    return {
      user_id: u.id, nombre: u.full_name, foto_id: u.foto_id, active: u.active,
      esperadas, llenadas, cumplimiento: esperadas ? Math.round(llenadas * 100 / esperadas) : null,
      faltan: c('falta'), excusas: c('excusa'), tarde: ls.filter(l => l.a_tiempo === false).length, a_tiempo: ls.filter(l => l.a_tiempo).length,
      por_admin: ls.filter(l => l.por_admin).length, sin_enviar: ls.filter(l => ['EN_DILIGENCIAMIENTO', 'OBSERVADA'].includes(l.estado)).length,
      rojas: ls.filter(l => l.semaforo === 'ROJA').length, negativos: ls.filter(l => n(l.r.efectivoNeto) < 0).length,
      gestionados: ls.reduce((a, l) => a + n(l.r.gestionadosTotales), 0), pagamos: ls.reduce((a, l) => a + n(l.r.totalAPagar), 0),
      neto: ls.reduce((a, l) => a + n(l.r.efectivoNeto), 0), jornadas: ls.length,
      ultima: ls.length ? ls[ls.length - 1].fecha : null,
      dias: userId ? dias : undefined,
      racha_faltas: (() => { let k = 0; for (let i = dias.length - 1; i >= 0; i--) { if (dias[i].st === 'falta') k++; else if (['aprobada', 'revisar', 'devuelta', 'borrador', 'excusa'].includes(dias[i].st)) break; } return k; })(),
    };
  });
  return { from, to, mensajeros: lista, novedades: NOVEDADES };
}

module.exports = { hoja, historial, informe, seguimiento, NOVEDADES, sedeInfo };
