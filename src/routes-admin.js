'use strict';
const express = require('express');
const bcrypt = require('bcryptjs');
const { q, getSettings, saveSettings, audit } = require('./db');
const T = require('./time');
const { dashboard, alerts, clampRange, messengerProfile, dailyReport, sedeSql } = require('./analytics');
const { normPlaca, placaActualSql, docsFor, docItem } = require('./motos');
const { ownPhotos } = require('./fotos');
const { CHECKS } = require('./checks');
const { exportXlsx } = require('./export');
const { changePassword } = require('./auth');
const S = require('./liq/service');

const r = express.Router();
const s = (v, max = 200) => (v == null ? null : String(v).trim().slice(0, max) || null);
const d = v => (T.isDate(v) ? v : null);
const id = v => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };
const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;
const USERNAME = /^[A-Za-z0-9._-]{3,40}$/;

// ---------- Alcance por sede ----------
// req.allowed: sedes a las que el admin tiene acceso (null = todas, administrador general)
// req.sedes:   sedes de la consulta actual (la sede elegida en el selector, o todas las permitidas)
r.use(async (req, res, next) => {
  if (req.user.super_admin) req.allowed = null;
  else {
    const { rows } = await q(`SELECT sede_id FROM admin_sedes WHERE user_id=$1`, [req.user.id]);
    req.allowed = rows.map(x => x.sede_id);
  }
  const sel = id(req.query.sede_id);
  if (sel && req.allowed && !req.allowed.includes(sel)) return res.status(403).json({ error: 'No tienes acceso a esa sede' });
  req.sedes = sel ? [sel] : req.allowed;
  next();
});
const canSede = (req, sid) => !req.allowed || (sid != null && req.allowed.includes(sid));
r.use('/liq', require('./routes-liq-admin'));
const superOnly = (req, res, next) => (req.user.super_admin ? next() : res.status(403).json({ error: 'Solo el administrador general puede hacer esto' }));

async function sedesVisibles(req, soloActivas) {
  const params = [];
  const { rows } = await q(`
    SELECT s.*, (SELECT count(*) FROM users u WHERE u.sede_id=s.id AND u.role='mensajero' AND u.active AND u.deleted_at IS NULL) AS mensajeros,
           (SELECT count(*) FROM admin_sedes a JOIN users u ON u.id=a.user_id WHERE a.sede_id=s.id AND u.deleted_at IS NULL) AS admins
    FROM sedes s WHERE true${soloActivas ? ' AND s.active' : ''}${sedeSql('s.id', req.allowed, params)}
    ORDER BY s.active DESC, s.nombre`, params);
  return rows;
}

// ---------- Panel ----------
r.get('/dashboard', async (req, res) => res.json(await dashboard(req.query.from, req.query.to, req.sedes)));
r.get('/alertas', async (req, res) => res.json(await alerts(req.query.from, req.query.to, req.sedes)));
r.get('/reporte-diario', async (req, res) => res.json(await dailyReport(req.query.fecha, req.sedes)));
r.get('/mensajeros/:id/perfil', async (req, res) => {
  const p = await messengerProfile(id(req.params.id), req.query.from, req.query.to, req.allowed);
  if (!p) return res.status(404).json({ error: 'Mensajero no encontrado' });
  res.json(p);
});
r.get('/meta', async (req, res) => {
  const sedes = await sedesVisibles(req, false);
  res.json({
    checks: CHECKS, hoy: T.bogota(), settings: await getSettings(),
    usuario: { id: req.user.id, nombre: req.user.full_name, username: req.user.username, super_admin: req.user.super_admin },
    sedes: sedes.map(x => ({ id: x.id, nombre: x.nombre, ciudad: x.ciudad, hora_limite: x.hora_limite, active: x.active })),
  });
});

// ---------- Sedes ----------
function sedePayload(b) {
  return {
    nombre: s(b.nombre, 80), codigo: s(b.codigo, 20), ciudad: s(b.ciudad, 80), direccion: s(b.direccion, 160),
    telefono: s(b.telefono, 30), email: s(b.email, 120), responsable: s(b.responsable, 120),
    hora_limite: HORA.test(b.hora_limite || '') ? b.hora_limite : null,
  };
}
r.get('/sedes', async (req, res) => res.json(await sedesVisibles(req, false)));

r.post('/sedes', superOnly, async (req, res) => {
  const p = sedePayload(req.body || {});
  if (!p.nombre) return res.status(400).json({ error: 'El nombre de la sede es obligatorio' });
  // Copiar configuración de otra sede (zonas, tarifas, operadores, campos, hora). Si no, empieza vacía.
  const copiarDe = id((req.body || {}).copiar_de);
  try {
    const { rows } = await q(`INSERT INTO sedes (nombre, codigo, ciudad, direccion, telefono, email, responsable, hora_limite)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`, [p.nombre, p.codigo, p.ciudad, p.direccion, p.telefono, p.email, p.responsable, p.hora_limite]);
    const nueva = rows[0];
    // Operadores: la sede nueva empieza sin usar ninguno (cada sede escoge los suyos)
    await q(`INSERT INTO liq_sede_operadores (sede_id, operador_id, activo) SELECT $1, id, FALSE FROM liq_operadores ON CONFLICT DO NOTHING`, [nueva.id]);
    if (copiarDe) await S.copiarConfig(copiarDe, nueva.id, { userId: req.user.id });
    audit(req.user.id, 'sede_creada', { id: nueva.id, nombre: p.nombre, copiada_de: copiarDe || null });
    res.status(201).json(nueva);
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Ya existe una sede con ese nombre' });
    throw e;
  }
});

r.put('/sedes/:id', async (req, res) => {
  const sid = id(req.params.id);
  if (!canSede(req, sid)) return res.status(403).json({ error: 'No tienes acceso a esa sede' });
  const b = req.body || {};
  const p = sedePayload(b);
  if (!p.nombre) return res.status(400).json({ error: 'El nombre de la sede es obligatorio' });
  // Solo el administrador general puede activar/desactivar
  const active = req.user.super_admin && typeof b.active === 'boolean' ? b.active : null;
  if (active === false) {
    const { rows: [c] } = await q(`SELECT count(*) AS n FROM users WHERE sede_id=$1 AND role='mensajero' AND deleted_at IS NULL`, [sid]);
    if (c.n) return res.status(409).json({ error: `La sede tiene ${c.n} mensajero(s). Muévelos a otra sede antes de desactivarla.` });
  }
  try {
    const { rows } = await q(`UPDATE sedes SET nombre=$2, codigo=$3, ciudad=$4, direccion=$5, telefono=$6, email=$7, responsable=$8, hora_limite=$9,
        active=COALESCE($10, active), updated_at=now() WHERE id=$1 RETURNING *`,
      [sid, p.nombre, p.codigo, p.ciudad, p.direccion, p.telefono, p.email, p.responsable, p.hora_limite, active]);
    if (!rows[0]) return res.status(404).json({ error: 'Sede no encontrada' });
    audit(req.user.id, 'sede_editada', { id: sid });
    res.json(rows[0]);
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Ya existe una sede con ese nombre' });
    throw e;
  }
});

r.delete('/sedes/:id', superOnly, async (req, res) => {
  const sid = id(req.params.id);
  const { rows: [c] } = await q(`SELECT
      (SELECT count(*) FROM users WHERE sede_id=$1 AND role='mensajero' AND deleted_at IS NULL) AS mensajeros,
      (SELECT count(*) FROM inspections WHERE sede_id=$1) AS inspecciones,
      (SELECT count(*) FROM sedes WHERE active) AS activas`, [sid]);
  if (c.mensajeros) return res.status(409).json({ error: `La sede tiene ${c.mensajeros} mensajero(s). Muévelos a otra sede primero.` });
  if (c.inspecciones) {
    await q(`UPDATE sedes SET active=false, updated_at=now() WHERE id=$1`, [sid]);
    audit(req.user.id, 'sede_desactivada', { id: sid });
    return res.json({ ok: true, modo: 'desactivada', inspecciones: c.inspecciones });
  }
  // Los mensajeros borrados que quedaron apuntando a la sede se desvinculan
  await q(`UPDATE users SET sede_id=NULL WHERE sede_id=$1`, [sid]);
  const { rowCount } = await q(`DELETE FROM sedes WHERE id=$1`, [sid]);
  if (!rowCount) return res.status(404).json({ error: 'Sede no encontrada' });
  audit(req.user.id, 'sede_borrada', { id: sid });
  res.json({ ok: true, modo: 'definitivo' });
});

// ---------- Administradores (solo administrador general) ----------
async function adminList() {
  const { rows } = await q(`
    SELECT u.id, u.username, u.full_name, u.telefono, u.super_admin, u.active, u.last_login_at, u.created_at,
      COALESCE(array_agg(a.sede_id) FILTER (WHERE a.sede_id IS NOT NULL), '{}') AS sedes
    FROM users u LEFT JOIN admin_sedes a ON a.user_id=u.id
    WHERE u.role='admin' AND u.deleted_at IS NULL GROUP BY u.id ORDER BY u.super_admin DESC, u.full_name`);
  return rows;
}
async function setAdminSedes(uid, sedes) {
  await q(`DELETE FROM admin_sedes WHERE user_id=$1`, [uid]);
  if (sedes.length) await q(`INSERT INTO admin_sedes (user_id, sede_id) SELECT $1, unnest($2::int[]) ON CONFLICT DO NOTHING`, [uid, sedes]);
}
const sedesIn = b => (Array.isArray(b.sedes) ? [...new Set(b.sedes.map(id).filter(Boolean))] : []);
async function supersActivos(excluir) {
  const { rows: [c] } = await q(`SELECT count(*) AS n FROM users WHERE role='admin' AND super_admin AND active AND deleted_at IS NULL AND id<>$1`, [excluir || 0]);
  return c.n;
}

r.get('/admins', superOnly, async (req, res) => res.json(await adminList()));

r.post('/admins', superOnly, async (req, res) => {
  const b = req.body || {};
  const username = s(b.username, 40), full_name = s(b.full_name, 120), sup = !!b.super_admin, sedes = sedesIn(b);
  if (!username || !USERNAME.test(username)) return res.status(400).json({ error: 'Usuario inválido: 3-40 caracteres (letras, números, punto, guion).' });
  if (!full_name) return res.status(400).json({ error: 'El nombre es obligatorio' });
  if (!b.password || String(b.password).length < 6) return res.status(400).json({ error: 'La contraseña debe tener al menos 6 caracteres' });
  if (!sup && !sedes.length) return res.status(400).json({ error: 'Asigna al menos una sede o márcalo como administrador general' });
  try {
    const { rows } = await q(`INSERT INTO users (username, password_hash, role, full_name, telefono, super_admin) VALUES ($1,$2,'admin',$3,$4,$5) RETURNING id`,
      [username, await bcrypt.hash(String(b.password), 10), full_name, s(b.telefono, 30), sup]);
    await setAdminSedes(rows[0].id, sup ? [] : sedes);
    audit(req.user.id, 'admin_creado', { id: rows[0].id, username, super_admin: sup, sedes });
    res.status(201).json({ id: rows[0].id });
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Ese usuario ya existe' });
    throw e;
  }
});

r.put('/admins/:id', superOnly, async (req, res) => {
  const uid = id(req.params.id), b = req.body || {};
  const full_name = s(b.full_name, 120), username = s(b.username, 40), sup = !!b.super_admin, active = b.active !== false, sedes = sedesIn(b);
  if (!full_name) return res.status(400).json({ error: 'El nombre es obligatorio' });
  if (username && !USERNAME.test(username)) return res.status(400).json({ error: 'Usuario inválido' });
  if (uid === req.user.id && (!sup || !active)) return res.status(400).json({ error: 'No puedes quitarte el rol de administrador general ni desactivarte a ti mismo' });
  if ((!sup || !active) && !(await supersActivos(uid))) return res.status(400).json({ error: 'Debe quedar al menos un administrador general activo' });
  if (!sup && !sedes.length) return res.status(400).json({ error: 'Asigna al menos una sede o márcalo como administrador general' });
  try {
    const { rowCount } = await q(`UPDATE users SET full_name=$2, username=COALESCE($3, username), telefono=$4, super_admin=$5, active=$6,
        token_version = token_version + CASE WHEN $6 = false AND active THEN 1 ELSE 0 END, updated_at=now()
      WHERE id=$1 AND role='admin' AND deleted_at IS NULL`, [uid, full_name, username, s(b.telefono, 30), sup, active]);
    if (!rowCount) return res.status(404).json({ error: 'Administrador no encontrado' });
    await setAdminSedes(uid, sup ? [] : sedes);
    audit(req.user.id, 'admin_editado', { id: uid, super_admin: sup, sedes });
    res.json({ ok: true });
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Ese usuario ya existe' });
    throw e;
  }
});

r.post('/admins/:id/password', superOnly, async (req, res) => {
  const uid = id(req.params.id), pass = String((req.body || {}).password || '');
  if (pass.length < 6) return res.status(400).json({ error: 'La contraseña debe tener al menos 6 caracteres' });
  const { rowCount } = await q(`UPDATE users SET password_hash=$2, token_version=token_version+1, updated_at=now() WHERE id=$1 AND role='admin' AND deleted_at IS NULL`,
    [uid, await bcrypt.hash(pass, 10)]);
  if (!rowCount) return res.status(404).json({ error: 'Administrador no encontrado' });
  audit(req.user.id, 'password_admin_reseteada', { id: uid });
  res.json({ ok: true });
});

r.delete('/admins/:id', superOnly, async (req, res) => {
  const uid = id(req.params.id);
  if (uid === req.user.id) return res.status(400).json({ error: 'No puedes borrarte a ti mismo' });
  const { rows: [a] } = await q(`SELECT super_admin FROM users WHERE id=$1 AND role='admin' AND deleted_at IS NULL`, [uid]);
  if (!a) return res.status(404).json({ error: 'Administrador no encontrado' });
  if (a.super_admin && !(await supersActivos(uid))) return res.status(400).json({ error: 'Debe quedar al menos un administrador general activo' });
  await q(`DELETE FROM users WHERE id=$1`, [uid]);
  audit(req.user.id, 'admin_borrado', { id: uid });
  res.json({ ok: true });
});

// ---------- Mensajeros ----------
const USER_COLS = `u.id, u.username, u.full_name, u.documento, u.telefono, u.area, u.responsable, u.foto_id,
  u.licencia_vence, u.active, u.last_login_at, u.created_at, u.sede_id, u.liq_zona_id, u.liq_esquema`;

/** Mensajero dentro del alcance del admin, o null. */
async function ownMessenger(req, uid) {
  const { rows: [u] } = await q(`SELECT id, sede_id, full_name FROM users WHERE id=$1 AND role='mensajero' AND deleted_at IS NULL`, [uid]);
  return u && canSede(req, u.sede_id) ? u : null;
}

r.get('/mensajeros', async (req, res) => {
  const settings = await getSettings();
  const hoy = T.today();
  const params = [hoy];
  const { rows } = await q(`
    SELECT ${USER_COLS}, s.nombre AS sede, ${placaActualSql('u', '$1::date')} AS placa,
      (SELECT count(*) FROM asignaciones a JOIN motos m ON m.id=a.moto_id WHERE a.user_id=u.id AND m.active
        AND (a.desde IS NULL OR a.desde <= $1) AND (a.hasta IS NULL OR a.hasta >= $1)) AS motos,
      (SELECT max(fecha) FROM inspections i WHERE i.user_id=u.id) AS ultima_inspeccion,
      EXISTS (SELECT 1 FROM inspections i WHERE i.user_id=u.id AND i.fecha=$1) AS hizo_hoy
    FROM users u LEFT JOIN sedes s ON s.id=u.sede_id
    WHERE u.role='mensajero' AND u.deleted_at IS NULL${sedeSql('u.sede_id', req.sedes, params)}
    ORDER BY u.active DESC, u.full_name`, params);
  const { docsBy } = await docsFor(rows, settings, hoy);
  res.json(rows.map(u => ({ ...u, documentos: docsBy.get(u.id) })));
});

function userPayload(b) {
  return {
    full_name: s(b.full_name, 120), documento: s(b.documento, 30), telefono: s(b.telefono, 30), area: s(b.area, 80),
    responsable: s(b.responsable, 120), licencia_vence: d(b.licencia_vence), sede_id: id(b.sede_id),
  };
}

async function checkSedeDestino(req, sid) {
  if (!sid) return 'Elige la sede del mensajero';
  if (!canSede(req, sid)) return 'No tienes acceso a esa sede';
  const { rows: [x] } = await q(`SELECT active FROM sedes WHERE id=$1`, [sid]);
  if (!x) return 'Sede no encontrada';
  if (!x.active) return 'Esa sede está desactivada';
  return null;
}

/** Zona y esquema de liquidación por defecto (opcionales). */
const ESQ = ['RUTA_ESTANDAR', 'PRIORITARIO', 'APOYO_EXTERNO_RUTA', 'APOYO_EXTERNO_PRIORITARIO'];
async function guardarLiqDefaults(uid, b) {
  if (b.liq_esquema === undefined && b.liq_zona_id === undefined) return;
  const esq = ESQ.includes(b.liq_esquema) ? b.liq_esquema : null;
  const zona = id(b.liq_zona_id);
  // La zona tiene que ser de la sede del mensajero
  await q(`UPDATE users SET liq_esquema=$2, liq_zona_id=(SELECT z.id FROM liq_zonas z JOIN users u ON u.id=$1 WHERE z.id=$3 AND z.sede_id=u.sede_id) WHERE id=$1`, [uid, esq, zona]);
}

/** Foto subida por este admin (o que ya era del usuario). */
async function fotoValida(req, fid, actual) {
  if (!fid) return null;
  if (actual && Number(actual) === Number(fid)) return Number(fid);
  const [ok] = await ownPhotos(req.user.id, [fid]);
  return ok || null;
}

r.post('/mensajeros', async (req, res) => {
  const b = req.body || {};
  const username = s(b.username, 40);
  const p = userPayload(b);
  if (!p.sede_id && req.allowed && req.allowed.length === 1) p.sede_id = req.allowed[0];
  if (!username || !USERNAME.test(username)) return res.status(400).json({ error: 'Usuario inválido: 3-40 caracteres (letras, números, punto, guion).' });
  if (!p.full_name) return res.status(400).json({ error: 'El nombre es obligatorio' });
  if (!b.password || String(b.password).length < 6) return res.status(400).json({ error: 'La contraseña debe tener al menos 6 caracteres' });
  const err = await checkSedeDestino(req, p.sede_id);
  if (err) return res.status(400).json({ error: err });
  const foto = await fotoValida(req, b.foto_id);
  try {
    const { rows } = await q(`
      INSERT INTO users (username, password_hash, role, full_name, documento, telefono, area, responsable, licencia_vence, sede_id, foto_id)
      VALUES ($1,$2,'mensajero',$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [username, await bcrypt.hash(String(b.password), 10), p.full_name, p.documento, p.telefono, p.area, p.responsable, p.licencia_vence, p.sede_id, foto]);
    const uid = rows[0].id;
    if (foto) await q(`UPDATE fotos SET sede_id=$2 WHERE id=$1`, [foto, p.sede_id]);
    // Moto inicial (opcional), en el mismo formulario
    let moto = null;
    if (b.moto && normPlaca(b.moto.placa)) {
      const r2 = await asignarMoto(req, uid, p.sede_id, { ...b.moto, tipo: 'fija', principal: true });
      if (r2.error) moto = { error: r2.error }; else moto = r2.moto;
    }
    await guardarLiqDefaults(uid, b);
    audit(req.user.id, 'mensajero_creado', { id: uid, username, sede_id: p.sede_id });
    res.status(201).json({ id: uid, moto });
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Ese usuario ya existe' });
    throw e;
  }
});

r.put('/mensajeros/:id', async (req, res) => {
  const uid = id(req.params.id);
  const cur = await ownMessenger(req, uid);
  if (!cur) return res.status(404).json({ error: 'Mensajero no encontrado' });
  const b = req.body || {};
  const p = userPayload(b);
  if (!p.full_name) return res.status(400).json({ error: 'El nombre es obligatorio' });
  if (!p.sede_id) p.sede_id = cur.sede_id;
  if (p.sede_id !== cur.sede_id) { const err = await checkSedeDestino(req, p.sede_id); if (err) return res.status(400).json({ error: err }); }
  const username = s(b.username, 40);
  if (username && !USERNAME.test(username)) return res.status(400).json({ error: 'Usuario inválido' });
  const { rows: [curFoto] } = await q(`SELECT foto_id FROM users WHERE id=$1`, [uid]);
  const foto = b.foto_id === null ? null : b.foto_id === undefined ? curFoto.foto_id : await fotoValida(req, b.foto_id, curFoto.foto_id);
  try {
    await q(`
      UPDATE users SET full_name=$2, documento=$3, telefono=$4, area=$5, responsable=$6, licencia_vence=$7, active=$8,
        username=COALESCE($9, username), sede_id=$10, foto_id=$11,
        token_version = token_version + CASE WHEN $8 = false AND active THEN 1 ELSE 0 END, updated_at=now()
      WHERE id=$1`,
      [uid, p.full_name, p.documento, p.telefono, p.area, p.responsable, p.licencia_vence, b.active !== false, username, p.sede_id, foto]);
    if (foto) await q(`UPDATE fotos SET sede_id=$2 WHERE id=$1`, [foto, p.sede_id]);
    await guardarLiqDefaults(uid, b);
    audit(req.user.id, 'mensajero_editado', { id: uid, sede_id: p.sede_id });
    res.json({ ok: true });
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Ese usuario ya existe' });
    throw e;
  }
});

// ---------- Motos y asignaciones ----------
const PROPIEDAD = ['propia', 'empresa', 'alquilada'];
function motoPayload(b) {
  return {
    placa: normPlaca(b.placa), marca: s(b.marca, 40), modelo: s(b.modelo, 40), color: s(b.color, 30),
    propiedad: PROPIEDAD.includes(b.propiedad) ? b.propiedad : 'propia', propietario: s(b.propietario, 120),
    soat_vence: d(b.soat_vence), tecno_vence: d(b.tecno_vence), notas: s(b.notas, 500), sede_id: id(b.sede_id),
  };
}
const canMoto = (req, m) => m && (!req.allowed || (m.sede_id != null && req.allowed.includes(m.sede_id)));

/**
 * Asigna una moto a un mensajero. Si la placa no existe, crea la moto con los datos dados.
 * a = { placa, marca, ..., tipo: 'fija'|'temporal', desde, hasta, principal }
 */
async function asignarMoto(req, uid, sedeUser, a) {
  const p = motoPayload(a);
  if (!p.placa || p.placa.length < 5) return { error: 'Placa inválida' };
  const tipo = a.tipo === 'temporal' ? 'temporal' : 'fija';
  const desde = d(a.desde), hasta = d(a.hasta);
  if (tipo === 'temporal' && (!desde || !hasta)) return { error: 'Para un alquiler o préstamo indica desde y hasta qué día' };
  if (desde && hasta && hasta < desde) return { error: 'La fecha "hasta" no puede ser antes de "desde"' };
  let { rows: [m] } = await q(`SELECT * FROM motos WHERE upper(placa)=$1`, [p.placa]);
  if (m && !canMoto(req, m)) return { error: 'Esa placa ya está registrada en una sede a la que no tienes acceso' };
  if (!m) {
    const foto = await fotoValida(req, a.foto_id);
    ({ rows: [m] } = await q(`
      INSERT INTO motos (placa, marca, modelo, color, propiedad, propietario, soat_vence, tecno_vence, notas, sede_id, foto_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [p.placa, p.marca, p.modelo, p.color, tipo === 'temporal' && a.propiedad === undefined ? 'alquilada' : p.propiedad, p.propietario,
        p.soat_vence, p.tecno_vence, p.notas, sedeUser, foto]));
    if (foto) await q(`UPDATE fotos SET sede_id=$2 WHERE id=$1`, [foto, sedeUser]);
  }
  const { rows: [dup] } = await q(`SELECT id FROM asignaciones WHERE user_id=$1 AND moto_id=$2 AND tipo=$3
    AND COALESCE(desde,'-infinity')=COALESCE($4::date,'-infinity') AND COALESCE(hasta,'infinity')=COALESCE($5::date,'infinity')`, [uid, m.id, tipo, desde, hasta]);
  if (dup) return { error: `La moto ${m.placa} ya está asignada así a este mensajero` };
  const { rows: [{ n }] } = await q(`SELECT count(*) AS n FROM asignaciones WHERE user_id=$1 AND tipo='fija'`, [uid]);
  const principal = tipo === 'fija' && (!!a.principal || n === 0);
  if (principal) await q(`UPDATE asignaciones SET principal=false WHERE user_id=$1`, [uid]);
  const { rows: [asg] } = await q(`INSERT INTO asignaciones (user_id, moto_id, tipo, desde, hasta, principal, notas, created_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`, [uid, m.id, tipo, tipo === 'temporal' ? desde : null, tipo === 'temporal' ? hasta : null, principal, s(a.notas_asignacion, 300), req.user.id]);
  audit(req.user.id, 'moto_asignada', { user_id: uid, moto_id: m.id, tipo, desde, hasta });
  return { moto: m, asignacion: asg };
}

r.post('/mensajeros/:id/motos', async (req, res) => {
  const uid = id(req.params.id);
  const u = await ownMessenger(req, uid);
  if (!u) return res.status(404).json({ error: 'Mensajero no encontrado' });
  let body = req.body || {};
  if (id(body.moto_id)) {
    const { rows: [m] } = await q(`SELECT placa FROM motos WHERE id=$1`, [id(body.moto_id)]);
    if (!m) return res.status(404).json({ error: 'Moto no encontrada' });
    body = { ...body, placa: m.placa };
  }
  const r2 = await asignarMoto(req, uid, u.sede_id, body);
  if (r2.error) return res.status(400).json({ error: r2.error });
  res.status(201).json(r2);
});

async function ownAsignacion(req, aid) {
  const { rows: [a] } = await q(`SELECT a.*, u.sede_id AS user_sede, m.sede_id AS moto_sede FROM asignaciones a
    JOIN users u ON u.id=a.user_id JOIN motos m ON m.id=a.moto_id WHERE a.id=$1`, [aid]);
  return a && canSede(req, a.user_sede) ? a : null;
}

r.put('/asignaciones/:id', async (req, res) => {
  const a = await ownAsignacion(req, id(req.params.id));
  if (!a) return res.status(404).json({ error: 'Asignación no encontrada' });
  const b = req.body || {};
  const desde = d(b.desde), hasta = d(b.hasta);
  if (a.tipo === 'temporal' && (!desde || !hasta)) return res.status(400).json({ error: 'Indica desde y hasta qué día' });
  if (desde && hasta && hasta < desde) return res.status(400).json({ error: 'La fecha "hasta" no puede ser antes de "desde"' });
  if (b.principal) await q(`UPDATE asignaciones SET principal=false WHERE user_id=$1`, [a.user_id]);
  await q(`UPDATE asignaciones SET desde=$2, hasta=$3, principal=$4 WHERE id=$1`,
    [a.id, a.tipo === 'temporal' ? desde : null, a.tipo === 'temporal' ? hasta : null, a.tipo === 'fija' && !!b.principal]);
  audit(req.user.id, 'asignacion_editada', { id: a.id });
  res.json({ ok: true });
});

r.delete('/asignaciones/:id', async (req, res) => {
  const a = await ownAsignacion(req, id(req.params.id));
  if (!a) return res.status(404).json({ error: 'Asignación no encontrada' });
  await q(`DELETE FROM asignaciones WHERE id=$1`, [a.id]);
  if (a.principal) await q(`UPDATE asignaciones SET principal=true WHERE id=(SELECT id FROM asignaciones WHERE user_id=$1 AND tipo='fija' ORDER BY id LIMIT 1)`, [a.user_id]);
  audit(req.user.id, 'asignacion_borrada', { id: a.id, user_id: a.user_id, moto_id: a.moto_id });
  res.json({ ok: true });
});

r.get('/motos', async (req, res) => {
  const settings = await getSettings();
  const hoy = T.today();
  const params = [hoy];
  const { rows } = await q(`
    SELECT m.*, s.nombre AS sede,
      COALESCE((SELECT json_agg(json_build_object('asignacion_id', a.id, 'user_id', u.id, 'nombre', u.full_name, 'tipo', a.tipo, 'desde', a.desde, 'hasta', a.hasta, 'principal', a.principal) ORDER BY a.principal DESC, u.full_name)
        FROM asignaciones a JOIN users u ON u.id=a.user_id
        WHERE a.moto_id=m.id AND u.deleted_at IS NULL AND (a.hasta IS NULL OR a.hasta >= $1)), '[]') AS asignados,
      (SELECT max(i.fecha) FROM inspections i WHERE i.moto_id=m.id) AS ultima_inspeccion,
      (SELECT i.resultado FROM inspections i WHERE i.moto_id=m.id ORDER BY i.fecha DESC, i.id DESC LIMIT 1) AS ultimo_resultado
    FROM motos m LEFT JOIN sedes s ON s.id=m.sede_id
    WHERE true${sedeSql('m.sede_id', req.sedes, params)}
    ORDER BY m.active DESC, m.por_revisar DESC, m.placa`, params);
  res.json(rows.map(m => ({
    ...m,
    documentos: [docItem('SOAT', m.soat_vence, settings, hoy), docItem('Revisión tecnomecánica', m.tecno_vence, settings, hoy)],
  })));
});

r.get('/motos/:id', async (req, res) => {
  const { rows: [m] } = await q(`SELECT m.*, s.nombre AS sede FROM motos m LEFT JOIN sedes s ON s.id=m.sede_id WHERE m.id=$1`, [id(req.params.id)]);
  if (!canMoto(req, m)) return res.status(404).json({ error: 'Moto no encontrada' });
  const settings = await getSettings(), hoy = T.today();
  const [{ rows: asignaciones }, { rows: inspecciones }] = await Promise.all([
    q(`SELECT a.*, u.full_name AS nombre, u.foto_id AS user_foto FROM asignaciones a JOIN users u ON u.id=a.user_id
       WHERE a.moto_id=$1 AND u.deleted_at IS NULL ORDER BY (a.hasta IS NOT NULL AND a.hasta < $2), a.principal DESC, a.desde NULLS FIRST`, [m.id, hoy]),
    q(`SELECT id, fecha, hora_local, full_name, resultado, fallas, moto_origen, foto_moto_id FROM inspections WHERE moto_id=$1 ORDER BY fecha DESC, id DESC LIMIT 20`, [m.id]),
  ]);
  for (const a of asignaciones) a.vigente = (!a.desde || a.desde <= hoy) && (!a.hasta || a.hasta >= hoy);
  res.json({ ...m, asignaciones, inspecciones,
    documentos: [docItem('SOAT', m.soat_vence, settings, hoy), docItem('Revisión tecnomecánica', m.tecno_vence, settings, hoy)] });
});

r.post('/motos', async (req, res) => {
  const b = req.body || {};
  const p = motoPayload(b);
  if (!p.placa || p.placa.length < 5) return res.status(400).json({ error: 'Escribe una placa válida (ej: ABC12D)' });
  if (!p.sede_id && req.allowed && req.allowed.length === 1) p.sede_id = req.allowed[0];
  if (!p.sede_id) return res.status(400).json({ error: 'Elige la sede de la moto' });
  if (!canSede(req, p.sede_id)) return res.status(403).json({ error: 'No tienes acceso a esa sede' });
  const foto = await fotoValida(req, b.foto_id);
  try {
    const { rows: [m] } = await q(`
      INSERT INTO motos (placa, marca, modelo, color, propiedad, propietario, soat_vence, tecno_vence, notas, sede_id, foto_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [p.placa, p.marca, p.modelo, p.color, p.propiedad, p.propietario, p.soat_vence, p.tecno_vence, p.notas, p.sede_id, foto]);
    if (foto) await q(`UPDATE fotos SET sede_id=$2 WHERE id=$1`, [foto, p.sede_id]);
    audit(req.user.id, 'moto_creada', { id: m.id, placa: m.placa });
    res.status(201).json(m);
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Ya existe una moto con esa placa. Búscala en la lista.' });
    throw e;
  }
});

r.put('/motos/:id', async (req, res) => {
  const mid = id(req.params.id);
  const { rows: [cur] } = await q(`SELECT * FROM motos WHERE id=$1`, [mid]);
  if (!canMoto(req, cur)) return res.status(404).json({ error: 'Moto no encontrada' });
  const b = req.body || {};
  const p = motoPayload(b);
  if (!p.placa || p.placa.length < 5) return res.status(400).json({ error: 'Escribe una placa válida (ej: ABC12D)' });
  if (!p.sede_id) p.sede_id = cur.sede_id;
  if (!canSede(req, p.sede_id)) return res.status(403).json({ error: 'No tienes acceso a esa sede' });
  const foto = b.foto_id === null ? null : b.foto_id === undefined ? cur.foto_id : await fotoValida(req, b.foto_id, cur.foto_id);
  try {
    const { rows: [m] } = await q(`
      UPDATE motos SET placa=$2, marca=$3, modelo=$4, color=$5, propiedad=$6, propietario=$7, soat_vence=$8, tecno_vence=$9,
        notas=$10, sede_id=$11, foto_id=$12, active=$13, por_revisar=false, updated_at=now() WHERE id=$1 RETURNING *`,
      [mid, p.placa, p.marca, p.modelo, p.color, p.propiedad, p.propietario, p.soat_vence, p.tecno_vence, p.notas, p.sede_id, foto, b.active !== false]);
    if (foto) await q(`UPDATE fotos SET sede_id=$2 WHERE id=$1`, [foto, p.sede_id]);
    audit(req.user.id, 'moto_editada', { id: mid });
    res.json(m);
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Ya existe otra moto con esa placa' });
    throw e;
  }
});

// Borrar: si tiene inspecciones solo se desactiva (historial legal)
r.delete('/motos/:id', async (req, res) => {
  const mid = id(req.params.id);
  const { rows: [cur] } = await q(`SELECT * FROM motos WHERE id=$1`, [mid]);
  if (!canMoto(req, cur)) return res.status(404).json({ error: 'Moto no encontrada' });
  const { rows: [c] } = await q(`SELECT count(*) AS n FROM inspections WHERE moto_id=$1`, [mid]);
  await q(`DELETE FROM asignaciones WHERE moto_id=$1`, [mid]);
  if (c.n) {
    await q(`UPDATE motos SET active=false, por_revisar=false, updated_at=now() WHERE id=$1`, [mid]);
    audit(req.user.id, 'moto_desactivada', { id: mid });
    return res.json({ ok: true, modo: 'desactivada', inspecciones: c.n });
  }
  await q(`DELETE FROM motos WHERE id=$1`, [mid]);
  audit(req.user.id, 'moto_borrada', { id: mid });
  res.json({ ok: true, modo: 'definitivo' });
});

r.post('/mensajeros/:id/password', async (req, res) => {
  const uid = id(req.params.id);
  if (!(await ownMessenger(req, uid))) return res.status(404).json({ error: 'Mensajero no encontrado' });
  const pass = String((req.body || {}).password || '');
  if (pass.length < 6) return res.status(400).json({ error: 'La contraseña debe tener al menos 6 caracteres' });
  await q(`UPDATE users SET password_hash=$2, token_version=token_version+1, updated_at=now() WHERE id=$1`, [uid, await bcrypt.hash(pass, 10)]);
  audit(req.user.id, 'password_reseteada', { id: uid });
  res.json({ ok: true });
});

// Borrar: si tiene inspecciones se conserva el historial (registro legal) y solo se retira el usuario.
r.delete('/mensajeros/:id', async (req, res) => {
  const uid = id(req.params.id);
  if (!(await ownMessenger(req, uid))) return res.status(404).json({ error: 'Mensajero no encontrado' });
  const { rows: [c] } = await q(`SELECT count(*) AS n FROM inspections WHERE user_id=$1`, [uid]);
  if (c.n === 0) {
    await q(`DELETE FROM hallazgos WHERE user_id=$1`, [uid]);
    await q(`DELETE FROM users WHERE id=$1 AND role='mensajero'`, [uid]);
    audit(req.user.id, 'mensajero_borrado', { id: uid, modo: 'definitivo' });
    return res.json({ ok: true, modo: 'definitivo' });
  }
  await q(`UPDATE users SET deleted_at=now(), active=false, token_version=token_version+1 WHERE id=$1`, [uid]);
  audit(req.user.id, 'mensajero_borrado', { id: uid, modo: 'historial_conservado', inspecciones: c.n });
  res.json({ ok: true, modo: 'historial_conservado', inspecciones: c.n });
});

// ---------- Inspecciones ----------
function inspFilters(qs, sedes) {
  const { from, to } = clampRange(qs.from, qs.to);
  const where = ['i.fecha BETWEEN $1 AND $2'], params = [from, to];
  if (id(qs.user_id)) { params.push(id(qs.user_id)); where.push(`i.user_id=$${params.length}`); }
  if (['Apto', 'Apto con Observaciones', 'No Apto'].includes(qs.resultado)) { params.push(qs.resultado); where.push(`i.resultado=$${params.length}`); }
  if (qs.tarde === '1') where.push('i.tarde');
  if (s(qs.placa)) { params.push(`%${s(qs.placa).toUpperCase()}%`); where.push(`i.placa LIKE $${params.length}`); }
  const extra = sedeSql('i.sede_id', sedes, params);
  return { where: where.join(' AND ') + extra, params, from, to };
}

r.get('/inspecciones', async (req, res) => {
  const f = inspFilters(req.query, req.sedes);
  const limit = Math.min(Number(req.query.limit) || 50, 200);
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  const [{ rows }, { rows: [t] }] = await Promise.all([
    q(`SELECT i.id, i.fecha, i.hora_local, i.tarde, i.full_name, i.placa, i.resultado, i.tipo_hallazgo, i.fallas, i.hallazgo, s.nombre AS sede,
         i.moto_origen, i.foto_moto_id, (i.foto_moto_id IS NOT NULL)::int + (i.foto_selfie_id IS NOT NULL)::int + cardinality(i.fotos_dano) AS n_fotos
       FROM inspections i LEFT JOIN sedes s ON s.id=i.sede_id WHERE ${f.where} ORDER BY i.fecha DESC, i.hora_local DESC LIMIT ${limit} OFFSET ${offset}`, f.params),
    q(`SELECT count(*) AS n FROM inspections i WHERE ${f.where}`, f.params),
  ]);
  res.json({ total: t.n, rows, rango: { from: f.from, to: f.to } });
});

r.get('/inspecciones/:id', async (req, res) => {
  const { rows } = await q(`
    SELECT i.*, u.documento, u.telefono, u.username, s.nombre AS sede, s.ciudad AS sede_ciudad,
      m.propiedad AS moto_propiedad, m.propietario AS moto_propietario, m.color AS moto_color, m.por_revisar AS moto_por_revisar,
      to_char(i.submitted_at AT TIME ZONE 'America/Bogota', 'YYYY-MM-DD HH24:MI:SS') AS registrado
    FROM inspections i JOIN users u ON u.id=i.user_id LEFT JOIN sedes s ON s.id=i.sede_id LEFT JOIN motos m ON m.id=i.moto_id WHERE i.id=$1`, [id(req.params.id)]);
  if (!rows[0] || !canSede(req, rows[0].sede_id)) return res.status(404).json({ error: 'No encontrada' });
  const { rows: hallazgos } = await q(`SELECT * FROM hallazgos WHERE inspection_id=$1 ORDER BY id`, [rows[0].id]);
  res.json({ ...rows[0], hallazgos, empresa: (await getSettings()).empresa });
});

r.post('/inspecciones/:id/revisar', async (req, res) => {
  const iid = id(req.params.id);
  const { rows: [x] } = await q(`SELECT sede_id FROM inspections WHERE id=$1`, [iid]);
  if (!x || !canSede(req, x.sede_id)) return res.status(404).json({ error: 'No encontrada' });
  await q(`UPDATE inspections SET revisada_por=$2, revisada_at=now() WHERE id=$1`, [iid, req.user.id]);
  audit(req.user.id, 'inspeccion_revisada', { id: iid });
  res.json({ ok: true });
});

r.delete('/inspecciones/:id', async (req, res) => {
  const iid = id(req.params.id);
  const { rows: [x] } = await q(`SELECT sede_id FROM inspections WHERE id=$1`, [iid]);
  if (!x || !canSede(req, x.sede_id)) return res.status(404).json({ error: 'No encontrada' });
  const { rows } = await q(`DELETE FROM inspections WHERE id=$1 RETURNING user_id, fecha`, [iid]);
  audit(req.user.id, 'inspeccion_borrada', { id: iid, ...rows[0] });
  res.json({ ok: true });
});

r.get('/export.xlsx', async (req, res) => {
  const f = inspFilters(req.query, req.sedes);
  await exportXlsx(res, f);
});

// ---------- Hallazgos ----------
r.get('/hallazgos', async (req, res) => {
  const params = [], where = ['true'];
  if (['Abierto', 'En proceso', 'Cerrado'].includes(req.query.estado)) { params.push(req.query.estado); where.push(`h.estado=$${params.length}`); }
  else if (req.query.estado === 'pendientes') where.push(`h.estado<>'Cerrado'`);
  if (req.query.vencidos === '1') { params.push(T.today()); where.push(`h.estado<>'Cerrado' AND h.fecha_compromiso < $${params.length}`); }
  const extra = sedeSql('h.sede_id', req.sedes, params);
  const { rows } = await q(`
    SELECT h.*, u.full_name, s.nombre AS sede, i.fotos_dano, i.foto_moto_id FROM hallazgos h JOIN users u ON u.id=h.user_id
      LEFT JOIN sedes s ON s.id=h.sede_id LEFT JOIN inspections i ON i.id=h.inspection_id
    WHERE ${where.join(' AND ')}${extra}
    ORDER BY (h.estado='Cerrado'), h.fecha_compromiso NULLS LAST, h.id DESC LIMIT 300`, params);
  res.json(rows);
});

r.put('/hallazgos/:id', async (req, res) => {
  const hid = id(req.params.id);
  const { rows: [x] } = await q(`SELECT sede_id FROM hallazgos WHERE id=$1`, [hid]);
  if (!x || !canSede(req, x.sede_id)) return res.status(404).json({ error: 'No encontrado' });
  const b = req.body || {};
  const estado = ['Abierto', 'En proceso', 'Cerrado'].includes(b.estado) ? b.estado : 'Abierto';
  const { rows } = await q(`
    UPDATE hallazgos SET accion_requerida=$2, responsable=$3, fecha_compromiso=$4, estado=$5,
      cerrado_at = CASE WHEN $5='Cerrado' THEN COALESCE(cerrado_at, now()) ELSE NULL END, updated_at=now()
    WHERE id=$1 RETURNING *`,
    [hid, s(b.accion_requerida, 1000), s(b.responsable, 120), d(b.fecha_compromiso), estado]);
  audit(req.user.id, 'hallazgo_editado', { id: hid, estado });
  res.json(rows[0]);
});

// ---------- Ajustes generales ----------
r.get('/ajustes', async (req, res) => {
  const y = Number(T.today().slice(0, 4));
  const fest = [...T.holidays(y).entries(), ...T.holidays(y + 1).entries()].map(([fecha, nombre]) => ({ fecha, nombre }));
  res.json({ settings: await getSettings(), festivos: fest });
});

r.put('/ajustes', superOnly, async (req, res) => {
  const b = req.body || {};
  const cur = await getSettings();
  const hora = HORA.test(b.hora_limite) ? b.hora_limite : cur.hora_limite;
  const dias = Array.isArray(b.dias_laborales) ? [...new Set(b.dias_laborales.map(Number).filter(n => n >= 0 && n <= 6))].sort() : cur.dias_laborales;
  const next = {
    ...cur,
    empresa: b.empresa !== undefined ? (s(b.empresa, 120) || '') : cur.empresa,
    hora_limite: hora,
    dias_laborales: dias,
    usar_festivos: b.usar_festivos !== undefined ? !!b.usar_festivos : cur.usar_festivos,
    dias_no_laborales: Array.isArray(b.dias_no_laborales) ? [...new Set(b.dias_no_laborales.filter(T.isDate))].sort() : cur.dias_no_laborales,
    dias_aviso_docs: Math.min(Math.max(Number(b.dias_aviso_docs) || cur.dias_aviso_docs, 1), 180),
    dias_compromiso_menor: Math.min(Math.max(Number(b.dias_compromiso_menor) || cur.dias_compromiso_menor, 0), 60),
    foto_moto_obligatoria: b.foto_moto_obligatoria !== undefined ? !!b.foto_moto_obligatoria : cur.foto_moto_obligatoria,
    selfie_obligatoria: b.selfie_obligatoria !== undefined ? !!b.selfie_obligatoria : cur.selfie_obligatoria,
    meses_fotos: b.meses_fotos !== undefined ? Math.min(Math.max(Math.round(Number(b.meses_fotos)) || 0, 0), 120) : cur.meses_fotos,
  };
  await saveSettings(next);
  audit(req.user.id, 'ajustes', next);
  res.json(next);
});

r.post('/password', changePassword);

module.exports = r;
