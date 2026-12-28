'use strict';
// Excel de liquidación: hoja de liquidaciones (una fila por línea, columnas por operador), transferencias y resumen.
const ExcelJS = require('exceljs');
const { q } = require('../db');
const { sedeSql } = require('../analytics');
const { ESQUEMAS } = require('./engine');

const HEAD = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3A5F' } };
const SUB = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDCE6F1' } };
const MONEY = '"$"#,##0;[Red]-"$"#,##0';
const ESTADO = { EN_DILIGENCIAMIENTO: 'Sin enviar', ENVIADA: 'Enviada', OBSERVADA: 'Devuelta', APROBADA: 'Aprobada', ANULADA: 'Anulada' };
const SEM_FILL = { ROJA: 'FFFFC7CE', AMARILLA: 'FFFFEB9C', LIMPIA: 'FFC6EFCE' };
const asDate = v => (v ? new Date(v + 'T00:00:00Z') : null);

function header(row) {
  row.eachCell(c => { c.fill = HEAD; c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true }; });
  row.height = 40;
}

async function datos(from, to, sedes) {
  const p = [from, to];
  const { rows: liqs } = await q(`
    SELECT l.*, u.full_name, u.username, s.nombre AS sede, ap.full_name AS aprobo
    FROM liquidaciones l JOIN users u ON u.id=l.user_id LEFT JOIN sedes s ON s.id=l.sede_id LEFT JOIN users ap ON ap.id=l.aprobada_por
    WHERE l.fecha BETWEEN $1 AND $2 AND l.estado<>'ANULADA'${sedeSql('l.sede_id', sedes, p)}
    ORDER BY l.fecha, s.nombre, u.full_name, l.linea`, p);
  const ids = liqs.map(l => l.id);
  const [{ rows: ops }, { rows: lineas }, { rows: trans }, { rows: ver }, { rows: vx }] = await Promise.all([
    q(`SELECT * FROM liq_operadores WHERE active OR id IN (SELECT operador_id FROM liq_lineas WHERE liquidacion_id = ANY($1::bigint[])) ORDER BY orden, id`, [ids]),
    q(`SELECT * FROM liq_lineas WHERE liquidacion_id = ANY($1::bigint[])`, [ids]),
    q(`SELECT t.*, o.nombre AS operador FROM liq_transferencias t JOIN liq_operadores o ON o.id=t.operador_id WHERE liquidacion_id = ANY($1::bigint[]) ORDER BY t.id`, [ids]),
    q(`SELECT operador_id, liquidacion_id, count(*)::int AS n FROM liq_veredas WHERE liquidacion_id = ANY($1::bigint[]) GROUP BY 1,2`, [ids]),
    q(`SELECT v.liquidacion_id, v.valor, c.id AS campo_id, c.nombre, c.tipo, c.orden FROM liq_valores_extra v JOIN liq_campos_extra c ON c.id=v.campo_id WHERE v.liquidacion_id = ANY($1::bigint[])`, [ids]),
  ]);
  const extras = [...new Map(vx.sort((a, b) => a.orden - b.orden || a.campo_id - b.campo_id).map(x => [x.campo_id, { id: x.campo_id, nombre: x.nombre, tipo: x.tipo }])).values()];
  return { liqs, ops, lineas, trans, ver, vx, extras };
}

function hojaLiquidaciones(wb, { liqs, ops, lineas, trans, ver, vx = [], extras = [] }) {
  const ws = wb.addWorksheet('Liquidaciones', { views: [{ state: 'frozen', xSplit: 4, ySplit: 2 }] });
  const fijas = [['Fecha', 11], ['Sede', 16], ['Mensajero', 28], ['Línea', 6], ['Esquema', 16], ['Zona', 18], ['Mínimo', 8]];
  const porOp = o => [
    ['Planilla', 9], ...(o.maneja_desglose ? [['Devol.', 8], ['Dobles', 8], ['Dejados', 8]] : []), ['Gestion.', 9],
    ...(o.maneja_recaudo ? [['Efectivo domicilios', 13], ['Cuotas moderadoras', 13], ['Transferencias', 13], ['Efectivo', 13]] : []),
    ...(o.maneja_veredas ? [['Veredas', 8]] : []),
  ];
  const finales = [['Gestionados', 11], ['Extras', 8], ['Tarifa', 10], ['Pago paquetes', 13], ['Pago veredas', 12], ['Otros pagos', 12], ['Total a pagar', 14],
    ['Efectivo recaudado', 14], ['Neto a entregar', 14], ['Estado', 11], ['Semáforo', 10], ['Alertas', 50], ['Aprobó', 20], ...extras.map(e => [e.nombre, 14])];
  const cols = [...fijas, ...ops.flatMap(porOp), ...finales];
  ws.columns = cols.map(([, width]) => ({ width }));
  // Fila 1: grupos; fila 2: títulos
  const r1 = ws.getRow(1), r2 = ws.getRow(2);
  let c = 1;
  fijas.forEach(([h]) => { r2.getCell(c++).value = h; });
  ws.mergeCells(1, 1, 1, fijas.length); r1.getCell(1).value = 'Mensajero';
  for (const o of ops) {
    const n = porOp(o).length;
    ws.mergeCells(1, c, 1, c + n - 1); r1.getCell(c).value = o.nombre;
    porOp(o).forEach(([h]) => { r2.getCell(c++).value = h; });
  }
  const iFin = c;
  ws.mergeCells(1, c, 1, c + finales.length - 1); r1.getCell(c).value = 'Resultado';
  finales.forEach(([h]) => { r2.getCell(c++).value = h; });
  header(r1); header(r2);

  const moneyCols = new Set();
  for (const l of liqs) {
    const r = l.resultado || {};
    const vals = [asDate(l.fecha), l.sede, l.full_name, l.linea, ESQUEMAS[l.esquema].etiqueta, l.zona_nombre || '', ESQUEMAS[l.esquema].llevaZona ? l.paqueteo_minimo : ''];
    for (const o of ops) {
      const ln = lineas.find(x => x.liquidacion_id === l.id && x.operador_id === o.id) || {};
      const tot = ln.total_planilla || 0, gest = tot - (ln.dobles || 0) - (ln.dejados_oficina || 0);
      const tr = trans.filter(t => t.liquidacion_id === l.id && t.operador_id === o.id).reduce((a, t) => a + t.monto, 0);
      vals.push(tot);
      if (o.maneja_desglose) vals.push(ln.devoluciones || 0, ln.dobles || 0, ln.dejados_oficina || 0);
      vals.push(gest);
      if (o.maneja_recaudo) {
        const base = vals.length + 1;
        [0, 1, 2, 3].forEach(k => moneyCols.add(base + k));
        vals.push(ln.efectivo_domicilios || 0, ln.efectivo_cuotas || 0, tr, (ln.efectivo_domicilios || 0) + (ln.efectivo_cuotas || 0) - tr);
      }
      if (o.maneja_veredas) vals.push((ver.find(v => v.liquidacion_id === l.id && v.operador_id === o.id) || {}).n || 0);
    }
    vals.push(r.gestionadosTotales || 0, r.extrasAPagar || 0, r.tarifaAplicada || 0, r.pagoPaquetes || 0, r.pagoVeredas || 0, l.otros_pagos || 0, r.totalAPagar || 0,
      r.recaudoTotal || 0, r.efectivoNeto || 0, ESTADO[l.estado], l.semaforo === 'LIMPIA' ? 'Limpia' : l.semaforo === 'ROJA' ? 'Roja' : 'Amarilla',
      [...(l.bloqueantes || []), ...(l.alertas || [])].map(a => a.mensaje).join(' | '), l.aprobo || '',
      ...extras.map(e => { const v = (vx.find(x => x.liquidacion_id === l.id && x.campo_id === e.id) || {}).valor; return v == null ? '' : ['numero', 'dinero'].includes(e.tipo) ? Number(v) : v === 'SI' ? 'Sí' : v === 'NO' ? 'No' : v; }));
    const row = ws.addRow(vals);
    row.getCell(1).numFmt = 'dd/mm/yyyy';
    for (const k of moneyCols) row.getCell(k).numFmt = MONEY;
    for (const k of [2, 3, 4, 5, 6, 7, 8]) row.getCell(iFin + k).numFmt = MONEY;
    if (SEM_FILL[l.semaforo]) row.getCell(iFin + 10).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: SEM_FILL[l.semaforo] } };
    row.getCell(iFin + 11).alignment = { wrapText: false };
  }
  // Totales
  if (liqs.length) {
    const tr = ws.addRow([]);
    tr.getCell(3).value = 'TOTAL';
    const first = 3, last = ws.rowCount - 1;
    const sumCols = [...moneyCols, ...[0, 1, 3, 4, 5, 6, 7, 8].map(k => iFin + k)];
    for (const k of sumCols) {
      const L = ws.getColumn(k).letter;
      tr.getCell(k).value = { formula: `SUM(${L}${first}:${L}${last})` };
      tr.getCell(k).numFmt = k >= iFin + 2 || moneyCols.has(k) ? MONEY : '0';
    }
    tr.eachCell(x => { x.font = { bold: true }; x.fill = SUB; });
  }
  ws.autoFilter = { from: { row: 2, column: 1 }, to: { row: 2, column: cols.length } };
}

function hojaTransferencias(wb, { liqs, trans }) {
  const ws = wb.addWorksheet('Transferencias', { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = [['Fecha', 11], ['Mensajero', 28], ['Operador', 14], ['Valor', 13], ['Canal', 13], ['Referencia', 20], ['Hora', 8], ['Titular', 22], ['Verificación', 13], ['Nota', 30]]
    .map(([header, width]) => ({ header, width }));
  header(ws.getRow(1));
  const byId = new Map(liqs.map(l => [l.id, l]));
  for (const t of trans) {
    const l = byId.get(t.liquidacion_id);
    const row = ws.addRow([asDate(l.fecha), l.full_name, t.operador, t.monto, t.canal, t.referencia, t.hora, t.titular || '', t.verificacion.toLowerCase(), t.nota || '']);
    row.getCell(1).numFmt = 'dd/mm/yyyy'; row.getCell(4).numFmt = MONEY;
  }
}

function hojaResumen(wb, { liqs }) {
  const ws = wb.addWorksheet('Resumen por mensajero', { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = [['Mensajero', 28], ['Sede', 16], ['Días', 7], ['Gestionados', 12], ['Extras', 9], ['Total a pagar', 14], ['Recaudo', 14], ['Neto entregado', 14], ['Sin aprobar', 11]]
    .map(([header, width]) => ({ header, width }));
  header(ws.getRow(1));
  const m = new Map();
  for (const l of liqs) {
    const r = l.resultado || {};
    const x = m.get(l.user_id) || { nombre: l.full_name, sede: l.sede, dias: new Set(), g: 0, e: 0, p: 0, rc: 0, n: 0, sa: 0 };
    x.dias.add(l.fecha); x.g += r.gestionadosTotales || 0; x.e += r.extrasAPagar || 0; x.p += r.totalAPagar || 0; x.rc += r.recaudoTotal || 0; x.n += r.efectivoNeto || 0;
    if (l.estado !== 'APROBADA') x.sa++;
    m.set(l.user_id, x);
  }
  for (const x of [...m.values()].sort((a, b) => a.nombre.localeCompare(b.nombre))) {
    const row = ws.addRow([x.nombre, x.sede, x.dias.size, x.g, x.e, x.p, x.rc, x.n, x.sa]);
    [6, 7, 8].forEach(k => { row.getCell(k).numFmt = MONEY; });
  }
}

async function enviar(res, wb, nombre) {
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${nombre}"`);
  await wb.xlsx.write(res);
  res.end();
}

async function exportDia(res, fecha, sedes) {
  const d = await datos(fecha, fecha, sedes);
  const wb = new ExcelJS.Workbook(); wb.creator = 'Liquidación';
  hojaLiquidaciones(wb, d); hojaTransferencias(wb, d);
  await enviar(res, wb, `liquidacion_${fecha}.xlsx`);
}

async function exportPeriodo(res, from, to, sedes) {
  const d = await datos(from, to, sedes);
  const wb = new ExcelJS.Workbook(); wb.creator = 'Liquidación';
  hojaResumen(wb, d); hojaLiquidaciones(wb, d); hojaTransferencias(wb, d);
  await enviar(res, wb, `liquidacion_${from}_a_${to}.xlsx`);
}

module.exports = { exportDia, exportPeriodo };
