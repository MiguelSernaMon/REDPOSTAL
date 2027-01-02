'use strict';
/**
 * Motor de cálculo de la liquidación diaria — FUNCIÓN PURA.
 * Portado sin cambios de Liquiminator (src/lib/liquidacion/engine.ts, ENGINE_VERSION 1.0.0),
 * validado contra las jornadas reales 01, 02 y 03 del Excel (formato.xlsx).
 *
 * Reglas (docs de Liquiminator, 01-REGLAS-NEGOCIO):
 *  R-04 gestionados = total planilla − dobles − dejados en oficina (las devoluciones SÍ se pagan)
 *  R-07 recaudo = efectivo domicilios + cuotas moderadoras − transferencias
 *  R-10 un solo mínimo compartido entre operadores: extras = MAX(0, gestionados − mínimo)
 *  R-11 apoyo externo paga todos los paquetes; NO_LABORO no paga
 *  R-12 veredas por unidad · R-13 total a pagar · R-14 efectivo neto (puede ser negativo)
 * Todo en pesos enteros (I-01).
 */
const ENGINE_VERSION = '1.0.0';

const ESQUEMAS = {
  RUTA_ESTANDAR: { etiqueta: 'Ruta estándar', corto: 'Ruta', llevaZona: true },
  PRIORITARIO: { etiqueta: 'Prioritario', corto: 'Prioritario', llevaZona: true },
  APOYO_EXTERNO_RUTA: { etiqueta: 'Apoyo externo ruta', corto: 'Apoyo ext.', llevaZona: false },
  APOYO_EXTERNO_PRIORITARIO: { etiqueta: 'Apoyo externo prioritario', corto: 'Apoyo ext. prior.', llevaZona: false },
  NO_LABORO: { etiqueta: 'No laboró', corto: 'No laboró', llevaZona: false },
};

const CAMPOS = ['totalPlanilla', 'devoluciones', 'dobles', 'dejadosOficina', 'efectivoDomicilios',
  'efectivoCuotasModeradoras', 'transferencias', 'cantidadTransferencias', 'veredas'];

function exigirEntero(v, ctx) {
  if (!Number.isInteger(v)) throw new TypeError(`El motor solo calcula con enteros de pesos COP. ${ctx} recibió: ${v}`);
}

/**
 * @param e { esquemaPago, paqueteoMinimo, tarifas:{extraEstandar,extraPrioritario,vereda,externoRuta,externoPrioritario},
 *            lineas:[{operadorId,totalPlanilla,devoluciones,dobles,dejadosOficina,efectivoDomicilios,
 *                     efectivoCuotasModeradoras,transferencias,cantidadTransferencias,veredas}], otrosPagos? }
 */
function calcular(e) {
  exigirEntero(e.paqueteoMinimo, 'paqueteoMinimo');
  for (const k of ['extraEstandar', 'extraPrioritario', 'vereda', 'externoRuta', 'externoPrioritario']) exigirEntero(e.tarifas[k], 'tarifas.' + k);
  if (e.otrosPagos !== undefined) exigirEntero(e.otrosPagos, 'otrosPagos');
  for (const c of e.conceptos || []) { exigirEntero(c.cantidad, 'conceptos.cantidad'); exigirEntero(c.precio, 'conceptos.precio'); }
  for (const l of e.lineas) for (const c of CAMPOS) exigirEntero(l[c], `${l.operadorId}.${c}`);

  const porOperador = e.lineas.map(l => ({
    operadorId: l.operadorId,
    gestionados: l.totalPlanilla - l.dobles - l.dejadosOficina,
    recaudo: l.efectivoDomicilios + l.efectivoCuotasModeradoras - l.transferencias,
  }));
  const gestionadosTotales = porOperador.reduce((a, o) => a + o.gestionados, 0);
  const recaudoTotal = porOperador.reduce((a, o) => a + o.recaudo, 0);
  const veredasTotales = e.lineas.reduce((a, l) => a + l.veredas, 0);
  // Ítems de servicio: los de paquete consumen paquetes gestionados; los fijos por jornada no consumen paquetes.
  // Lo que queda de gestionados se paga como siempre (extras sobre el mínimo).
  const conceptos = e.conceptos || [];
  const paquetesEnConceptos = conceptos.filter(c => c.forma !== 'FIJA_JORNADA').reduce((a, c) => a + c.cantidad, 0);
  if (paquetesEnConceptos > gestionadosTotales) throw new RangeError(`Los ítems suman ${paquetesEnConceptos} paquetes y solo hay ${gestionadosTotales} gestionados`);
  const pagoConceptos = conceptos.reduce((a, c) => a + (c.forma === 'FIJA_JORNADA' ? (c.cantidad > 0 ? c.precio : 0) : c.cantidad * c.precio), 0);
  const gestionadosNormales = gestionadosTotales - paquetesEnConceptos;
  const extrasAPagar = Math.max(0, gestionadosNormales - e.paqueteoMinimo);

  let paquetesPagables = 0, tarifaAplicada = 0;
  switch (e.esquemaPago) {
    case 'NO_LABORO': break;
    case 'APOYO_EXTERNO_RUTA': paquetesPagables = gestionadosNormales; tarifaAplicada = e.tarifas.externoRuta; break;
    case 'APOYO_EXTERNO_PRIORITARIO': paquetesPagables = gestionadosNormales; tarifaAplicada = e.tarifas.externoPrioritario; break;
    case 'PRIORITARIO': paquetesPagables = extrasAPagar; tarifaAplicada = e.tarifas.extraPrioritario; break;
    case 'RUTA_ESTANDAR': paquetesPagables = extrasAPagar; tarifaAplicada = e.tarifas.extraEstandar; break;
    default: throw new TypeError('Esquema de pago desconocido: ' + e.esquemaPago);
  }
  const pagoPaquetes = paquetesPagables * tarifaAplicada;
  const pagoVeredas = veredasTotales * e.tarifas.vereda;
  const totalAPagar = pagoPaquetes + pagoVeredas + pagoConceptos + (e.otrosPagos || 0);
  const efectivoNeto = recaudoTotal - totalAPagar;
  return {
    engineVersion: ENGINE_VERSION, porOperador, gestionadosTotales, extrasAPagar, paquetesPagables, tarifaAplicada,
    veredasTotales, pagoPaquetes, pagoVeredas, pagoConceptos, paquetesEnConceptos, gestionadosNormales,
    totalAPagar, recaudoTotal, efectivoNeto,
  };
}

module.exports = { calcular, ENGINE_VERSION, ESQUEMAS };
