'use strict';
// Prueba automática de topes y tarifas con vigencia (Liquidación, etapa 1).
// Requiere la base de datos del .env (DATABASE_URL) ya migrada por el servidor.
// Crea una zona y un mensajero de prueba, y los desactiva al final.
const assert = require('node:assert/strict');
const { q } = require('../src/db');
const T = require('../src/time');
const S = require('../src/liq/service');

let ok = 0, fallos = 0;
async function check(nombre, fn) {
  try { await fn(); ok++; console.log('OK   ', nombre); }
  catch (e) { fallos++; console.log('FALLA', nombre, '→', e.message.split('\n')[0]); }
}

(async () => {
  const hoy = T.today();
  const ayer = T.addDays(hoy, -1), manana = T.addDays(hoy, 1), pasado = T.addDays(hoy, 2), hace3 = T.addDays(hoy, -3);
  const ts = Date.now().toString(36).toUpperCase();
  const { rows: [sede] } = await q(`SELECT id FROM sedes WHERE active ORDER BY id LIMIT 1`);
  const { rows: [zona] } = await q(`INSERT INTO liq_zonas (nombre, sede_id) VALUES ($1,$2) RETURNING id`, ['PRUEBA ETAPA 1 ' + ts, sede.id]);
  await S.sembrarVigencia(zona.id, 50, null);
  const { rows: [u] } = await q(`INSERT INTO users (username, password_hash, role, full_name, sede_id, active)
    VALUES ($1,'no-login','mensajero','Prueba etapa 1',$2,TRUE) RETURNING id`, ['prueba_e1_' + ts, sede.id]);

  const lista = async f => (await S.zonasPara(sede.id, f)).find(z => z.id === zona.id).paqueteo_minimo;
  const liq = async f => {
    await S.crear(u.id, f, { esquema: 'RUTA_ESTANDAR', zona_id: zona.id });
    const { rows: [l] } = await q(`SELECT id, paqueteo_minimo FROM liquidaciones WHERE user_id=$1 AND fecha=$2 AND linea=1`, [u.id, f]);
    return l;
  };
  const minLiq = async f => (await q(`SELECT paqueteo_minimo FROM liquidaciones WHERE user_id=$1 AND fecha=$2 AND linea=1`, [u.id, f])).rows[0].paqueteo_minimo;
  const cambio = (b, uid = null) => S.cambiarZona(zona.id, { tarifa_estandar: null, tarifa_prioritario: null, ...b }, uid);

  try {
    // 1. Valor inicial: vale para cualquier fecha
    const lAyer = await liq(ayer), lHoy = await liq(hoy), lManana = await liq(manana);
    await check('inicio: todas las fechas tienen tope 50', async () => {
      assert.equal(await lista(ayer), 50); assert.equal(await lista(hoy), 50); assert.equal(await lista(manana), 50);
      assert.equal(lAyer.paqueteo_minimo, 50); assert.equal(lHoy.paqueteo_minimo, 50); assert.equal(lManana.paqueteo_minimo, 50);
    });

    // 2. Cambio desde hoy en adelante: ayer no cambia
    await cambio({ paqueteo_minimo: 52, cuando: 'desde_hoy' });
    await check('desde hoy: ayer sigue en 50; hoy y mañana pasan a 52', async () => {
      assert.equal(await lista(ayer), 50); assert.equal(await lista(hoy), 52); assert.equal(await lista(manana), 52);
      assert.equal(await minLiq(ayer), 50, 'la liquidación de ayer cambió');
      assert.equal(await minLiq(hoy), 52, 'la liquidación de hoy no se recalculó');
    });
    await check('liquidación de mañana creada después del cambio toma 52', async () => {
      assert.equal(await minLiq(manana), 52);
    });

    // 3. Solo un día: mañana 60; pasado mañana vuelve a 52
    await cambio({ paqueteo_minimo: 60, cuando: 'un_dia', fecha: manana });
    await check('solo un día: mañana 60, pasado mañana vuelve a 52, hoy no cambia', async () => {
      assert.equal(await lista(manana), 60); assert.equal(await lista(pasado), 52); assert.equal(await lista(hoy), 52);
      assert.equal(await minLiq(manana), 60, 'la liquidación de mañana no se recalculó');
      assert.equal(await minLiq(hoy), 52);
    });

    // 4. Cambio futuro: desde pasado mañana
    await cambio({ paqueteo_minimo: 55, cuando: 'desde_fecha', fecha: pasado });
    await check('cambio futuro: hoy 52, mañana 60, pasado mañana y después 55', async () => {
      assert.equal(await lista(hoy), 52); assert.equal(await lista(manana), 60);
      assert.equal(await lista(pasado), 55); assert.equal(await lista(T.addDays(hoy, 9)), 55);
    });

    // 5. Día llenado tarde: toma el valor de su fecha, no el de hoy
    const lAtrasada = await liq(hace3);
    await check('día de hace 3 días llenado hoy toma 50 (valor de esa fecha)', async () => {
      assert.equal(lAtrasada.paqueteo_minimo, 50);
      assert.equal(await lista(hace3), 50);
    });

    // 6. Dos cambios el mismo día: gana el último
    await cambio({ paqueteo_minimo: 53, cuando: 'desde_hoy' });
    await cambio({ paqueteo_minimo: 54, cuando: 'desde_hoy' });
    await check('dos cambios el mismo día: queda el último (54) y el historial guarda ambos', async () => {
      assert.equal(await lista(hoy), 54);
      const { rows } = await q(`SELECT count(*)::int AS n FROM liq_zona_vigencias WHERE zona_id=$1 AND vigente_desde=$2`, [zona.id, hoy]);
      assert.ok(rows[0].n >= 2, 'no se guardó el historial del día');
    });

    // 7. Aprobada: no cambia aunque la zona cambie después
    await q(`UPDATE liquidaciones SET estado='APROBADA' WHERE user_id=$1 AND fecha=$2`, [u.id, manana]);
    const antesAprobada = await minLiq(manana);
    await cambio({ paqueteo_minimo: 70, cuando: 'desde_hoy' });
    await check('aprobada no cambia cuando la zona cambia', async () => {
      assert.equal(await minLiq(manana), antesAprobada);
    });

    // 8. Días pasados: ayer y hace 3 días se quedan como estaban
    await check('ayer y hace 3 días no cambian con cambios de hoy', async () => {
      assert.equal(await minLiq(ayer), 50); assert.equal(await minLiq(hace3), 50);
      assert.equal(await lista(ayer), 50); assert.equal(await lista(hace3), 50);
    });
  } finally {
    await q(`UPDATE liq_zonas SET active=FALSE WHERE id=$1`, [zona.id]);
    await q(`UPDATE users SET active=FALSE WHERE id=$1`, [u.id]);
  }
  console.log(`\nOK ${ok} / FALLAN ${fallos}`);
  process.exit(fallos ? 1 : 0);
})().catch(e => { console.error('ERROR', e); process.exit(2); });
