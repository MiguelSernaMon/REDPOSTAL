'use strict';
// Definición única del formato "ANEXO 1. FORMATO DE INSPECCIÓN PREOPERACIONAL DE MOTOCICLETAS".
// `critical: true` = si "No Cumple", la moto queda NO APTA (criterios del formato).

const CHECKS = [
  { key: 'licencia',        label: 'Licencia de Conducción',        group: 'Documentos',            critical: true,  col: 'G' },
  { key: 'soat',            label: 'SOAT',                          group: 'Documentos',            critical: true,  col: 'H' },
  { key: 'tecnomecanica',   label: 'Tecnomecánica',                 group: 'Documentos',            critical: true,  col: 'I' },
  { key: 'luz_delantera',   label: 'Luz Delantera',                 group: 'Luces y señales',       critical: true,  col: 'J' },
  { key: 'luz_trasera',     label: 'Luz Trasera',                   group: 'Luces y señales',       critical: false, col: 'K' },
  { key: 'luz_freno',       label: 'Luz de Freno',                  group: 'Luces y señales',       critical: false, col: 'L' },
  { key: 'direccionales',   label: 'Direccionales',                 group: 'Luces y señales',       critical: false, col: 'M' },
  { key: 'bocina',          label: 'Bocina',                        group: 'Luces y señales',       critical: false, col: 'N' },
  { key: 'espejo_izq',      label: 'Espejo Izquierdo',              group: 'Espejos',               critical: false, col: 'O' },
  { key: 'espejo_der',      label: 'Espejo Derecho',                group: 'Espejos',               critical: false, col: 'P' },
  { key: 'llantas',         label: 'Llantas',                       group: 'Llantas y frenos',      critical: true,  col: 'Q' },
  { key: 'presion_llantas', label: 'Presión de Llantas',            group: 'Llantas y frenos',      critical: false, col: 'R' },
  { key: 'freno_delantero', label: 'Freno Delantero',               group: 'Llantas y frenos',      critical: true,  col: 'S' },
  { key: 'freno_trasero',   label: 'Freno Trasero',                 group: 'Llantas y frenos',      critical: true,  col: 'T' },
  { key: 'fugas',           label: 'Fugas de Fluidos',              group: 'Estado de la moto',     critical: false, col: 'U' },
  { key: 'estado_general',  label: 'Estado General Motocicleta',    group: 'Estado de la moto',     critical: false, col: 'V' },
  { key: 'casco',           label: 'Casco',                         group: 'Elementos de protección', critical: true, col: 'W' },
  { key: 'cierre_casco',    label: 'Sistema de Cierre del Casco',   group: 'Elementos de protección', critical: true, col: 'X' },
  { key: 'chaleco',         label: 'Chaleco Reflectivo',            group: 'Elementos de protección', critical: false, col: 'Y' },
];

const VALUES = ['Cumple', 'No Cumple', 'No Aplica'];
const TIPOS = ['No Aplica', 'Menor', 'Crítico'];
const RESULTADOS = ['Apto', 'Apto con Observaciones', 'No Apto'];
const DOC_KEYS = ['licencia', 'soat', 'tecnomecanica'];

const ALERTA_TXT = {
  'Apto': 'Sin alerta',
  'Apto con Observaciones': 'Programar corrección de hallazgos menores',
  'No Apto': 'NO puede operar: corregir antes de salir a ruta',
};

/**
 * Calcula el resultado según los criterios del formato.
 * @param {Object} checks  { key: 'Cumple'|'No Cumple'|'No Aplica' }
 * @param {String} tipoElegido tipo de hallazgo marcado por el mensajero
 */
function evaluate(checks, tipoElegido) {
  const fallas = CHECKS.filter(c => checks[c.key] === 'No Cumple');
  const criticas = fallas.filter(c => c.critical);
  let tipoAuto = criticas.length ? 'Crítico' : fallas.length ? 'Menor' : 'No Aplica';
  // El mensajero puede subir la severidad, nunca bajarla.
  let tipo = TIPOS.indexOf(tipoElegido) > TIPOS.indexOf(tipoAuto) ? tipoElegido : tipoAuto;
  let resultado = tipo === 'Crítico' ? 'No Apto' : tipo === 'Menor' ? 'Apto con Observaciones' : 'Apto';
  return {
    fallas: fallas.map(c => c.key),
    criticas: criticas.map(c => c.key),
    tipo,
    resultado,
    alerta: ALERTA_TXT[resultado],
  };
}

const labelOf = key => (CHECKS.find(c => c.key === key) || {}).label || key;

module.exports = { CHECKS, VALUES, TIPOS, RESULTADOS, DOC_KEYS, ALERTA_TXT, evaluate, labelOf };
