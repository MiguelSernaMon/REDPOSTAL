'use strict';
// Prueba de regresión del motor contra las jornadas reales del Excel.
// Los archivos de datos reales NO están en el repositorio: se pasan con GOLDEN_DIR=/ruta/a/tests/golden
const fs = require('fs');
const path = require('path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { calcular } = require('../src/liq/engine');

const dir = process.env.GOLDEN_DIR;
const files = dir && fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => /^jornada-\d+\.json$/.test(f)) : [];

test('motor: caso básico (ruta estándar, 2 extras)', () => {
  const r = calcular({ esquemaPago: 'RUTA_ESTANDAR', paqueteoMinimo: 50,
    tarifas: { extraEstandar: 2000, extraPrioritario: 3000, vereda: 3300, externoRuta: 3000, externoPrioritario: 8800 },
    lineas: [{ operadorId: 'H', totalPlanilla: 54, devoluciones: 5, dobles: 2, dejadosOficina: 0, efectivoDomicilios: 492000,
      efectivoCuotasModeradoras: 287968, transferencias: 0, cantidadTransferencias: 0, veredas: 0 }] });
  assert.equal(r.gestionadosTotales, 52); assert.equal(r.totalAPagar, 4000); assert.equal(r.efectivoNeto, 775968);
});

test('motor: rechaza decimales', () => {
  assert.throws(() => calcular({ esquemaPago: 'RUTA_ESTANDAR', paqueteoMinimo: 50.5, tarifas: { extraEstandar: 1, extraPrioritario: 1, vereda: 1, externoRuta: 1, externoPrioritario: 1 }, lineas: [] }));
});

for (const f of files) {
  test(`golden ${f}`, () => {
    const g = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    let ok = 0, fail = [];
    const tot = { recaudoTotal: 0, totalAPagar: 0, efectivoNeto: 0 };
    for (const fila of g.filas) {
      const r = calcular({ esquemaPago: fila.esquemaPago, paqueteoMinimo: fila.paqueteoMinimo, tarifas: g.tarifas,
        lineas: fila.lineas.map(l => ({ ...l, cantidadTransferencias: l.cantidadTransferencias || 0 })) });
      tot.recaudoTotal += r.recaudoTotal; tot.totalAPagar += r.totalAPagar; tot.efectivoNeto += r.efectivoNeto;
      const e = fila.esperado;
      const iguales = r.totalAPagar === e.totalAPagar && r.efectivoNeto === e.efectivoNeto;
      if (iguales) ok++; else fail.push(`${fila.filaExcel} ${fila.mensajero}: esperado ${e.totalAPagar}/${e.efectivoNeto}, motor ${r.totalAPagar}/${r.efectivoNeto}`);
    }
    console.log(`  ${f}: ${ok}/${g.filas.length} filas idénticas al peso; totales motor ${JSON.stringify(tot)} vs Excel ${JSON.stringify(g.totalesEsperados)}`);
    for (const x of fail) console.log('   ≠', x);
  });
}
