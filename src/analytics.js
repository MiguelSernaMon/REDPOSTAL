'use strict';
// KPIs, alertas y reportes. Todo se calcula en hora de Colombia y filtrado por sede.
// `sedes` = arreglo de ids de sede permitidos, o null para todas.
const { q, getSettings } = require('./db');
const T = require('./time');
const { CHECKS, DOC_KEYS, labelOf } = require('./checks');
const { placaActualSql, docsFor, asignacionesVigentes } = require('./motos');


/** Agrega "AND col = ANY($n)" si hay filtro de sedes. */
function sedeSql(col, sedes, params) {
  if (!sedes) return '';
  params.push(sedes);
  return ` AND ${col} = ANY($${params.length}::int[])`;
}

/** Hora límite efectiva: la de la sede o la general. */
const limitOf = (u, settings) => u.sede_limite || settings.hora_limite;

async function activeMessengers(sedes, settings) {
  const params = [T.today()];
  const { rows } = await q(`
    SELECT u.id, u.username, u.full_name, u.telefono, u.area, ${placaActualSql('u', '$1::date')} AS placa, u.responsable,
           u.licencia_vence, u.sede_id, u.foto_id, s.nombre AS sede, s.hora_limite AS sede_limite,
           (u.created_at AT TIME ZONE 'America/Bogota')::date AS creado,
           to_char(u.created_at AT TIME ZONE 'America/Bogota','HH24:MI') AS creado_hhmm
    FROM users u LEFT JOIN sedes s ON s.id=u.sede_id
    WHERE u.role='mensajero' AND u.active AND u.deleted_at IS NULL${sedeSql('u.sede_id', sedes, params)}
    ORDER BY u.full_name`, params);
  for (const u of rows) u.hora_limite = limitOf(u, settings);
  return rows;
}

/** Recorre los días esperados por mensajero. cb(user, fecha, estado) con estado 'esperado' | 'pendiente' (hoy antes de su hora límite) */
function forEachExpected(users, from, to, settings, cb) {
  const now = T.bogota();
  const end = to < now.date ? to : now.date;
  for (const d of T.eachDay(from, end)) {
    if (!T.isWorkday(d, settings)) continue;
    for (const u of users) {
      if (d < u.creado) continue;
      if (d === u.creado && u.creado_hhmm > u.hora_limite) continue; // creado después de la hora límite
      cb(u, d, d === now.date && now.hhmm <= u.hora_limite ? 'pendiente' : 'esperado');
    }
  }
}

/** Etiqueta legible de un documento: "SOAT · ABC12D". */
const docLabel = d => d.placa ? `${d.label} · ${d.placa}` : d.label;

function clampRange(from, to) {
  const t = T.today();
  if (!T.isDate(to)) to = t;
  if (!T.isDate(from)) from = T.addDays(to, -29);
  if (from > to) [from, to] = [to, from];
  // Máximo 1 año por consulta
  if (T.addDays(from, 366) < to) from = T.addDays(to, -366);
  return { from, to };
}

const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null);


const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const diaSemana = d => new Date(d + 'T12:00:00Z').getUTCDay();
const diaNombre = d => DIAS[diaSemana(d)];
const lunesDe = d => T.addDays(d, -((diaSemana(d) + 6) % 7));
const SEMANAS_DESDE = 62; // más de 62 días: la tendencia se agrupa por semana

/** Qué requiere acción hoy: tardías sin revisar, no aptas con hallazgo abierto, liquidaciones enviadas sin aprobar. */
async function accionesHoy(sedes, now) {
  const p = [now.date];
  const sf = sedeSql('i.sede_id', sedes, p);
  const { rows: tardias } = await q(`SELECT i.id, i.user_id, i.full_name, i.placa, i.hora_local FROM inspections i
    WHERE i.fecha=$1 AND i.tarde AND i.revisada_at IS NULL${sf} ORDER BY i.hora_local`, p);
  const { rows: noAptas } = await q(`SELECT i.id, i.user_id, i.full_name, i.placa, i.hora_local FROM inspections i
    WHERE i.fecha=$1 AND i.resultado='No Apto'${sf}
      AND EXISTS (SELECT 1 FROM hallazgos h WHERE h.inspection_id=i.id AND h.estado<>'Cerrado')
    ORDER BY i.hora_local`, p);
  const p2 = [];
  const sf2 = sedeSql('l.sede_id', sedes, p2);
  const { rows: [lq] } = await q(`SELECT count(*)::int AS n, to_char(min(l.fecha),'YYYY-MM-DD') AS desde
    FROM liquidaciones l WHERE l.estado='ENVIADA'${sf2}`, p2);
  return { tardias, no_aptas: noAptas, liq_por_revisar: lq.n, liq_desde: lq.desde };
}

/** Paquetes, efectivo y cumplimiento de un día frente al mismo día de la semana anterior. */
async function ventasDia(fecha, sedes) {
  const p = [fecha];
  const sf = sedeSql('l.sede_id', sedes, p);
  const { rows: [r] } = await q(`SELECT count(*)::int AS n,
      count(*) FILTER (WHERE l.estado IN ('EN_DILIGENCIAMIENTO','ENVIADA','OBSERVADA'))::int AS abiertas,
      coalesce(sum((l.resultado->>'gestionadosTotales')::numeric),0) AS paquetes,
      coalesce(sum((l.resultado->>'efectivoNeto')::numeric) FILTER (WHERE l.estado='APROBADA'),0) AS aprobado,
      coalesce(sum((l.resultado->>'efectivoNeto')::numeric) FILTER (WHERE l.estado<>'APROBADA'),0) AS sin_aprobar
    FROM liquidaciones l WHERE l.fecha=$1 AND l.estado<>'ANULADA' AND l.resultado IS NOT NULL${sf}`, p);
  const aprobado = Number(r.aprobado), sinAprobar = Number(r.sin_aprobar);
  return { n: r.n, abiertas: r.abiertas, paquetes: Number(r.paquetes), aprobado, sin_aprobar: sinAprobar, efectivo: aprobado + sinAprobar };
}

/** Cumplimiento de diligenciamiento entre dos fechas (ambas incluidas). */
async function cumplimientoRango(from, to, sedes, settings, users) {
  if (!from || !to || from > to) return null;
  const p = [from, to];
  const { rows } = await q(`SELECT user_id, fecha FROM inspections i WHERE i.fecha BETWEEN $1 AND $2${sedeSql('i.sede_id', sedes, p)}`, p);
  const keys = new Set(rows.map(r => `${r.user_id}|${r.fecha}`));
  let esperados = 0, hechos = 0;
  forEachExpected(users, from, to, settings, (u, d, estado) => {
    const k = `${u.id}|${d}`;
    if (estado === 'pendiente' && !keys.has(k)) return; // aún tiene tiempo
    esperados++; if (keys.has(k)) hechos++;
  });
  return { esperados, hechos, cumplimiento: pct(hechos, esperados) };
}

/** Comparativos de hoy. Si hoy sigue abierto (hay liquidaciones sin aprobar), no se compara un día parcial con uno completo. */
async function comparativos(users, sedes, settings, now) {
  const hoyV = await ventasDia(now.date, sedes);
  const refFecha = T.addDays(now.date, -7);
  const refV = await ventasDia(refFecha, sedes);
  const parcial = hoyV.abiertas > 0;
  const base = { fecha_ref: refFecha, dia_ref: diaNombre(refFecha), parcial, sin_dato: !refV.n || !hoyV.n };
  const paquetes = { ...base, hoy: hoyV.paquetes, ref: refV.paquetes };
  const efectivo = { ...base, hoy: hoyV.efectivo, ref: refV.efectivo, aprobado: hoyV.aprobado, sin_aprobar: hoyV.sin_aprobar, ref_aprobado: refV.aprobado };
  // Cumplimiento de lunes a hoy; con el día abierto, de lunes a ayer en ambos tramos
  const hasta = parcial ? T.addDays(now.date, -1) : now.date;
  const desde = lunesDe(now.date);
  const actual = await cumplimientoRango(desde, hasta, sedes, settings, users);
  const previo = await cumplimientoRango(T.addDays(desde, -7), T.addDays(hasta, -7), sedes, settings, users);
  const cumplimiento = { desde, hasta, parcial, hoy: actual && actual.cumplimiento, ref: previo && previo.cumplimiento,
    esperados: actual && actual.esperados, hechos: actual && actual.hechos, sin_dato: !actual || !actual.esperados || !previo || !previo.esperados };
  const pl = [];
  const { rows: [ls] } = await q(`SELECT count(*)::int AS n FROM sedes s WHERE s.liquidacion_activa AND s.active${sedeSql('s.id', sedes, pl)}`, pl);
  return { paquetes, efectivo, cumplimiento, hay_liquidacion: ls.n > 0 };
}

/** Semanas (lunes) cuando el periodo es largo; el resto de días tal cual. */
function serieAgrupada(dias) {
  if (dias.length <= SEMANAS_DESDE) return dias;
  const porSemana = new Map();
  for (const d of dias) {
    const k = lunesDe(d.fecha);
    if (!porSemana.has(k)) porSemana.set(k, { fecha: k, hasta: d.fecha, semana: true, laboral: false, esperados: 0, hechos: 0, tardios: 0, no_aptos: 0 });
    const w = porSemana.get(k);
    w.hasta = d.fecha; w.laboral = w.laboral || d.laboral;
    for (const f of ['esperados', 'hechos', 'tardios', 'no_aptos']) w[f] += d[f];
  }
  return [...porSemana.values()];
}

async function dashboard(fromIn, toIn, sedes) {
  const settings = await getSettings();
  const { from, to } = clampRange(fromIn, toIn);
  const now = T.bogota();
  const users = await activeMessengers(sedes, settings);
  const userIds = new Set(users.map(u => u.id));

  const p1 = [from, to];
  const { rows: insp } = await q(`
    SELECT i.id, i.user_id, i.fecha, i.hora_local, i.tarde, i.resultado, i.fallas, i.full_name, i.placa, i.sede_id
    FROM inspections i WHERE i.fecha BETWEEN $1 AND $2${sedeSql('i.sede_id', sedes, p1)}`, p1);
  const byKey = new Map(insp.map(i => [`${i.user_id}|${i.fecha}`, i]));

  // --- Hoy ---
  const p2 = [now.date];
  const todayInsp = (await q(`SELECT user_id, hora_local, tarde, resultado, placa, full_name FROM inspections i WHERE fecha=$1${sedeSql('i.sede_id', sedes, p2)}`, p2)).rows;
  const todayMap = new Map(todayInsp.map(i => [i.user_id, i]));
  const workToday = T.isWorkday(now.date, settings);
  const pendientes = workToday
    ? users.filter(u => !todayMap.has(u.id) && u.creado <= now.date)
        .map(u => ({ id: u.id, nombre: u.full_name, placa: u.placa, telefono: u.telefono, sede: u.sede, hora_limite: u.hora_limite, vencido: now.hhmm > u.hora_limite }))
    : [];
  const hoy = {
    fecha: now.date,
    hora: now.hhmm,
    hora_limite: settings.hora_limite,
    limites: [...new Set(users.map(u => u.hora_limite))].sort(),
    dia_laboral: workToday,
    festivo: T.holidayName(now.date),
    activos: users.length,
    diligenciados: todayInsp.filter(i => userIds.has(i.user_id)).length,
    tardios: todayInsp.filter(i => i.tarde).length,
    no_aptos: todayInsp.filter(i => i.resultado === 'No Apto').map(i => ({ nombre: i.full_name, placa: i.placa, hora: i.hora_local })),
    con_observaciones: todayInsp.filter(i => i.resultado === 'Apto con Observaciones').length,
    pendientes,
    vencidos: pendientes.filter(p => p.vencido).length,
  };

  hoy.acciones = await accionesHoy(sedes, now);

  // --- Periodo ---
  const daily = new Map();
  const rank = new Map(users.map(u => [u.id, { id: u.id, nombre: u.full_name, placa: u.placa, sede: u.sede, esperados: 0, hechos: 0, faltantes: 0, tardios: 0, no_aptos: 0, observaciones: 0 }]));
  const bySede = new Map();
  const sedeRow = u => {
    if (!bySede.has(u.sede_id)) bySede.set(u.sede_id, { id: u.sede_id, nombre: u.sede || 'Sin sede', mensajeros: 0, esperados: 0, hechos: 0, tardios: 0, no_aptos: 0 });
    return bySede.get(u.sede_id);
  };
  for (const u of users) sedeRow(u).mensajeros++;
  // Un registro por día del rango (también los no laborales), para que la tendencia los distinga
  const diaFin = to < now.date ? to : now.date;
  if (from <= diaFin) for (const d of T.eachDay(from, diaFin)) {
    daily.set(d, { fecha: d, laboral: T.isWorkday(d, settings), festivo: T.holidayName(d), esperados: 0, hechos: 0, tardios: 0, no_aptos: 0 });
  }
  let esperados = 0, hechos = 0, aTiempo = 0;
  forEachExpected(users, from, to, settings, (u, d, estado) => {
    if (estado === 'pendiente' && !byKey.has(`${u.id}|${d}`)) return; // aún tiene tiempo
    const day = daily.get(d) || { fecha: d, esperados: 0, hechos: 0, tardios: 0 };
    const r = rank.get(u.id), sr = sedeRow(u);
    day.esperados++; esperados++; r.esperados++; sr.esperados++;
    const i = byKey.get(`${u.id}|${d}`);
    if (i) {
      day.hechos++; hechos++; r.hechos++; sr.hechos++;
      if (i.tarde) { day.tardios++; r.tardios++; sr.tardios++; } else aTiempo++;
    } else r.faltantes++;
    daily.set(d, day);
  });
  const resultados = { 'Apto': 0, 'Apto con Observaciones': 0, 'No Apto': 0 };
  const fallas = new Map();
  for (const i of insp) {
    const dd = daily.get(i.fecha); if (dd && i.resultado === 'No Apto') dd.no_aptos++;
    resultados[i.resultado] = (resultados[i.resultado] || 0) + 1;
    const r = rank.get(i.user_id);
    if (r) { if (i.resultado === 'No Apto') r.no_aptos++; if (i.resultado === 'Apto con Observaciones') r.observaciones++; }
    if (i.resultado === 'No Apto' && bySede.has(i.sede_id)) bySede.get(i.sede_id).no_aptos++;
    for (const f of i.fallas) fallas.set(f, (fallas.get(f) || 0) + 1);
  }

  const p3 = [now.date, from, to];
  const { rows: [h] } = await q(`
    SELECT count(*) FILTER (WHERE estado='Abierto') AS abiertos,
           count(*) FILTER (WHERE estado='En proceso') AS en_proceso,
           count(*) FILTER (WHERE estado='Cerrado' AND fecha BETWEEN $2 AND $3) AS cerrados_periodo,
           count(*) FILTER (WHERE estado<>'Cerrado' AND fecha_compromiso < $1) AS vencidos,
           count(*) FILTER (WHERE estado<>'Cerrado' AND tipo='Crítico') AS criticos_abiertos,
           round(avg(EXTRACT(EPOCH FROM (cerrado_at - created_at))/86400) FILTER (WHERE estado='Cerrado' AND fecha BETWEEN $2 AND $3)::numeric, 1) AS dias_cierre
    FROM hallazgos h WHERE true${sedeSql('h.sede_id', sedes, p3)}`, p3);

  const docs = { vencidos: 0, por_vencer: 0, sin_fecha: 0 };
  const DOC_KEY = { vencido: 'vencidos', por_vencer: 'por_vencer', sin_fecha: 'sin_fecha' };
  const { docsBy } = await docsFor(users, settings, now.date);
  const seen = new Set();
  for (const u of users) for (const d of docsBy.get(u.id)) {
    const key = d.moto_id ? `m${d.moto_id}|${d.tipo}` : `u${u.id}|${d.tipo}`;
    if (seen.has(key)) continue; seen.add(key);
    if (DOC_KEY[d.estado]) docs[DOC_KEY[d.estado]]++;
  }

  return {
    rango: { from, to },
    comparativos: await comparativos(users, sedes, settings, now),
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
    serie: serieAgrupada([...daily.values()].sort((a, b) => a.fecha.localeCompare(b.fecha))),
    top_fallas: [...fallas.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)
      .map(([k, n]) => ({ key: k, label: labelOf(k), n, critico: !!(CHECKS.find(c => c.key === k) || {}).critical })),
    ranking: [...rank.values()]
      .map(r => ({ ...r, cumplimiento: pct(r.hechos, r.esperados) }))
      .sort((a, b) => b.faltantes - a.faltantes || b.tardios - a.tardios || b.no_aptos - a.no_aptos || a.nombre.localeCompare(b.nombre)),
    sedes: [...bySede.values()].map(s => ({ ...s, cumplimiento: pct(s.hechos, s.esperados), a_tiempo: pct(s.hechos - s.tardios, s.hechos) }))
      .sort((a, b) => (a.cumplimiento ?? 101) - (b.cumplimiento ?? 101) || a.nombre.localeCompare(b.nombre)),
  };
}

const SEV = { alta: 0, media: 1, baja: 2 };

async function alerts(fromIn, toIn, sedes) {
  const settings = await getSettings();
  const { from, to } = clampRange(fromIn, toIn);
  const now = T.bogota();
  const users = await activeMessengers(sedes, settings);
  const out = [];
  const push = a => out.push(a);

  const p1 = [from, to, settings.hora_limite];
  const { rows: insp } = await q(`
    SELECT i.id, i.user_id, i.fecha, i.hora_local, i.tarde, i.resultado, i.checks, i.criticas, i.fallas, i.full_name, i.placa, s.nombre AS sede,
           COALESCE(s.hora_limite, $3) AS limite
    FROM inspections i LEFT JOIN sedes s ON s.id=i.sede_id WHERE i.fecha BETWEEN $1 AND $2${sedeSql('i.sede_id', sedes, p1)}`, p1);
  const done = new Set(insp.map(i => `${i.user_id}|${i.fecha}`));

  // 1. Sin diligenciar
  forEachExpected(users, from, to, settings, (u, d, estado) => {
    if (estado !== 'esperado' || done.has(`${u.id}|${d}`)) return;
    push({ tipo: 'sin_diligenciar', severidad: 'media', fecha: d, user_id: u.id, nombre: u.full_name, placa: u.placa, sede: u.sede,
      titulo: 'No diligenció la inspección', detalle: `Sin inspección preoperacional el ${d} (límite ${u.hora_limite}).` });
  });

  // 2. Por inspección
  for (const i of insp) {
    const base = { fecha: i.fecha, user_id: i.user_id, nombre: i.full_name, placa: i.placa, sede: i.sede, inspection_id: i.id };
    if (i.tarde) push({ ...base, tipo: 'tardio', severidad: 'baja',
      titulo: 'Diligenciamiento tardío', detalle: `Enviada a las ${i.hora_local}; límite ${i.limite}.` });
    if (i.resultado === 'No Apto') push({ ...base, tipo: 'no_apto', severidad: 'alta',
      titulo: 'Motocicleta NO APTA', detalle: i.criticas.length ? `Fallas críticas: ${i.criticas.map(labelOf).join(', ')}.` : 'Hallazgo clasificado como crítico.' });
    const docFails = DOC_KEYS.filter(k => i.checks[k] === 'No Cumple');
    if (docFails.length) push({ ...base, tipo: 'documento_reportado', severidad: 'alta',
      titulo: 'Documentación reportada como no vigente', detalle: `${docFails.map(labelOf).join(', ')} marcado "No Cumple".` });
  }

  // 3. Documentos legales: licencia (persona) y SOAT/tecnomecánica (cada moto, una sola alerta por moto)
  const { docsBy, motosBy } = await docsFor(users, settings, now.date);
  const motoDocs = new Map();
  for (const u of users) {
    const base = { user_id: u.id, nombre: u.full_name, placa: u.placa, sede: u.sede };
    for (const d of docsBy.get(u.id)) {
      if (d.moto_id) {
        const key = `${d.moto_id}|${d.tipo}`;
        if (motoDocs.has(key)) { motoDocs.get(key).nombres.push(u.full_name); continue; }
        motoDocs.set(key, { d, base: { ...base, placa: d.placa, moto_id: d.moto_id }, nombres: [u.full_name] });
        continue;
      }
      pushDoc(d, base, 'Actualice la fecha en el perfil del mensajero para poder alertar.');
    }
    if (!(motosBy.get(u.id) || []).length) push({ ...base, tipo: 'perfil_incompleto', severidad: 'baja', fecha: null, placa: null,
      titulo: 'Mensajero sin moto asignada', detalle: 'Asígnele una moto en su perfil o en la pestaña Motos.' });
  }
  for (const { d, base, nombres } of motoDocs.values()) pushDoc(d, { ...base, nombre: nombres.join(', ') }, 'Registre la fecha en la ficha de la moto para poder alertar.');
  function pushDoc(d, base, sinFecha) {
    const label = docLabel(d);
    if (d.estado === 'vencido') push({ ...base, tipo: 'documento_vencido', severidad: 'alta', fecha: d.vence,
      titulo: `${label} vencido(a)`, detalle: `Venció el ${d.vence}. No debe operar hasta renovarlo.` });
    else if (d.estado === 'por_vencer') push({ ...base, tipo: 'documento_por_vencer', severidad: 'media', fecha: d.vence,
      titulo: `${label} por vencer`, detalle: `Vence el ${d.vence}.` });
    else if (d.estado === 'sin_fecha') push({ ...base, tipo: 'documento_sin_fecha', severidad: 'baja', fecha: null,
      titulo: `${label}: sin fecha de vencimiento`, detalle: sinFecha });
  }

  // 3b. Motos registradas por mensajeros (alquiladas/prestadas) que el admin no ha revisado
  const p3 = [];
  const { rows: nuevas } = await q(`
    SELECT m.id, m.placa, m.propiedad, m.created_at::date AS fecha, s.nombre AS sede,
      (SELECT i.full_name FROM inspections i WHERE i.moto_id=m.id ORDER BY i.id DESC LIMIT 1) AS nombre,
      (SELECT i.user_id FROM inspections i WHERE i.moto_id=m.id ORDER BY i.id DESC LIMIT 1) AS user_id
    FROM motos m LEFT JOIN sedes s ON s.id=m.sede_id WHERE m.por_revisar AND m.active${sedeSql('m.sede_id', sedes, p3)}`, p3);
  for (const m of nuevas) push({ tipo: 'moto_por_revisar', severidad: 'media', fecha: m.fecha, user_id: m.user_id, nombre: m.nombre || '—', placa: m.placa, sede: m.sede, moto_id: m.id,
    titulo: `Moto ${m.propiedad === 'alquilada' ? 'alquilada' : 'nueva'} sin revisar`, detalle: 'Un mensajero la registró al hacer la inspección. Complete sus datos, SOAT y tecnomecánica.' });

  // 4. Hallazgos con compromiso vencido
  const p2 = [now.date];
  const { rows: hv } = await q(`
    SELECT h.id, h.user_id, h.fecha_compromiso, h.descripcion, h.tipo, h.placa, u.full_name, s.nombre AS sede
    FROM hallazgos h JOIN users u ON u.id=h.user_id LEFT JOIN sedes s ON s.id=h.sede_id
    WHERE h.estado<>'Cerrado' AND h.fecha_compromiso < $1${sedeSql('h.sede_id', sedes, p2)}`, p2);
  for (const h of hv) push({ tipo: 'hallazgo_vencido', severidad: h.tipo === 'Crítico' ? 'alta' : 'media', fecha: h.fecha_compromiso, user_id: h.user_id, nombre: h.full_name, placa: h.placa, sede: h.sede, hallazgo_id: h.id,
    titulo: `Hallazgo ${h.tipo.toLowerCase()} sin cerrar`, detalle: `Compromiso: ${h.fecha_compromiso}. ${h.descripcion}` });

  // 5. Reincidencia: 3+ días sin diligenciar en el rango
  const faltas = new Map();
  for (const a of out) if (a.tipo === 'sin_diligenciar') faltas.set(a.user_id, (faltas.get(a.user_id) || 0) + 1);
  for (const [uid, n] of faltas) if (n >= 3) {
    const u = users.find(x => x.id === uid);
    push({ tipo: 'reincidencia', severidad: 'alta', fecha: to, user_id: uid, nombre: u.full_name, placa: u.placa, sede: u.sede,
      titulo: 'Incumplimiento reiterado', detalle: `${n} días sin diligenciar entre ${from} y ${to}.` });
  }

  out.sort((a, b) => SEV[a.severidad] - SEV[b.severidad] || String(b.fecha || '').localeCompare(String(a.fecha || '')));
  const resumen = {};
  for (const a of out) resumen[a.tipo] = (resumen[a.tipo] || 0) + 1;
  return { rango: { from, to }, total: out.length, resumen, alertas: out };
}

/** Perfil de un mensajero: calendario, indicadores, documentos, inspecciones y hallazgos. */
async function messengerProfile(uid, fromIn, toIn, sedes) {
  const settings = await getSettings();
  const { from, to } = clampRange(fromIn, toIn);
  const now = T.bogota();
  const p0 = [uid];
  const { rows: [u] } = await q(`
    SELECT u.id, u.username, u.full_name, u.documento, u.telefono, u.area, u.responsable, u.foto_id,
           u.licencia_vence, u.active, u.last_login_at, u.created_at,
           u.sede_id, s.nombre AS sede, s.hora_limite AS sede_limite, s.ciudad AS sede_ciudad,
           (u.created_at AT TIME ZONE 'America/Bogota')::date AS creado,
           to_char(u.created_at AT TIME ZONE 'America/Bogota','HH24:MI') AS creado_hhmm
    FROM users u LEFT JOIN sedes s ON s.id=u.sede_id
    WHERE u.id=$1 AND u.role='mensajero' AND u.deleted_at IS NULL${sedeSql('u.sede_id', sedes, p0)}`, p0);
  if (!u) return null;
  const limite = limitOf(u, settings);
  const { rows: insp } = await q(`
    SELECT id, fecha, hora_local, tarde, resultado, tipo_hallazgo, fallas, hallazgo, placa, observaciones, moto_origen, foto_moto_id, foto_selfie_id
    FROM inspections WHERE user_id=$1 AND fecha BETWEEN $2 AND $3 ORDER BY fecha DESC`, [uid, from, to]);
  const byDate = new Map(insp.map(i => [i.fecha, i]));
  const dias = [];
  const st = { esperados: 0, hechos: 0, a_tiempo: 0, tardios: 0, faltantes: 0, no_aptos: 0, observaciones: 0, aptos: 0 };
  for (const d of T.eachDay(from, to)) {
    const i = byDate.get(d);
    const expected = d <= now.date && d >= u.creado && !(d === u.creado && u.creado_hhmm > limite) && T.isWorkday(d, settings);
    const pend = d === now.date && now.hhmm <= limite;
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
  const { rows: hallazgos } = await q(`
    SELECT id, fecha, placa, descripcion, tipo, accion_requerida, responsable, fecha_compromiso, estado
    FROM hallazgos WHERE user_id=$1 AND (estado<>'Cerrado' OR fecha BETWEEN $2 AND $3)
    ORDER BY (estado='Cerrado'), fecha DESC LIMIT 50`, [uid, from, to]);
  const { rows: [ult] } = await q(`SELECT max(fecha) AS f FROM inspections WHERE user_id=$1`, [uid]);
  delete u.creado_hhmm;
  const { docsBy } = await docsFor([u], settings, now.date);
  // Todas las asignaciones vigentes o futuras (las vencidas de los últimos 30 días también, para historial)
  const { rows: motos } = await q(`
    SELECT a.id AS asignacion_id, a.tipo, a.desde, a.hasta, a.principal, a.notas AS asignacion_notas,
           m.id, m.placa, m.marca, m.modelo, m.color, m.propiedad, m.propietario, m.soat_vence, m.tecno_vence, m.foto_id, m.por_revisar, m.active,
           (SELECT max(i.fecha) FROM inspections i WHERE i.moto_id=m.id AND i.user_id=$1) AS ultima_inspeccion
    FROM asignaciones a JOIN motos m ON m.id=a.moto_id
    WHERE a.user_id=$1 AND (a.hasta IS NULL OR a.hasta >= $2::date - 30)
    ORDER BY (a.hasta IS NOT NULL AND a.hasta < $2) , a.principal DESC, (a.tipo='temporal') DESC, a.desde NULLS FIRST, a.id`, [uid, now.date]);
  for (const m of motos) {
    m.vigente = (!m.desde || m.desde <= now.date) && (!m.hasta || m.hasta >= now.date);
    m.futura = !!(m.desde && m.desde > now.date);
  }
  const mv = motos.find(m => m.vigente) || {};
  u.placa = mv.placa || null; u.marca = mv.marca || null; u.modelo = mv.modelo || null;
  return {
    rango: { from, to }, hoy: now, settings: { hora_limite: limite, empresa: settings.empresa },
    usuario: u, ultima_inspeccion: ult.f, motos,
    documentos: docsBy.get(u.id),
    stats: { ...st, cumplimiento: pct(st.hechos, st.esperados), puntualidad: pct(st.a_tiempo, st.hechos) },
    dias, inspecciones: insp, hallazgos,
    top_fallas: [...fallas.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => ({ key: k, label: labelOf(k), n })),
  };
}

/** Reporte general de un día. */
async function dailyReport(fechaIn, sedes) {
  const settings = await getSettings();
  const now = T.bogota();
  const fecha = T.isDate(fechaIn) && fechaIn <= now.date ? fechaIn : now.date;
  const workday = T.isWorkday(fecha, settings);
  const users = (await activeMessengers(sedes, settings)).filter(u => u.creado <= fecha);
  const p1 = [fecha];
  const { rows: insp } = await q(`
    SELECT i.id, i.user_id, i.hora_local, i.tarde, i.resultado, i.tipo_hallazgo, i.fallas, i.criticas, i.hallazgo, i.placa, i.full_name, i.observaciones, s.nombre AS sede
    FROM inspections i LEFT JOIN sedes s ON s.id=i.sede_id WHERE i.fecha=$1${sedeSql('i.sede_id', sedes, p1)} ORDER BY i.hora_local`, p1);
  const byUser = new Map(insp.map(i => [i.user_id, i]));
  const filas = users.map(u => {
    const i = byUser.get(u.id);
    byUser.delete(u.id);
    const pend = fecha === now.date && now.hhmm <= u.hora_limite;
    const estado = i ? (i.tarde ? 'Tarde' : 'A tiempo') : !workday ? 'No laboral' : pend ? 'Pendiente' : 'No diligenció';
    return { user_id: u.id, nombre: u.full_name, area: u.area, sede: u.sede, placa: i ? i.placa : u.placa, telefono: u.telefono, estado, inspeccion: i || null };
  });
  for (const i of byUser.values()) filas.push({ user_id: i.user_id, nombre: i.full_name, sede: i.sede, placa: i.placa, estado: i.tarde ? 'Tarde' : 'A tiempo', inspeccion: i, inactivo: true });
  filas.sort((a, b) => String(a.sede || '').localeCompare(String(b.sede || ''), 'es') || a.nombre.localeCompare(b.nombre, 'es'));
  const p2 = [fecha];
  const { rows: hallazgos } = await q(`
    SELECT h.id, h.placa, h.descripcion, h.tipo, h.accion_requerida, h.responsable, h.fecha_compromiso, h.estado, u.full_name
    FROM hallazgos h JOIN users u ON u.id=h.user_id WHERE h.fecha=$1${sedeSql('h.sede_id', sedes, p2)} ORDER BY h.tipo DESC, u.full_name`, p2);
  const documentos = [];
  const { docsBy } = await docsFor(users, settings, fecha);
  const seenDoc = new Set();
  for (const u of users) for (const d of docsBy.get(u.id)) {
    const key = d.moto_id ? `m${d.moto_id}|${d.tipo}` : `u${u.id}|${d.tipo}`;
    if (seenDoc.has(key) || (d.estado !== 'vencido' && d.estado !== 'por_vencer')) continue;
    seenDoc.add(key);
    documentos.push({ nombre: u.full_name, ...d, placa: d.placa || u.placa });
  }
  documentos.sort((a, b) => a.dias - b.dias);
  const count = e => filas.filter(f => f.estado === e).length;
  const limites = [...new Set(users.map(u => u.hora_limite))].sort();
  return {
    fecha, hoy: now, dia_laboral: workday, festivo: T.holidayName(fecha),
    settings: { hora_limite: limites.length === 1 ? limites[0] : settings.hora_limite, limites, empresa: settings.empresa },
    resumen: {
      activos: users.length, diligenciados: insp.length, a_tiempo: count('A tiempo'), tardios: count('Tarde'),
      no_diligenciaron: count('No diligenció'), pendientes: count('Pendiente'),
      aptos: insp.filter(i => i.resultado === 'Apto').length,
      observaciones: insp.filter(i => i.resultado === 'Apto con Observaciones').length,
      no_aptos: insp.filter(i => i.resultado === 'No Apto').length,
    },
    multisede: new Set(filas.map(f => f.sede)).size > 1,
    filas, hallazgos, documentos,
  };
}

module.exports = { dashboard, alerts, clampRange, messengerProfile, dailyReport, sedeSql, limitOf, docLabel };
