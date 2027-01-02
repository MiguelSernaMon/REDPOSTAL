// Prueba de punta a punta por la API: ítem creado por el liquidador y escogido desde el celular del mensajero.
import pg from 'pg';
import bcrypt from 'bcryptjs';
const B = 'http://localhost:' + (process.env.PORT || 3000);
const ts = Date.now().toString(36).toUpperCase();
const c = new pg.Client({ connectionString: process.env.DATABASE_URL }); await c.connect();
const login = async (u, p) => { const r = await fetch(B + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: p }) }); return { ck: (r.headers.get('set-cookie') || '').split(';')[0], status: r.status }; };
const ok = (n, c2, extra = '') => console.log((c2 ? 'OK   ' : 'FALLA'), n, extra);
let fallos = 0; const chk = (n, c2, x) => { if (!c2) fallos++; ok(n, c2, x || ''); };
const { rows: [sede] } = await c.query(`SELECT id, liquidacion_activa FROM sedes WHERE active ORDER BY id LIMIT 1`);
const estabaActiva = sede.liquidacion_activa;
await c.query(`UPDATE sedes SET liquidacion_activa=TRUE WHERE id=$1`, [sede.id]);
const u = 'smoke_m_' + ts;
const hash = await bcrypt.hash('prueba-' + ts, 8);
const { rows: [usr] } = await c.query(`INSERT INTO users (username, password_hash, role, full_name, sede_id, active) VALUES ($1,$2,'mensajero','Smoke',$3,TRUE) RETURNING id`, [u, hash, sede.id]);
const adm = await login('ADMIN', 'adminredpostal2025*');
const nombre = 'SMOKE DOMINGO ' + ts;
const cr = await fetch(B + '/api/admin/liq/conceptos', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: adm.ck }, body: JSON.stringify({ sede_id: sede.id, nombre, forma: 'TODOS_PAQUETES', precio: 5000 }) });
const item = await cr.json();
chk('liquidador crea ítem por API (201)', cr.status === 201, cr.status);
const cfg = await (await fetch(B + '/api/admin/liq/config', { headers: { Cookie: adm.ck } })).json();
chk('configuración lista el ítem con su precio e historial', cfg.conceptos.some(x => x.id === item.id && x.precio === 5000 && x.historial.length === 1));
const me = await login(u, 'prueba-' + ts);
chk('mensajero de prueba entra', me.status === 200, me.status);
const hoy = await (await fetch(B + '/api/liq/hoy', { headers: { Cookie: me.ck } })).json();
if (!hoy.activa) { console.log('La liquidación no está activa en la sede de prueba; se omiten las pruebas del celular.'); }
else {
  chk('el celular recibe el ítem activo con precio de hoy', (hoy.servicios || []).some(s => s.id === item.id && s.precio === 5000));
  const bad = await fetch(B + '/api/liq/' + hoy.liquidacion.id + '/servicios', { method: 'PUT', headers: { 'Content-Type': 'application/json', Cookie: me.ck }, body: JSON.stringify({ items: [{ concepto_id: item.id, cantidad: 3 }] }) });
  const badJ = await bad.json();
  chk('escoger 3 paquetes sin paquetes gestionados: se rechaza', bad.status === 400 && /gestionados/.test(badJ.error || ''), bad.status + ' ' + (badJ.error || ''));
}
// Limpieza
await fetch(B + '/api/admin/liq/conceptos/' + item.id, { method: 'PUT', headers: { 'Content-Type': 'application/json', Cookie: adm.ck }, body: JSON.stringify({ active: false }) });
await c.query(`UPDATE users SET active=FALSE WHERE id=$1`, [usr.id]);
await c.query(`UPDATE sedes SET liquidacion_activa=$2 WHERE id=$1`, [sede.id, estabaActiva]);
await c.end();
console.log(fallos ? `FALLAN ${fallos}` : 'TODO OK');
process.exit(fallos ? 1 : 0);
