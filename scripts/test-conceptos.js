'use strict';
// Prueba automática de ítems de servicio (tarifas creadas por la sede). Requiere la base del .env ya migrada.
const assert = require('node:assert/strict');
const { q } = require('../src/db');
const T = require('../src/time');
const S = require('../src/liq/service');

let ok = 0, fallos = 0;
async function check(nombre, fn) {
  try { await fn(); ok++; console.log('OK   ', nombre); }
  catch (e) { fallos++; console.log('FALLA', nombre, '→', e.message.split('\n')[0]); }
}
const falla = (fn) => async () => { try { await fn(); } catch (e) { return e; } throw new Error('debió fallar'); };

(async () => {
  const hoy = T.today(), ts = Date.now().toString(36).toUpperCase();
  const { rows: [sede] } = await q(`SELECT id FROM sedes WHERE active ORDER BY id LIMIT 1`);
  const { rows: [u] } = await q(`INSERT INTO users (username, password_hash, role, full_name, sede_id, active)
    VALUES ($1,'no-login','mensajero','Prueba ítems',$2,TRUE) RETURNING id`, ['prueba_it_' + ts, sede.id]);
  const creados = [];
  try {
    const fija = await S.crearConcepto(sede.id, { nombre: 'PRUEBA FIJA ' + ts, forma: 'FIJA_JORNADA', precio: 10000 }, u.id);
    const todos = await S.crearConcepto(sede.id, { nombre: 'PRUEBA TODOS ' + ts, forma: 'TODOS_PAQUETES', precio: 5000 }, u.id);
    creados.push(fija.id, todos.id);
    await S.crear(u.id, hoy, { esquema: 'RUTA_ESTANDAR' });
    const { rows: [liq] } = await q(`SELECT id FROM liquidaciones WHERE user_id=$1 AND fecha=$2 AND linea=1`, [u.id, hoy]);

    await check('crear ítem: aparece activo con su precio', async () => {
      const lista = await S.conceptosSede(sede.id, hoy);
      const f = lista.find(c => c.id === fija.id);
      assert.ok(f); assert.equal(f.precio, 10000); assert.equal(f.forma_txt, 'Valor fijo por jornada');
    });
    await check('nombre repetido en la misma sede: 409', async () => {
      const e = await falla(() => S.crearConcepto(sede.id, { nombre: 'prueba fija ' + ts, forma: 'FIJA_JORNADA', precio: 1 }, u.id))();
      assert.equal(e.status, 409);
    });
    await check('precio 0 o sin forma: se rechaza', async () => {
      await falla(() => S.crearConcepto(sede.id, { nombre: 'X ' + ts, forma: 'FIJA_JORNADA', precio: 0 }, u.id))();
      await falla(() => S.crearConcepto(sede.id, { nombre: 'Y ' + ts, forma: 'OTRA', precio: 10 }, u.id))();
    });
    await check('por paquete sin paquetes gestionados: se rechaza sin guardar', async () => {
      const e = await falla(() => S.asignarConceptos(liq.id, [{ concepto_id: todos.id, cantidad: 1 }], { origen: 'mensajero' }))();
      assert.match(e.message, /gestionados/);
      const { rows } = await q(`SELECT 1 FROM liq_liquidacion_conceptos WHERE liquidacion_id=$1`, [liq.id]);
      assert.equal(rows.length, 0);
    });
    await check('ítem fijo escogido: suma a la liquidación sin consumir paquetes', async () => {
      const l = await S.asignarConceptos(liq.id, [{ concepto_id: fija.id, cantidad: 1 }], { origen: 'mensajero' });
      assert.equal(l.resultado.pagoConceptos, 10000);
      assert.equal(l.conceptos[0].precio, 10000);
      assert.equal(l.conceptos[0].origen, 'vigente');
    });
    await check('precio a mano sin motivo: se rechaza; con motivo queda marcado como manual', async () => {
      await falla(() => S.asignarConceptos(liq.id, [{ concepto_id: fija.id, cantidad: 1, precio: 7000 }], { origen: 'liquidador' }))();
      const l = await S.asignarConceptos(liq.id, [{ concepto_id: fija.id, cantidad: 1, precio: 7000, motivo: 'Acordado con la sede' }], { origen: 'liquidador' });
      assert.equal(l.conceptos[0].precio, 7000); assert.equal(l.conceptos[0].origen, 'manual');
    });
    await check('cambio de precio desde hoy: la línea vigente toma el precio nuevo; la manual no', async () => {
      const otra = await S.crearConcepto(sede.id, { nombre: 'PRUEBA FIJA2 ' + ts, forma: 'FIJA_JORNADA', precio: 3000 }, u.id);
      creados.push(otra.id);
      await S.asignarConceptos(liq.id, [{ concepto_id: fija.id, cantidad: 1 }, { concepto_id: otra.id, cantidad: 1, precio: 7000, motivo: 'Acuerdo' }], { origen: 'liquidador' });
      await S.cambiarPrecioConcepto(fija.id, { valor: 12000, cuando: 'desde_hoy', motivo: 'Prueba' }, u.id);
      const { rows: [x] } = await q(`SELECT precio FROM liq_liquidacion_conceptos WHERE liquidacion_id=$1 AND concepto_id=$2`, [liq.id, fija.id]);
      assert.equal(x.precio, 12000);
      const { rows: [m] } = await q(`SELECT precio, origen FROM liq_liquidacion_conceptos WHERE liquidacion_id=$1 AND concepto_id=$2`, [liq.id, otra.id]);
      assert.equal(m.precio, 7000); assert.equal(m.origen, 'manual');
      const lista = await S.conceptosSede(sede.id, hoy);
      assert.equal(lista.find(c => c.id === fija.id).precio, 12000);
    });
    await check('cambio de precio desde una fecha futura: hoy sigue igual', async () => {
      await S.cambiarPrecioConcepto(fija.id, { valor: 15000, cuando: 'desde_fecha', fecha: T.addDays(hoy, 3) }, u.id);
      const lista = await S.conceptosSede(sede.id, hoy);
      assert.equal(lista.find(c => c.id === fija.id).precio, 12000);
      assert.equal(await S.precioConceptoEn(fija.id, T.addDays(hoy, 3)), 15000);
    });
    await check('liquidación aprobada: el precio no cambia cuando cambia el ítem', async () => {
      await q(`UPDATE liquidaciones SET estado='APROBADA' WHERE id=$1`, [liq.id]);
      const { rows: [antes] } = await q(`SELECT precio FROM liq_liquidacion_conceptos WHERE liquidacion_id=$1 AND concepto_id=$2`, [liq.id, fija.id]);
      await S.cambiarPrecioConcepto(fija.id, { valor: 20000, cuando: 'desde_hoy' }, u.id);
      const { rows: [x] } = await q(`SELECT precio FROM liq_liquidacion_conceptos WHERE liquidacion_id=$1 AND concepto_id=$2`, [liq.id, fija.id]);
      assert.equal(x.precio, antes.precio);
      await q(`UPDATE liquidaciones SET estado='EN_DILIGENCIAMIENTO' WHERE id=$1`, [liq.id]);
    });
    await check('desactivar: sale de la lista normal y no se puede escoger; no se borra', async () => {
      await S.editarConcepto(todos.id, { active: false }, u.id);
      assert.ok(!(await S.conceptosSede(sede.id, hoy)).some(c => c.id === todos.id));
      assert.ok((await S.conceptosSede(sede.id, hoy, { inactivos: true })).some(c => c.id === todos.id));
      await falla(() => S.asignarConceptos(liq.id, [{ concepto_id: todos.id, cantidad: 1 }], { origen: 'mensajero' }))();
    });
    await check('forma de pago no se cambia si el ítem ya se usó', async () => {
      const e = await falla(() => S.editarConcepto(fija.id, { forma: 'TODOS_PAQUETES' }, u.id))();
      assert.equal(e.status, 409);
    });
  } finally {
    await q(`UPDATE liq_conceptos SET active=FALSE WHERE id = ANY($1::int[])`, [creados]);
    await q(`UPDATE users SET active=FALSE WHERE id=$1`, [u.id]);
  }
  console.log(`\nOK ${ok} / FALLAN ${fallos}`);
  process.exit(fallos ? 1 : 0);
})().catch(e => { console.error('ERROR', e); process.exit(2); });
