'use strict';
// KPIs y alertas. Todo se calcula en hora de Colombia.
const { q, getSettings } = require('./db');
const T = require('./time');
const { CHECKS, DOC_KEYS, labelOf } = require('./checks');

const DOCS = [
  { field: 'licencia_vence', label: 'Licencia de conducción' },
  { field: 'soat_vence', label: 'SOAT' },
  { field: 'tecno_vence', label: 'Revisión tecnomecánica' },
];

async function activeMessengers() {
  const { rows } = await q(`
    SELECT id, username, full_name, telefono, area, placa, marca, modelo, responsable,
           licencia_vence, soat_vence, tecno_vence,
           (created_at AT TIME ZONE 'America/Bogota')::date AS creado,
           to_char(created_at AT TIME ZONE 'America/Bogota','HH24:MI') AS creado_hhmm
    FROM users WHERE role='mensajero' AND active AND deleted_at IS NULL
    ORDER BY full_name`);
  return rows;
}

/** Recorre los días esperados por mensajero. cb(user, fecha, estado) con estado 'esperado' | 'pendiente' (hoy antes de la hora límite) */
function forEachExpected(users, from, to, settings, cb) {
  const now = T.bogota();
  const end = to < now.date ? to : now.date;
  const pastDeadline = now.hhmm > settings.hora_limite;
  for (const d of T.eachDay(from, end)) {
    if (!T.isWorkday(d, settings)) continue;
    for (const u of users) {
      if (d < u.creado) continue;
      if (d === u.creado && u.creado_hhmm > settings.hora_limite) continue; // creado después de la hora límite
      cb(u, d, d === now.date && !pastDeadline ? 'pendiente' : 'esperado');
    }
  }
}

function docStatus(u, settings, todayStr) {
  const limit = T.addDays(todayStr, settings.dias_aviso_docs);
  return DOCS.map(d => {
    const v = u[d.field];
    let estado = 'vigente';
    if (!v) estado = 'sin_fecha';
    else if (v < todayStr) estado = 'vencido';
    else if (v <= limit) estado = 'por_vencer';
    return { ...d, vence: v, estado, dias: v ? T.diffDays(todayStr, v) : null };
  });
}

function clampRange(from, to) {
  const t = T.today();
  if (!T.isDate(to)) to = t;
  if (!T.isDate(from)) from = T.addDays(to, -29);
  if (from > to) [from, to] = [to, from];
  // Máximo 1 año por consulta
  if (T.addDays(from, 366) < to) from = T.addDays(to, -366);
  return { from, to };
}

async function dashboard(fromIn, toIn) {
  const settings = await getSettings();
  const { from, to } = clampRange(fromIn, toIn);
  const now = T.bogota();
  const users = await activeMessengers();
  const userIds = new Set(users.map(u => u.id));

  const { rows: insp } = await q(`
    SELECT i.id, i.user_id, i.fecha, i.hora_local, i.tarde, i.resultado, i.fallas, i.full_name, i.placa
    FROM inspections i WHERE i.fecha BETWEEN $1 AND $2`, [from, to]);
  const byKey = new Map(insp.map(i => [`${i.user_id}|${i.fecha}`, i]));

  // --- Hoy ---
  const todayInsp = (await q(`SELECT user_id, hora_local, tarde, resultado, placa, full_name FROM inspections WHERE fecha=$1`, [now.date])).rows;
  const todayMap = new Map(todayInsp.map(i => [i.user_id, i]));
  const workToday = T.isWorkday(now.date, settings);
  const hoy = {
    fecha: now.date,
    hora: now.hhmm,
    hora_limite: settings.hora_limite,
    paso_limite: now.hhmm > settings.hora_limite,
    dia_laboral: workToday,
    festivo: T.holidayName(now.date),
    activos: users.length,
    diligenciados: todayInsp.filter(i => userIds.has(i.user_id)).length,
    tardios: todayInsp.filter(i => i.tarde).length,
    no_aptos: todayInsp.filter(i => i.resultado === 'No Apto').map(i => ({ nombre: i.full_name, placa: i.placa, hora: i.hora_local })),
    con_observaciones: todayInsp.filter(i => i.resultado === 'Apto con Observaciones').length,
    pendientes: workToday
      ? users.filter(u => !todayMap.has(u.id) && u.creado <= now.date)
          .map(u => ({ id: u.id, nombre: u.full_name, placa: u.placa, telefono: u.telefono }))
      : [],
  };

  // --- Periodo ---
  const daily = new Map();
  const rank = new Map(users.map(u => [u.id, { id: u.id, nombre: u.full_name, placa: u.placa, esperados: 0, hechos: 0, faltantes: 0, tardios: 0, no_aptos: 0, observaciones: 0 }]));
  let esperados = 0, hechos = 0, aTiempo = 0;
  forEachExpected(users, from, to, settings, (u, d, estado) => {
    if (estado === 'pendiente' && !byKey.has(`${u.id}|${d}`)) return; // aún tiene tiempo
    const day = daily.get(d) || { fecha: d, esperados: 0, hechos: 0, tardios: 0 };
    const r = rank.get(u.id);
    day.esperados++; esperados++; r.esperados++;
    const i = byKey.get(`${u.id}|${d}`);
    if (i) {
      day.hechos++; hechos++; r.hechos++;
      if (i.tarde) { day.tardios++; r.tardios++; } else aTiempo++;
    } else r.faltantes++;
    daily.set(d, day);
  });
  const resultados = { 'Apto': 0, 'Apto con Observaciones': 0, 'No Apto': 0 };
  const fallas = new Map();
  for (const i of insp) {
    resultados[i.resultado] = (resultados[i.resultado] || 0) + 1;
    const r = rank.get(i.user_id);
    if (r) { if (i.resultado === 'No Apto') r.no_aptos++; if (i.resultado === 'Apto con Observaciones') r.observaciones++; }
    for (const f of i.fallas) fallas.set(f, (fallas.get(f) || 0) + 1);
  }

  const { rows: [h] } = await q(`
    SELECT count(*) FILTER (WHERE estado='Abierto') AS abiertos,
           count(*) FILTER (WHERE estado='En proceso') AS en_proceso,
           count(*) FILTER (WHERE estado='Cerrado' AND fecha BETWEEN $2 AND $3) AS cerrados_periodo,
           count(*) FILTER (WHERE estado<>'Cerrado' AND fecha_compromiso < $1) AS vencidos,
           count(*) FILTER (WHERE estado<>'Cerrado' AND tipo='Crítico') AS criticos_abiertos,
           round(avg(EXTRACT(EPOCH FROM (cerrado_at - created_at))/86400) FILTER (WHERE estado='Cerrado' AND fecha BETWEEN $2 AND $3)::numeric, 1) AS dias_cierre
    FROM hallazgos`, [now.date, from, to]);

  const docs = { vencidos: 0, por_vencer: 0, sin_fecha: 0 };
  const DOC_KEY = { vencido: 'vencidos', por_vencer: 'por_vencer', sin_fecha: 'sin_fecha' };
  for (const u of users) for (const d of docStatus(u, settings, now.date)) if (DOC_KEY[d.estado]) docs[DOC_KEY[d.estado]]++;

  const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null);
  return {
    rango: { from, to },
    hoy,
    kpis: {
      esperados, hechos, faltantes: esperados - hechos,
      cumplimiento: pct(hechos, esperados),
      a_tiempo: pct(aTiempo, hechos),
      tardios: hechos - aTiempo,
      total_inspecciones: insp.length,
      no_aptos: resultados['No Apto'],
      tasa_no_apto: pct(resultados['No Apto'], insp.length),
      tasa_aptitud: pct(resultados['Apto'], insp.length),
    },
    resultados,
    hallazgos: h,
    documentos: docs,
    serie: [...daily.values()].sort((a, b) => a.fecha.localeCompare(b.fecha)),
    top_fallas: [...fallas.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)
      .map(([k, n]) => ({ key: k, label: labelOf(k), n, critico: !!(CHECKS.find(c => c.key === k) || {}).critical })),
    ranking: [...rank.values()]
      .map(r => ({ ...r, cumplimiento: pct(r.hechos, r.esperados) }))
      .sort((a, b) => b.faltantes - a.faltantes || b.tardios - a.tardios || b.no_aptos - a.no_aptos || a.nombre.localeCompare(b.nombre)),
  };
}

const SEV = { alta: 0, media: 1, baja: 2 };

async function alerts(fromIn, toIn) {
  const settings = await getSettings();
  const { from, to } = clampRange(fromIn, toIn);
  const now = T.bogota();
  const users = await activeMessengers();
  const out = [];
  const push = a => out.push(a);

  const { rows: insp } = await q(`
    SELECT id, user_id, fecha, hora_local, tarde, resultado, checks, criticas, fallas, full_name, placa
    FROM inspections WHERE fecha BETWEEN $1 AND $2`, [from, to]);
  const done = new Set(insp.map(i => `${i.user_id}|${i.fecha}`));

  // 1. Sin diligenciar
  forEachExpected(users, from, to, settings, (u, d, estado) => {
    if (estado !== 'esperado' || done.has(`${u.id}|${d}`)) return;
    push({ tipo: 'sin_diligenciar', severidad: 'media', fecha: d, user_id: u.id, nombre: u.full_name, placa: u.placa,
      titulo: 'No diligenció la inspección', detalle: `Sin inspección preoperacional el ${d} (límite ${settings.hora_limite}).` });
  });

  // 2. Por inspección
  for (const i of insp) {
    if (i.tarde) push({ tipo: 'tardio', severidad: 'baja', fecha: i.fecha, user_id: i.user_id, nombre: i.full_name, placa: i.placa, inspection_id: i.id,
      titulo: 'Diligenciamiento tardío', detalle: `Enviada a las ${i.hora_local}; límite ${settings.hora_limite}.` });
    if (i.resultado === 'No Apto') push({ tipo: 'no_apto', severidad: 'alta', fecha: i.fecha, user_id: i.user_id, nombre: i.full_name, placa: i.placa, inspection_id: i.id,
      titulo: 'Motocicleta NO APTA', detalle: i.criticas.length ? `Fallas críticas: ${i.criticas.map(labelOf).join(', ')}.` : 'Hallazgo clasificado como crítico.' });
    const docFails = DOC_KEYS.filter(k => i.checks[k] === 'No Cumple');
    if (docFails.length) push({ tipo: 'documento_reportado', severidad: 'alta', fecha: i.fecha, user_id: i.user_id, nombre: i.full_name, placa: i.placa, inspection_id: i.id,
      titulo: 'Documentación reportada como no vigente', detalle: `${docFails.map(labelOf).join(', ')} marcado "No Cumple".` });
  }

  // 3. Documentos legales (perfil del mensajero)
  for (const u of users) {
    for (const d of docStatus(u, settings, now.date)) {
      if (d.estado === 'vencido') push({ tipo: 'documento_vencido', severidad: 'alta', fecha: d.vence, user_id: u.id, nombre: u.full_name, placa: u.placa,
        titulo: `${d.label} vencido(a)`, detalle: `Venció el ${d.vence}. No debe operar hasta renovarlo.` });
      else if (d.estado === 'por_vencer') push({ tipo: 'documento_por_vencer', severidad: 'media', fecha: d.vence, user_id: u.id, nombre: u.full_name, placa: u.placa,
        titulo: `${d.label} por vencer`, detalle: `Vence el ${d.vence}.` });
      else if (d.estado === 'sin_fecha') push({ tipo: 'documento_sin_fecha', severidad: 'baja', fecha: null, user_id: u.id, nombre: u.full_name, placa: u.placa,
        titulo: `${d.label}: sin fecha de vencimiento`, detalle: 'Registre la fecha en el perfil del mensajero para poder alertar.' });
    }
    if (!u.placa) push({ tipo: 'perfil_incompleto', severidad: 'baja', fecha: null, user_id: u.id, nombre: u.full_name, placa: null,
      titulo: 'Perfil sin placa', detalle: 'Asigne la motocicleta al mensajero.' });
  }

  // 4. Hallazgos con compromiso vencido
  const { rows: hv } = await q(`
    SELECT h.id, h.user_id, h.fecha_compromiso, h.descripcion, h.tipo, h.placa, u.full_name
    FROM hallazgos h JOIN users u ON u.id=h.user_id
    WHERE h.estado<>'Cerrado' AND h.fecha_compromiso < $1`, [now.date]);
  for (const h of hv) push({ tipo: 'hallazgo_vencido', severidad: h.tipo === 'Crítico' ? 'alta' : 'media', fecha: h.fecha_compromiso, user_id: h.user_id, nombre: h.full_name, placa: h.placa, hallazgo_id: h.id,
    titulo: `Hallazgo ${h.tipo.toLowerCase()} sin cerrar`, detalle: `Compromiso: ${h.fecha_compromiso}. ${h.descripcion}` });

  // 5. Reincidencia: 3+ días sin diligenciar en el rango
  const faltas = new Map();
  for (const a of out) if (a.tipo === 'sin_diligenciar') faltas.set(a.user_id, (faltas.get(a.user_id) || 0) + 1);
  for (const [uid, n] of faltas) if (n >= 3) {
    const u = users.find(x => x.id === uid);
    push({ tipo: 'reincidencia', severidad: 'alta', fecha: to, user_id: uid, nombre: u.full_name, placa: u.placa,
      titulo: 'Incumplimiento reiterado', detalle: `${n} días sin diligenciar entre ${from} y ${to}.` });
  }

  out.sort((a, b) => SEV[a.severidad] - SEV[b.severidad] || String(b.fecha || '').localeCompare(String(a.fecha || '')));
  const resumen = {};
  for (const a of out) resumen[a.tipo] = (resumen[a.tipo] || 0) + 1;
  return { rango: { from, to }, total: out.length, resumen, alertas: out };
}


/** Perfil de un mensajero: calendario, indicadores, documentos, inspecciones y hallazgos. */
async function messengerProfile(uid, fromIn, toIn) {
  const settings = await getSettings();
  const { from, to } = clampRange(fromIn, toIn);
  const now = T.bogota();
  const { rows: [u] } = await q(`
    SELECT id, username, full_name, documento, telefono, area, placa, marca, modelo, responsable,
           licencia_vence, soat_vence, tecno_vence, active, last_login_at, created_at,
           (created_at AT TIME ZONE 'America/Bogota')::date AS creado,
           to_char(created_at AT TIME ZONE 'America/Bogota','HH24:MI') AS creado_hhmm
    FROM users WHERE id=$1 AND role='mensajero' AND deleted_at IS NULL`, [uid]);
  if (!u) return null;
  const { rows: insp } = await q(`
    SELECT id, fecha, hora_local, tarde, resultado, tipo_hallazgo, fallas, hallazgo, placa, observaciones
    FROM inspections WHERE user_id=$1 AND fecha BETWEEN $2 AND $3 ORDER BY fecha DESC`, [uid, from, to]);
  const byDate = new Map(insp.map(i => [i.fecha, i]));
  const dias = [];
  const st = { esperados: 0, hechos: 0, a_tiempo: 0, tardios: 0, faltantes: 0, no_aptos: 0, observaciones: 0, aptos: 0 };
  for (const d of T.eachDay(from, to)) {
    const i = byDate.get(d);
    const expected = d <= now.date && d >= u.creado && !(d === u.creado && u.creado_hhmm > settings.hora_limite) && T.isWorkday(d, settings);
    const pend = d === now.date && now.hhmm <= settings.hora_limite;
    let estado;
    if (d > now.date) estado = 'futuro';
    else if (i) estado = i.tarde ? 'tarde' : 'ok';
    else if (!expected) estado = 'libre';
    else if (pend) estado = 'pendiente';
    else estado = 'falta';
    if (expected && !(pend && !i)) {
      st.esperados++;
      if (i) { st.hechos++; i.tarde ? st.tardios++ : st.a_tiempo++; } else st.faltantes++;
    }
    dias.push({ fecha: d, dow: T.dow(d), estado, resultado: i ? i.resultado : null, festivo: T.holidayName(d), inspection_id: i ? i.id : null });
  }
  const fallas = new Map();
  for (const i of insp) {
    if (i.resultado === 'No Apto') st.no_aptos++; else if (i.resultado === 'Apto') st.aptos++; else st.observaciones++;
    for (const f of i.fallas) fallas.set(f, (fallas.get(f) || 0) + 1);
  }
  const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null);
  const { rows: hallazgos } = await q(`
    SELECT id, fecha, placa, descripcion, tipo, accion_requerida, responsable, fecha_compromiso, estado
    FROM hallazgos WHERE user_id=$1 AND (estado<>'Cerrado' OR fecha BETWEEN $2 AND $3)
    ORDER BY (estado='Cerrado'), fecha DESC LIMIT 50`, [uid, from, to]);
  const { rows: [ult] } = await q(`SELECT max(fecha) AS f FROM inspections WHERE user_id=$1`, [uid]);
  delete u.creado_hhmm;
  return {
    rango: { from, to }, hoy: now, settings: { hora_limite: settings.hora_limite, empresa: settings.empresa },
    usuario: u, ultima_inspeccion: ult.f,
    documentos: docStatus(u, settings, now.date),
    stats: { ...st, cumplimiento: pct(st.hechos, st.esperados), puntualidad: pct(st.a_tiempo, st.hechos) },
    dias, inspecciones: insp, hallazgos,
    top_fallas: [...fallas.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => ({ key: k, label: labelOf(k), n })),
  };
}

/** Reporte general de un día. */
async function dailyReport(fechaIn) {
  const settings = await getSettings();
  const now = T.bogota();
  const fecha = T.isDate(fechaIn) && fechaIn <= now.date ? fechaIn : now.date;
  const workday = T.isWorkday(fecha, settings);
  const pend = fecha === now.date && now.hhmm <= settings.hora_limite;
  const users = (await activeMessengers()).filter(u => u.creado <= fecha);
  const { rows: insp } = await q(`
    SELECT i.id, i.user_id, i.hora_local, i.tarde, i.resultado, i.tipo_hallazgo, i.fallas, i.criticas, i.hallazgo, i.placa, i.full_name, i.observaciones
    FROM inspections i WHERE i.fecha=$1 ORDER BY i.hora_local`, [fecha]);
  const byUser = new Map(insp.map(i => [i.user_id, i]));
  const filas = users.map(u => {
    const i = byUser.get(u.id);
    byUser.delete(u.id);
    const estado = i ? (i.tarde ? 'Tarde' : 'A tiempo') : !workday ? 'No laboral' : pend ? 'Pendiente' : 'No diligenció';
    return { user_id: u.id, nombre: u.full_name, area: u.area, placa: i ? i.placa : u.placa, telefono: u.telefono, estado, inspeccion: i || null };
  });
  for (const i of byUser.values()) filas.push({ user_id: i.user_id, nombre: i.full_name, placa: i.placa, estado: i.tarde ? 'Tarde' : 'A tiempo', inspeccion: i, inactivo: true });
  filas.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  const { rows: hallazgos } = await q(`
    SELECT h.id, h.placa, h.descripcion, h.tipo, h.accion_requerida, h.responsable, h.fecha_compromiso, h.estado, u.full_name
    FROM hallazgos h JOIN users u ON u.id=h.user_id WHERE h.fecha=$1 ORDER BY h.tipo DESC, u.full_name`, [fecha]);
  const documentos = [];
  for (const u of users) for (const d of docStatus(u, settings, fecha))
    if (d.estado === 'vencido' || d.estado === 'por_vencer') documentos.push({ nombre: u.full_name, placa: u.placa, ...d });
  documentos.sort((a, b) => a.dias - b.dias);
  const count = e => filas.filter(f => f.estado === e).length;
  return {
    fecha, hoy: now, dia_laboral: workday, festivo: T.holidayName(fecha), settings: { hora_limite: settings.hora_limite, empresa: settings.empresa },
    resumen: {
      activos: users.length, diligenciados: insp.length, a_tiempo: count('A tiempo'), tardios: count('Tarde'),
      no_diligenciaron: count('No diligenció'), pendientes: count('Pendiente'),
      aptos: insp.filter(i => i.resultado === 'Apto').length,
      observaciones: insp.filter(i => i.resultado === 'Apto con Observaciones').length,
      no_aptos: insp.filter(i => i.resultado === 'No Apto').length,
    },
    filas, hallazgos, documentos,
  };
}

module.exports = { dashboard, alerts, docStatus, clampRange, messengerProfile, dailyReport, DOCS };
