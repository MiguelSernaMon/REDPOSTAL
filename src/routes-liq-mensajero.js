'use strict';
// Liquidación diaria — lado del mensajero (/api/liq). Solo si su sede tiene el módulo activo.
const express = require('express');
const { q, audit } = require('./db');
const T = require('./time');
const S = require('./liq/service');
const { ownPhotos } = require('./fotos');

const r = express.Router();
const err = (res, status, error) => res.status(status).json({ error });

async function activa(user) {
  if (!user.sede_id) return false;
  const { rows: [x] } = await q(`SELECT liquidacion_activa FROM sedes WHERE id=$1`, [user.sede_id]);
  return !!(x && x.liquidacion_activa);
}

// Todas las rutas exigen módulo activo en la sede
r.use(async (req, res, next) => {
  if (!(await activa(req.user))) return res.status(req.path === '/hoy' ? 200 : 403).json(req.path === '/hoy' ? { activa: false } : { error: 'La liquidación no está activa en tu sede' });
  next();
});

/** Liquidación propia, cargada y recalculada. */
async function propia(req, res) {
  const id = Number(req.params.id);
  const { rows: [x] } = await q(`SELECT user_id, estado FROM liquidaciones WHERE id=$1`, [id]);
  if (!x || x.user_id !== req.user.id) { err(res, 404, 'Liquidación no encontrada'); return null; }
  return x;
}
const editable = (res, x) => {
  if (S.EDITABLE_MENSAJERO.includes(x.estado)) return true;
  err(res, 409, x.estado === 'ENVIADA' ? 'Ya la enviaste. Si necesitas corregir algo, pídele al liquidador que te la devuelva.' : 'Esta liquidación ya no se puede editar.');
  return false;
};

/** Lo que ve la app del mensajero. */
function vista(l) {
  return {
    id: l.id, fecha: l.fecha, linea: l.linea, estado: l.estado, esquema: l.esquema, esquema_txt: S.ESQUEMAS[l.esquema].etiqueta,
    lleva_zona: S.ESQUEMAS[l.esquema].llevaZona, zona_id: l.zona_id, zona_nombre: l.zona_nombre, paqueteo_minimo: l.paqueteo_minimo,
    otros_pagos: l.otros_pagos, nota: l.nota,
    servicios_escogidos: (l.conceptos || []).map(c => ({ concepto_id: c.concepto_id, nombre: c.nombre, forma: c.forma, cantidad: c.cantidad, precio: c.precio, origen: c.origen, motivo: c.motivo })), extras: (l.extras || []).map(x => ({ id: x.id, nombre: x.nombre, tipo: x.tipo, efecto: x.efecto, obligatorio: x.obligatorio, ayuda: x.ayuda, valor: x.valor })), foto_obligatoria: l.campos.foto_comprobante, zona_mensajero: l.campos.zona_mensajero, enviada_at: l.enviada_at, aprobada_at: l.aprobada_at,
    operadores: l.operadores.map(o => ({
      ...o,
      transferencias: o.transferencias.map(t => ({ id: t.id, monto: t.monto, canal: t.canal, referencia: t.referencia, hora: t.hora, titular: t.titular, foto_id: t.foto_id, verificacion: t.verificacion, nota: t.nota })),
      veredas: o.veredas.map(v => ({ id: v.id, municipio: v.municipio, direccion: v.direccion, paciente: v.paciente, foto_id: v.foto_id })),
    })),
    resultado: l.resultado, bloqueantes: l.bloqueantes, tarifas: l.tarifas,
  };
}

r.get('/hoy', async (req, res) => {
  const hoy = T.today();
  const { rows: lineas } = await q(`SELECT id, linea, esquema, estado FROM liquidaciones WHERE user_id=$1 AND fecha=$2 AND estado<>'ANULADA' ORDER BY linea`, [req.user.id, hoy]);
  let id = Number(req.query.id) || (lineas[0] && lineas[0].id);
  if (!lineas.length) id = await S.crear(req.user.id, hoy);
  else if (!lineas.some(x => x.id === id)) id = lineas[0].id;
  const l = await S.recalcular(id);
  const todas = lineas.length ? lineas : [{ id, linea: 1, esquema: l.esquema, estado: l.estado }];
  res.json({
    activa: true, fecha: hoy, liquidacion: vista(l),
    lineas: todas.map(x => ({ id: x.id, linea: x.linea, esquema: S.ESQUEMAS[x.esquema].etiqueta, estado: x.estado })),
    zonas: S.ESQUEMAS[l.esquema].llevaZona && !l.zona_id && l.campos.zona_mensajero ? await S.zonasPara(req.user.sede_id, hoy) : [],
    canales: S.CANALES,
    servicios: await S.conceptosSede(req.user.sede_id, hoy),
  });
});

// El mensajero escoge sus ítems y escribe cuántos hizo. El precio lo pone el servidor.
r.put('/:id/servicios', async (req, res) => {
  const lid = Number(req.params.id);
  const x = await propia(req, res); if (!x) return;
  if (!editable(res, x)) return;
  const items = ((req.body || {}).items || []).map(i => ({ concepto_id: i.concepto_id, cantidad: i.cantidad }));
  try { const l = await S.asignarConceptos(lid, items, { userId: req.user.id, origen: 'mensajero' }); res.json(vista(l)); }
  catch (e) { err(res, e.status || 500, e.expose ? e.message : 'Error interno'); }
});

r.get('/historial', async (req, res) => {
  const { rows } = await q(`SELECT id, fecha, linea, esquema, zona_nombre, estado, resultado->>'efectivoNeto' AS neto, resultado->>'totalAPagar' AS pagamos
    FROM liquidaciones WHERE user_id=$1 AND estado<>'ANULADA' ORDER BY fecha DESC, linea LIMIT 30`, [req.user.id]);
  res.json(rows.map(x => ({ ...x, neto: Number(x.neto) || 0, pagamos: Number(x.pagamos) || 0 })));
});

// La zona solo la puede escoger el mensajero si todavía no tiene (luego la cambia el liquidador)
r.put('/:id/zona', async (req, res) => {
  const x = await propia(req, res); if (!x) return;
  if (!editable(res, x)) return;
  const l = await S.cargar(x.id || Number(req.params.id));
  if (!l.campos.zona_mensajero) return err(res, 409, 'La zona la asigna el liquidador. Avísale para que te la ponga.');
  if (l.zona_id || !S.ESQUEMAS[l.esquema].llevaZona) return err(res, 409, 'Tu zona ya está asignada. Si está mal, avísale al liquidador.');
  const zid = Number((req.body || {}).zona_id);
  const zonas = await S.zonasPara(req.user.sede_id, l.fecha);
  if (!zonas.some(z => z.id === zid)) return err(res, 400, 'Elige una zona de la lista');
  const out = await S.asignar(Number(req.params.id), { esquema: l.esquema, zona_id: zid }, req.user.id, 'mensajero');
  res.json(vista(out));
});

r.put('/:id', async (req, res) => {
  const x = await propia(req, res); if (!x) return;
  if (!editable(res, x)) return;
  await S.guardarLineas(Number(req.params.id), (req.body || {}).lineas, { userId: req.user.id, origen: 'mensajero' });
  await S.guardarExtras(Number(req.params.id), (req.body || {}).extras, { userId: req.user.id, origen: 'mensajero' });
  const l = await S.recalcular(Number(req.params.id));
  res.json({ resultado: l.resultado, bloqueantes: l.bloqueantes });
});

r.post('/:id/transferencias', async (req, res) => {
  const x = await propia(req, res); if (!x) return;
  if (!editable(res, x)) return;
  const b = req.body || {}, id = Number(req.params.id);
  const [foto] = await ownPhotos(req.user.id, [b.foto_id]);
  try {
    const monto = await S.addTransferencia(id, b, foto, { userId: req.user.id, origen: 'mensajero' });
    audit(req.user.id, 'liq_transferencia', { liquidacion_id: id, monto });
  } catch (e) { return err(res, e.status || 500, e.expose ? e.message : 'Error interno'); }
  res.status(201).json(vista(await S.recalcular(id)));
});

r.delete('/:id/transferencias/:tid', async (req, res) => {
  const x = await propia(req, res); if (!x) return;
  if (!editable(res, x)) return;
  await S.borrarItem(Number(req.params.id), 'transferencias', Number(req.params.tid), { userId: req.user.id, origen: 'mensajero' });
  res.json(vista(await S.recalcular(Number(req.params.id))));
});

r.post('/:id/veredas', async (req, res) => {
  const x = await propia(req, res); if (!x) return;
  if (!editable(res, x)) return;
  const b = req.body || {}, id = Number(req.params.id);
  const [foto] = await ownPhotos(req.user.id, [b.foto_id]);
  try { await S.addVereda(id, b, foto, { userId: req.user.id, origen: 'mensajero' }); } catch (e) { return err(res, e.status || 500, e.expose ? e.message : 'Error interno'); }
  res.status(201).json(vista(await S.recalcular(id)));
});

r.delete('/:id/veredas/:vid', async (req, res) => {
  const x = await propia(req, res); if (!x) return;
  if (!editable(res, x)) return;
  await S.borrarItem(Number(req.params.id), 'veredas', Number(req.params.vid), { userId: req.user.id, origen: 'mensajero' });
  res.json(vista(await S.recalcular(Number(req.params.id))));
});

r.post('/:id/enviar', async (req, res) => {
  const x = await propia(req, res); if (!x) return;
  if (!editable(res, x)) return;
  const id = Number(req.params.id);
  if ((req.body || {}).lineas) await S.guardarLineas(id, req.body.lineas, { userId: req.user.id, origen: 'mensajero' });
  if ((req.body || {}).extras) await S.guardarExtras(id, req.body.extras, { userId: req.user.id, origen: 'mensajero' });
  const l = await S.recalcular(id);
  if (l.bloqueantes.length) return res.status(400).json({ error: 'Corrige esto antes de enviar', bloqueantes: l.bloqueantes });
  const out = await S.transicion(id, 'enviar', { userId: req.user.id });
  audit(req.user.id, 'liq_enviada', { id, neto: out.resultado && out.resultado.efectivoNeto });
  res.json(vista(out));
});

module.exports = r;
