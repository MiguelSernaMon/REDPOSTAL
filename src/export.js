'use strict';
// Exporta a Excel con las mismas columnas del ANEXO 1 y la hoja "Resumen de Hallazgo".
const ExcelJS = require('exceljs');
const { q } = require('./db');
const { CHECKS } = require('./checks');

const HEAD_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3A5F' } };
const ORIGEN = { fija: 'Asignada', temporal: 'Alquiler/préstamo', otra: 'Otra moto' };
const asDate = v => (v ? new Date(v + 'T00:00:00Z') : null);
const RES_FILL = {
  'Apto': 'FFC6EFCE', 'Apto con Observaciones': 'FFFFEB9C', 'No Apto': 'FFFFC7CE',
};

function styleHeader(row) {
  row.eachCell(c => {
    c.fill = HEAD_FILL;
    c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    c.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  });
  row.height = 36;
}

async function exportXlsx(res, f) {
  const { rows } = await q(`SELECT i.*, s.nombre AS sede FROM inspections i LEFT JOIN sedes s ON s.id=i.sede_id WHERE ${f.where} ORDER BY i.fecha, s.nombre, i.full_name`, f.params);
  const ids = rows.map(r => r.id);
  const { rows: hall } = ids.length
    ? await q(`SELECT h.*, s.nombre AS sede FROM hallazgos h LEFT JOIN sedes s ON s.id=h.sede_id WHERE h.inspection_id = ANY($1) ORDER BY h.fecha`, [ids])
    : { rows: [] };

  const wb = new ExcelJS.Workbook();
  wb.creator = 'Inspección Preoperacional';
  const ws = wb.addWorksheet('Inpeccion Preoperacional Motos', { views: [{ state: 'frozen', ySplit: 1 }] });
  const cols = [
    ['Fecha', 12], ['Hora (COL)', 9], ['A tiempo', 9], ['Sede', 18], ['Nombre del Colaborador', 28], ['Área / Proceso', 18], ['Placa', 10], ['Marca', 12], ['Modelo', 10], ['Moto', 12], ['Fotos', 7],
    ...CHECKS.map(c => [c.label, 13]),
    ['Hallazgo Identificado', 36], ['Tipo de Hallazgo', 13], ['Resultado Inspección', 20], ['Alerta', 34], ['Observaciones', 30], ['Responsable de Inspección', 22],
  ];
  ws.columns = cols.map(([header, width]) => ({ header, width }));
  styleHeader(ws.getRow(1));
  for (const r of rows) {
    const row = ws.addRow([
      asDate(r.fecha), r.hora_local, r.tarde ? 'Tarde' : 'Sí', r.sede, r.full_name, r.area, r.placa, r.marca, r.modelo, ORIGEN[r.moto_origen] || '', (r.foto_moto_id ? 1 : 0) + (r.foto_selfie_id ? 1 : 0) + (r.fotos_dano || []).length,
      ...CHECKS.map(c => r.checks[c.key] || ''),
      r.hallazgo, r.tipo_hallazgo, r.resultado, r.alerta, r.observaciones, r.responsable,
    ]);
    const resCell = row.getCell(11 + CHECKS.length + 3);
    if (RES_FILL[r.resultado]) resCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: RES_FILL[r.resultado] } };
    CHECKS.forEach((c, i) => {
      if (r.checks[c.key] === 'No Cumple') row.getCell(12 + i).font = { color: { argb: 'FFC00000' }, bold: true };
    });
    if (r.tarde) row.getCell(3).font = { color: { argb: 'FFC00000' } };
  }
  ws.getColumn(1).numFmt = 'dd/mm/yyyy';
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };

  const wh = wb.addWorksheet('Resumen de Hallazgo', { views: [{ state: 'frozen', ySplit: 1 }] });
  wh.columns = [['Fecha', 12], ['Sede', 18], ['Placa', 10], ['Hallazgo Identificado', 44], ['Tipo de Hallazgo', 14], ['Acción Requerida', 36], ['Responsable', 22], ['Fecha Compromiso', 14], ['Estado', 12]]
    .map(([header, width]) => ({ header, width }));
  styleHeader(wh.getRow(1));
  for (const h of hall) wh.addRow([asDate(h.fecha), h.sede, h.placa, h.descripcion, h.tipo, h.accion_requerida, h.responsable, asDate(h.fecha_compromiso), h.estado]);

  wh.getColumn(1).numFmt = 'dd/mm/yyyy';
  wh.getColumn(8).numFmt = 'dd/mm/yyyy';
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="inspecciones_${f.from}_a_${f.to}.xlsx"`);
  await wb.xlsx.write(res);
  res.end();
}

module.exports = { exportXlsx };
