'use strict';
// Ítems de servicio en el motor: sin ítems nada cambia; los de paquete consumen gestionados; los fijos no.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { calcular } = require('../src/liq/engine');

const linea = (total) => ({ operadorId: 'A', totalPlanilla: total, devoluciones: 0, dobles: 0, dejadosOficina: 0,
  efectivoDomicilios: 0, efectivoCuotasModeradoras: 0, transferencias: 0, cantidadTransferencias: 0, veredas: 0 });
const base = { esquemaPago: 'RUTA_ESTANDAR', paqueteoMinimo: 20,
  tarifas: { extraEstandar: 3000, extraPrioritario: 4000, vereda: 0, externoRuta: 2000, externoPrioritario: 0 },
  lineas: [linea(30)] };

test('sin ítems el resultado es igual que antes', () => {
  const sin = calcular(base);
  assert.equal(sin.totalAPagar, 30000);
  assert.deepEqual(calcular({ ...base, conceptos: [] }), sin);
});

test('ítem por paquete: consume paquetes y el resto se paga como normal', () => {
  const r = calcular({ ...base, conceptos: [{ forma: 'TODOS_PAQUETES', cantidad: 4, precio: 5000 }] });
  assert.equal(r.paquetesEnConceptos, 4);
  assert.equal(r.gestionadosNormales, 26);
  assert.equal(r.extrasAPagar, 6);          // 26 − mínimo 20
  assert.equal(r.pagoConceptos, 20000);
  assert.equal(r.totalAPagar, 18000 + 20000);
});

test('fijo por jornada: no consume paquetes', () => {
  const r = calcular({ ...base, conceptos: [{ forma: 'FIJA_JORNADA', cantidad: 1, precio: 10000 }] });
  assert.equal(r.paquetesEnConceptos, 0);
  assert.equal(r.extrasAPagar, 10);
  assert.equal(r.totalAPagar, 30000 + 10000);
});

test('fijo por jornada con cantidad 0 no paga', () => {
  const r = calcular({ ...base, conceptos: [{ forma: 'FIJA_JORNADA', cantidad: 0, precio: 10000 }] });
  assert.equal(r.pagoConceptos, 0);
  assert.equal(r.totalAPagar, 30000);
});

test('más paquetes en ítems que gestionados: se rechaza', () => {
  assert.throws(() => calcular({ ...base, conceptos: [{ forma: 'TODOS_PAQUETES', cantidad: 31, precio: 5000 }] }), RangeError);
});

test('apoyo externo: los ítems consumen paquetes del pago normal', () => {
  const r = calcular({ ...base, esquemaPago: 'APOYO_EXTERNO_RUTA', conceptos: [{ forma: 'TODOS_PAQUETES', cantidad: 5, precio: 4000 }] });
  assert.equal(r.paquetesPagables, 25);
  assert.equal(r.totalAPagar, 25 * 2000 + 20000);
});
