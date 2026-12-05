'use strict';
// Utilidades de fecha en hora de Colombia (America/Bogota, UTC-5, sin horario de verano)
// y cálculo de festivos colombianos (Ley 51 de 1983 - Ley Emiliani).

const TZ = 'America/Bogota';
const fmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hour12: false,
});

function bogota(d = new Date()) {
  const p = {};
  for (const x of fmt.formatToParts(d)) p[x.type] = x.value;
  const hour = Number(p.hour) % 24;
  return { date: `${p.year}-${p.month}-${p.day}`, hour, minute: Number(p.minute), hhmm: `${String(hour).padStart(2, '0')}:${p.minute}` };
}

const today = () => bogota().date;

// --- Aritmética sobre fechas 'YYYY-MM-DD' (en UTC para evitar desfases) ---
const toUTC = s => { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const fromUTC = dt => dt.toISOString().slice(0, 10);
const addDays = (s, n) => { const d = toUTC(s); d.setUTCDate(d.getUTCDate() + n); return fromUTC(d); };
const dow = s => toUTC(s).getUTCDay(); // 0 = domingo
const diffDays = (a, b) => Math.round((toUTC(b) - toUTC(a)) / 864e5); // b - a
const isDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(toUTC(s));

function* eachDay(from, to) {
  for (let d = from; d <= to; d = addDays(d, 1)) yield d;
}

// --- Festivos de Colombia ---
function easter(y) { // algoritmo de Gauss/Meeus (gregoriano)
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}
const nextMonday = s => { const w = dow(s); return w === 1 ? s : addDays(s, (8 - w) % 7); };

const holidayCache = new Map();
function holidays(y) {
  if (holidayCache.has(y)) return holidayCache.get(y);
  const p = (m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const e = easter(y);
  const list = [
    [p(1, 1), 'Año Nuevo'],
    [nextMonday(p(1, 6)), 'Reyes Magos'],
    [nextMonday(p(3, 19)), 'San José'],
    [addDays(e, -3), 'Jueves Santo'],
    [addDays(e, -2), 'Viernes Santo'],
    [p(5, 1), 'Día del Trabajo'],
    [nextMonday(addDays(e, 39)), 'Ascensión del Señor'],
    [nextMonday(addDays(e, 60)), 'Corpus Christi'],
    [nextMonday(addDays(e, 68)), 'Sagrado Corazón'],
    [nextMonday(p(6, 29)), 'San Pedro y San Pablo'],
    [p(7, 20), 'Independencia'],
    [p(8, 7), 'Batalla de Boyacá'],
    [nextMonday(p(8, 15)), 'Asunción de la Virgen'],
    [nextMonday(p(10, 12)), 'Día de la Raza'],
    [nextMonday(p(11, 1)), 'Todos los Santos'],
    [nextMonday(p(11, 11)), 'Independencia de Cartagena'],
    [p(12, 8), 'Inmaculada Concepción'],
    [p(12, 25), 'Navidad'],
  ];
  const map = new Map(list);
  holidayCache.set(y, map);
  return map;
}
const holidayName = s => holidays(Number(s.slice(0, 4))).get(s) || null;

/** ¿Es un día en que se espera inspección? */
function isWorkday(s, settings) {
  if (!settings.dias_laborales.includes(dow(s))) return false;
  if (settings.usar_festivos && holidayName(s)) return false;
  if ((settings.dias_no_laborales || []).includes(s)) return false;
  return true;
}

/** ¿Una hora local 'HH:MM' supera la hora límite? */
const isLate = (hhmm, limite) => hhmm > limite;

module.exports = { TZ, bogota, today, addDays, diffDays, dow, isDate, eachDay, holidays, holidayName, isWorkday, isLate };
