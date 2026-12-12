/* Panel de liquidación (administradores). Se carga al abrir la pestaña; usa las utilidades de admin.js (window.ADM). */
(function () {
  'use strict';
  const A = window.ADM, { api, esc, fF, h12, qs, toast, modal, closeModal, ask, avatar, thumbUrl, fotoUrl } = A;
  const $ = id => document.getElementById(id);
  const pesos = n => (n < 0 ? '-$' : '$') + Math.abs(Math.round(n || 0)).toLocaleString('es-CO');
  const ESTADO = { EN_DILIGENCIAMIENTO: ['Sin enviar', 'p-na'], ENVIADA: ['Por revisar', 'p-warn'], OBSERVADA: ['Devuelta', 'p-bad'], APROBADA: ['Aprobada', 'p-ok'], ANULADA: ['Anulada', 'p-na'] };
  const SEM = { ROJA: ['🔴', 'Alertas rojas'], AMARILLA: ['🟡', 'Revisar'], LIMPIA: ['🟢', 'Limpia'] };
  const estado = e => `<span class="pill ${ESTADO[e][1]}">${ESTADO[e][0]}</span>`;
  const S = { fecha: null, filtro: 'todas', vista: 'dia', cfg: null };

  async function render() {
    const main = A.main();
    S.fecha = S.fecha || A.meta().hoy.date;
    if (S.vista === 'config') return config();
    main.innerHTML = '<p class="muted">Cargando…</p>';
    const [d, cfg] = await Promise.all([api('GET', '/api/admin/liq/dia?' + qs({ fecha: S.fecha })), loadCfg()]);
    const r = d.resumen, hoy = A.meta().hoy.date;
    const ninguna = !cfg.sedes.some(x => x.liquidacion_activa);
    main.innerHTML = `
      ${ninguna ? `<div class="banner b-info">💡 La liquidación está <b>apagada</b> para los mensajeros en todas tus sedes. Puedes crear y revisar liquidaciones aquí; cuando quieras que ellos la llenen desde su celular, actívala por sede en <a href="#" id="goCfg2">Configuración</a>.</div>` : ''}
      <div class="bar">
        <div class="daynav"><button class="btn sm sec" id="dPrev" aria-label="Día anterior">‹</button>
          <label class="f"><span>Día</span><input type="date" id="dF" value="${S.fecha}" max="${hoy}"></label>
          <button class="btn sm sec" id="dNext" aria-label="Día siguiente" ${S.fecha >= hoy ? 'disabled' : ''}>›</button>
          ${S.fecha !== hoy ? '<button class="btn sm sec" id="dHoy">Hoy</button>' : ''}</div>
        <span class="grow"></span>
        <button class="btn sm sec" id="rf">↻ Actualizar</button>
        <button class="btn sm sec" id="xD">⬇ Excel del día</button>
        <button class="btn sm sec" id="xP">⬇ Excel por fechas</button>
        <button class="btn sm sec" id="goCfg">⚙️ Configuración</button>
      </div>
      <div class="kpis">
        <div class="kpi"><div class="v">${r.lineas}</div><div class="l">Liquidaciones del día</div></div>
        <div class="kpi ${r.enviadas ? 'warn' : ''}"><div class="v">${r.enviadas}</div><div class="l">Por revisar · 🔴 ${r.rojas} 🟡 ${r.amarillas} 🟢 ${r.limpias}</div></div>
        <div class="kpi ok"><div class="v">${r.aprobadas}</div><div class="l">Aprobadas</div></div>
        <div class="kpi ${r.sin_iniciar + r.sin_enviar ? 'bad' : ''}"><div class="v">${r.sin_iniciar + r.sin_enviar}</div><div class="l">Sin enviar${r.sin_iniciar ? ` (${r.sin_iniciar} sin empezar)` : ''}</div></div>
        <div class="kpi"><div class="v">${pesos(r.neto)}</div><div class="l">Efectivo a recibir</div></div>
        <div class="kpi"><div class="v">${pesos(r.pagamos)}</div><div class="l">A pagar a mensajeros · ${r.gestionados} paquetes</div></div>
      </div>
      <div class="bar">
        <div class="chips" id="flt">${[['todas', 'Todas'], ['revisar', `Por revisar (${r.enviadas})`], ['rojas', `🔴 Rojas (${r.rojas})`], ['sin', `Sin enviar (${r.sin_iniciar + r.sin_enviar + r.observadas})`], ['aprobadas', `Aprobadas (${r.aprobadas})`]]
          .map(([k, t]) => `<button class="chip ${S.filtro === k ? 'on' : ''}" data-f="${k}">${t}</button>`).join('')}</div>
        <span class="grow"></span>
        ${r.aprobables ? `<button class="btn" id="lote">✅ Aprobar las ${r.aprobables} sin alertas rojas</button>` : ''}
      </div>
      <div class="card" style="padding:0"><div class="tscroll" id="tbl"></div></div>`;
    const draw = () => { $('tbl').innerHTML = tabla(d); bindTabla(d); };
    draw();
    main.querySelectorAll('[data-f]').forEach(b => b.onclick = () => { S.filtro = b.dataset.f; main.querySelectorAll('[data-f]').forEach(x => x.classList.toggle('on', x === b)); draw(); });
    const setF = f => { S.fecha = f; render(); };
    $('dF').onchange = e => e.target.value && setF(e.target.value);
    $('dPrev').onclick = () => setF(A.addDays(S.fecha, -1));
    $('dNext').onclick = () => setF(A.addDays(S.fecha, 1));
    if ($('dHoy')) $('dHoy').onclick = () => setF(hoy);
    $('rf').onclick = render;
    $('goCfg').onclick = () => { S.vista = 'config'; render(); };
    if ($('goCfg2')) $('goCfg2').onclick = e => { e.preventDefault(); S.vista = 'config'; render(); };
    $('xD').onclick = () => { location.href = '/api/admin/liq/export/dia.xlsx?' + qs({ fecha: S.fecha, sede_id: A.sede() }); };
    $('xP').onclick = excelPeriodo;
    if ($('lote')) $('lote').onclick = async () => {
      const ok = await ask({ tone: 'ok', icon: '✅', title: `¿Aprobar ${r.aprobables} liquidaciones?`, message: 'Se aprueban las enviadas que no tienen alertas rojas ni problemas sin resolver. Las amarillas también se aprueban: revísalas antes si quieres.', confirmText: 'Sí, aprobar' });
      if (!ok) return;
      try { const x = await api('POST', '/api/admin/liq/aprobar-lote' + (A.sede() ? '?sede_id=' + A.sede() : ''), { fecha: S.fecha }); toast(`${x.aprobadas} aprobadas${x.no_aprobadas ? ` · ${x.no_aprobadas} quedaron para revisar` : ''}`, 4000); render(); }
      catch (e) { toast(e.message); }
    };
    A.setTimer(() => { if (!document.hidden && A.tab() === 'liquidacion' && S.vista === 'dia' && $('modal').classList.contains('hidden')) render().catch(() => {}); }, 90000);
  }

  async function loadCfg(force) { if (!S.cfg || force) S.cfg = await api('GET', '/api/admin/liq/config'); return S.cfg; }

  function tabla(d) {
    const multi = A.multiSede();
    const f = S.filtro;
    const filas = d.filas.filter(x => x.estado !== 'ANULADA' || f === 'todas').filter(x =>
      f === 'todas' ? true : f === 'revisar' ? x.estado === 'ENVIADA' : f === 'rojas' ? x.semaforo === 'ROJA' && x.estado === 'ENVIADA'
        : f === 'sin' ? ['EN_DILIGENCIAMIENTO', 'OBSERVADA'].includes(x.estado) : x.estado === 'APROBADA');
    // Orden: por revisar con rojas primero
    const peso = x => (x.estado === 'ENVIADA' ? (x.semaforo === 'ROJA' ? 0 : x.semaforo === 'AMARILLA' ? 1 : 2) : x.estado === 'OBSERVADA' ? 3 : x.estado === 'EN_DILIGENCIAMIENTO' ? 4 : 5);
    filas.sort((a, b) => peso(a) - peso(b) || a.nombre.localeCompare(b.nombre));
    const sin = f === 'todas' || f === 'sin' ? d.sin_iniciar : [];
    if (!filas.length && !sin.length) return '<div class="empty">No hay liquidaciones con este filtro.</div>';
    return `<table class="t lqtab"><thead><tr><th></th><th>Mensajero</th>${multi ? '<th>Sede</th>' : ''}<th>Jornada</th><th class="num">Paquetes</th><th class="num">Extras</th><th class="num">Le pagamos</th><th class="num">Entrega</th><th>Estado</th></tr></thead><tbody>
      ${filas.map(x => `<tr class="click ${x.estado === 'ANULADA' ? 'off' : ''}" data-id="${x.id}">
        <td title="${SEM[x.semaforo] ? SEM[x.semaforo][1] : ''}">${x.estado === 'APROBADA' || x.estado === 'ANULADA' ? '' : (SEM[x.semaforo] || [''])[0]}</td>
        <td><div class="who">${avatar({ foto_id: x.foto_id, full_name: x.nombre }, 'sm')}<div><b>${esc(x.nombre)}</b>${x.linea > 1 ? ` <span class="pill p-na">Línea ${x.linea}</span>` : ''}
          ${x.alertas.length && x.estado !== 'APROBADA' ? `<div class="small muted lqal">${esc(x.alertas.slice(0, 2).map(a => a.mensaje).join(' · '))}${x.alertas.length > 2 ? ` (+${x.alertas.length - 2})` : ''}</div>` : ''}</div></div></td>
        ${multi ? `<td>${esc(x.sede || '')}</td>` : ''}
        <td>${esc(x.esquema_txt)}${x.zona ? `<div class="small muted">${esc(x.zona)}</div>` : ''}</td>
        <td class="num">${x.gestionados}${x.zona ? `<div class="small muted">mín. ${x.minimo}${x.minimo_especial ? '*' : ''}</div>` : ''}</td>
        <td class="num">${x.extras || ''}</td>
        <td class="num">${pesos(x.pagamos)}</td>
        <td class="num"><b class="${x.neto < 0 ? 'neg' : ''}">${pesos(x.neto)}</b></td>
        <td>${estado(x.estado)}</td></tr>`).join('')}
      ${sin.map(u => `<tr class="lqsin"><td>⚪</td><td><div class="who">${avatar(u, 'sm')}<div><b>${esc(u.full_name)}</b><div class="small muted">${u.activa ? 'No ha empezado su liquidación' : 'Sin liquidación · la llena el liquidador'}</div></div></div></td>${multi ? `<td>${esc(u.sede || '')}</td>` : ''}
        <td colspan="6"><div class="actions" style="justify-content:flex-start;margin:0"><button class="btn sm sec" data-crear="${u.id}">✏️ Llenarla yo</button><button class="btn sm sec" data-nolab="${u.id}">🛌 No laboró</button></div></td></tr>`).join('')}
      </tbody></table>`;
  }
  function bindTabla(d) {
    $('tbl').querySelectorAll('tr[data-id]').forEach(tr => tr.onclick = () => revisar(Number(tr.dataset.id)));
    $('tbl').querySelectorAll('[data-crear]').forEach(b => b.onclick = async () => {
      try { const x = await api('POST', '/api/admin/liq/crear', { user_id: Number(b.dataset.crear), fecha: S.fecha }); revisar(x.id); } catch (e) { toast(e.message); }
    });
    $('tbl').querySelectorAll('[data-nolab]').forEach(b => b.onclick = async () => {
      const u = d.sin_iniciar.find(x => String(x.id) === b.dataset.nolab);
      const ok = await ask({ tone: 'info', icon: '🛌', title: `¿${u.full_name} no laboró el ${fF(S.fecha)}?`, message: 'Queda aprobada en $0. Si luego aparece que sí trabajó, puedes reabrirla.', confirmText: 'Sí, no laboró' });
      if (!ok) return;
      try { await api('POST', '/api/admin/liq/crear', { user_id: u.id, fecha: S.fecha, esquema: 'NO_LABORO' }); toast('Marcado como no laboró'); render(); } catch (e) { toast(e.message); }
    });
  }

  async function excelPeriodo() {
    const hoy = A.meta().hoy.date;
    const b = modal(`<h2>⬇ Excel de liquidación por fechas</h2>
      <div class="fgrid"><label class="f"><span>Desde</span><input type="date" id="xF" value="${hoy.slice(0, 8)}01" max="${hoy}"></label>
      <label class="f"><span>Hasta</span><input type="date" id="xT" value="${hoy}" max="${hoy}"></label></div>
      <p class="small muted">Trae una hoja de resumen por mensajero, el detalle de cada liquidación (con columnas por operador) y todas las transferencias. No incluye las anuladas.</p>
      <div class="actions"><button class="btn sec" id="xC">Cancelar</button><button class="btn" id="xG">Descargar</button></div>`);
    b.querySelector('#xC').onclick = closeModal;
    b.querySelector('#xG').onclick = () => { location.href = '/api/admin/liq/export/periodo.xlsx?' + qs({ from: $('xF').value, to: $('xT').value, sede_id: A.sede() }); closeModal(); };
  }

  // =====================================================================
  // REVISIÓN DE UNA LIQUIDACIÓN
  // =====================================================================
  async function revisar(id) {
    let l;
    try { l = await api('GET', '/api/admin/liq/' + id); } catch (e) { return toast(e.message); }
    const cfg = await loadCfg();
    const r = l.resultado || {}, abierta = !['APROBADA', 'ANULADA'].includes(l.estado);
    const alertas = [...(l.bloqueantes || []).map(b => ({ ...b, severidad: 'BLOQ' })), ...(l.alertas || [])];
    const recOps = l.operadores.filter(o => o.maneja_recaudo);
    const trs = l.operadores.flatMap(o => o.transferencias.map(t => ({ ...t, op: o.nombre })));
    const ves = l.operadores.flatMap(o => o.veredas.map(v => ({ ...v, op: o.nombre })));
    const b = modal(`
      <div class="pf-head">${avatar({ foto_id: l.user_foto, full_name: l.full_name })}
        <div class="pf-id"><h2>${esc(l.full_name)}</h2><div class="muted">${fF(l.fecha)}${l.linea > 1 ? ' · línea ' + l.linea : ''}${l.sede ? ' · ' + esc(l.sede) : ''}</div>
          <div class="pf-tags">${estado(l.estado)} ${abierta && SEM[l.semaforo] ? `<span class="pill p-na">${SEM[l.semaforo][0]} ${SEM[l.semaforo][1]}</span>` : ''}
          ${l.enviada_at ? `<span class="pill p-na">Enviada ${new Date(l.enviada_at).toLocaleTimeString('es-CO', { timeZone: 'America/Bogota', hour: 'numeric', minute: '2-digit' })}</span>` : ''}
          ${l.aprobada_por_nombre ? `<span class="pill p-ok">Aprobó ${esc(l.aprobada_por_nombre)}</span>` : ''}</div></div>
        <div class="pf-act"><button class="btn sm sec" id="lPr">🖨 Imprimir</button><button class="btn sm sec" id="lLn">＋ Otra línea</button></div></div>
      ${l.nota && l.estado !== 'APROBADA' ? `<div class="banner ${l.estado === 'ANULADA' ? 'b-bad' : 'b-warn'}">${l.estado === 'ANULADA' ? 'Motivo de anulación' : 'Nota'}: ${esc(l.nota)}</div>` : ''}
      ${alertas.length && abierta ? `<div class="lqalerts">${alertas.map(a => `<div class="al ${a.severidad === 'AMARILLA' ? 'media' : 'alta'}"><div class="w"><div class="tt">${a.severidad === 'BLOQ' ? '⛔ No se puede aprobar' : a.severidad === 'ROJA' ? '🔴 Alerta' : '🟡 Revisar'}</div><div>${esc(a.mensaje)}</div></div><span class="muted small">${esc(a.codigo)}</span></div>`).join('')}</div>` : ''}

      <div class="lqgrid">
        <div class="card"><h3>Jornada</h3>
          <form id="asg"><div class="fgrid">
            <label class="f"><span>Tipo de jornada</span><select name="esquema" ${abierta ? '' : 'disabled'}>${cfg.esquemas.map(e => `<option value="${e.valor}" ${l.esquema === e.valor ? 'selected' : ''}>${esc(e.etiqueta)}</option>`).join('')}</select></label>
            <label class="f zf"><span>Zona</span><select name="zona_id" ${abierta ? '' : 'disabled'}><option value="">Sin zona</option>${l.zonas.map(z => `<option value="${z.id}" data-min="${z.paqueteo_minimo}" ${l.zona_id === z.id ? 'selected' : ''}>${esc(z.nombre)} (mín. ${z.paqueteo_minimo})</option>`).join('')}</select></label>
            <label class="f zf"><span>Mínimo de paquetes</span><input type="number" name="minimo" min="0" max="500" value="${l.paqueteo_minimo}" ${abierta ? '' : 'disabled'}></label>
            <label class="f zf mm ${l.minimo_motivo ? '' : 'hidden'}"><span>Motivo del mínimo especial</span><input type="text" name="minimo_motivo" maxlength="200" value="${esc(l.minimo_motivo || '')}" ${abierta ? '' : 'disabled'}></label>
            <label class="f"><span>Otros pagos (bonos, auxilios)</span><input type="number" name="otros_pagos" min="0" step="1" value="${l.otros_pagos || 0}" ${abierta ? '' : 'disabled'}></label>
            <label class="f om ${l.otros_pagos ? '' : 'hidden'}"><span>Motivo del pago</span><input type="text" name="otros_motivo" maxlength="200" value="${esc(l.otros_motivo || '')}" ${abierta ? '' : 'disabled'}></label>
          </div>${abierta ? '<div class="actions" style="margin-top:0"><button class="btn sm" id="asgOk" disabled>Guardar cambios</button></div>' : ''}</form>
        </div>
        <div class="card lqsum"><h3>Resultado</h3>
          <div class="lqbig2 ${r.efectivoNeto < 0 ? 'neg' : ''}"><span>${r.efectivoNeto < 0 ? 'La empresa le debe' : 'Debe entregar en efectivo'}</span><b>${pesos(Math.abs(r.efectivoNeto))}</b></div>
          <table class="t">
            <tr><td>Paquetes gestionados</td><td class="num">${r.gestionadosTotales}</td></tr>
            ${['RUTA_ESTANDAR', 'PRIORITARIO'].includes(l.esquema) ? `<tr><td>Extras sobre el mínimo (${l.paqueteo_minimo})</td><td class="num">${r.extrasAPagar}</td></tr>` : ''}
            <tr><td>Pago paquetes: ${r.paquetesPagables} × ${pesos(r.tarifaAplicada)}</td><td class="num">${pesos(r.pagoPaquetes)}</td></tr>
            ${r.veredasTotales ? `<tr><td>Veredas: ${r.veredasTotales} × ${pesos(l.tarifas.vereda)}</td><td class="num">${pesos(r.pagoVeredas)}</td></tr>` : ''}
            ${l.otros_pagos ? `<tr><td>Otros pagos${l.otros_motivo ? ` <span class="muted small">(${esc(l.otros_motivo)})</span>` : ''}</td><td class="num">${pesos(l.otros_pagos)}</td></tr>` : ''}
            <tr><td><b>Total a pagarle</b></td><td class="num"><b>${pesos(r.totalAPagar)}</b></td></tr>
            <tr><td>Efectivo recaudado (sin transferencias)</td><td class="num">${pesos(r.recaudoTotal)}</td></tr>
          </table></div>
      </div>

      <div class="card"><h3>📦 Planilla y dinero por operador</h3><form id="pl"><div class="tscroll"><table class="t lqpl">
        <thead><tr><th>Operador</th><th class="num">Planilla</th><th class="num">Devueltos</th><th class="num">Dobles</th><th class="num">En oficina</th><th class="num">Gestionados</th><th class="num">Domicilios</th><th class="num">Cuotas</th><th class="num">Transf.</th><th class="num">Efectivo</th><th class="num">Veredas</th></tr></thead>
        <tbody>${l.operadores.map(o => {
          const tr = o.transferencias.reduce((a, t) => a + t.monto, 0), g = o.planilla.total - o.planilla.dobles - o.planilla.dejados;
          const n = (k, v, ok, money) => !ok ? '—' : abierta ? `<input type="number" min="0" ${money ? 'step="1" class="m"' : ''} data-op="${o.id}" data-k="${k}" value="${v}">` : (money ? pesos(v) : v);
          return `<tr><td><b>${esc(o.nombre)}</b></td><td class="num">${n('total', o.planilla.total, true)}</td><td class="num">${n('devoluciones', o.planilla.devoluciones, o.maneja_desglose)}</td><td class="num">${n('dobles', o.planilla.dobles, o.maneja_desglose)}</td><td class="num">${n('dejados', o.planilla.dejados, o.maneja_desglose)}</td><td class="num"><b>${g}</b></td>
            <td class="num">${n('domicilios', o.recaudo.domicilios, o.maneja_recaudo, true)}</td><td class="num">${n('cuotas', o.recaudo.cuotas, o.maneja_recaudo, true)}</td><td class="num">${o.maneja_recaudo ? pesos(tr) : '—'}</td><td class="num">${o.maneja_recaudo ? pesos(o.recaudo.domicilios + o.recaudo.cuotas - tr) : '—'}</td><td class="num">${o.maneja_veredas ? o.veredas.length : '—'}</td></tr>`;
        }).join('')}</tbody></table></div>${abierta ? '<div class="actions" style="margin-top:6px"><span class="small muted" style="flex:1;align-self:center">Domicilios = todo lo cobrado, incluidas las transferencias.</span><button class="btn sm" id="plOk" disabled>Guardar planilla</button></div>' : ''}</form></div>

      ${recOps.length ? `<div class="card"><h3>📲 Transferencias (${trs.length})</h3>${trs.length ? `<div class="lqtrs">${trs.map(t => `
        <div class="lqtr ${t.verificacion.toLowerCase()}">
          ${t.foto_id ? `<a href="${fotoUrl(t.foto_id)}" target="_blank" rel="noopener"><img src="${thumbUrl(t.foto_id)}" alt="Comprobante" loading="lazy"></a>` : '<span class="lqnof">Sin foto</span>'}
          <div class="w"><b>${pesos(t.monto)}</b> · ${esc(t.canal)} <span class="muted small">${esc(t.op)}</span>
            <div class="small">Ref. <b>${esc(t.referencia)}</b>${t.hora ? ' · ' + h12(t.hora) : ''}${t.titular ? ' · ' + esc(t.titular) : ''}</div>
            ${t.verificacion === 'RECHAZADA' ? `<div class="small" style="color:var(--bad)">Rechazada: ${esc(t.nota || '')}</div>` : t.verificacion === 'VERIFICADA' ? '<div class="small" style="color:var(--ok)">✔ Verificada</div>' : ''}
            ${abierta ? `<div class="actions" style="justify-content:flex-start;margin-top:6px">
              ${t.verificacion !== 'VERIFICADA' ? `<button class="btn sm sec" data-ver="${t.id}">✔ Verificada</button>` : ''}
              ${t.verificacion !== 'RECHAZADA' ? `<button class="btn sm sec" data-rech="${t.id}">✖ Rechazar</button>` : ''}
              ${t.verificacion !== 'PENDIENTE' ? `<button class="btn sm sec" data-pend="${t.id}">Pendiente</button>` : ''}
              <button class="btn sm sec" data-tdel="${t.id}" title="Borrar">🗑</button></div>` : ''}
          </div></div>`).join('')}</div>` : '<p class="muted small">No registró transferencias.</p>'}${abierta ? '<div class="actions" style="justify-content:flex-start"><button class="btn sm sec" id="addTr">＋ Agregar transferencia</button></div>' : ''}</div>` : ''}

      ${ves.length || (abierta && l.operadores.some(o => o.maneja_veredas)) ? `<div class="card"><h3>🏡 Veredas (${ves.length})</h3>${ves.length ? `<table class="t">${ves.map(v => `<tr><td>${v.foto_id ? `<a href="${fotoUrl(v.foto_id)}" target="_blank" rel="noopener"><img class="lqvimg" src="${thumbUrl(v.foto_id)}" alt=""></a>` : ''}</td><td><b>${esc(v.municipio)}</b></td><td>${esc(v.direccion || '')}</td><td>${esc(v.paciente || '')}</td><td class="muted small">${esc(v.op)}</td>${abierta ? `<td><button class="btn sm sec" data-vdel="${v.id}" title="Borrar">🗑</button></td>` : ''}</tr>`).join('')}</table>` : ''}
        ${abierta ? '<div class="actions" style="justify-content:flex-start"><button class="btn sm sec" id="addVe">＋ Agregar vereda</button></div>' : ''}</div>` : ''}

      ${l.historial && l.historial.length ? `<details class="card"><summary><b>Historial</b></summary><ul class="list small">${l.historial.map(h => `<li><span>${esc(histTxt(h))}</span><span class="muted">${esc(h.full_name || '')} · ${new Date(h.created_at).toLocaleString('es-CO', { timeZone: 'America/Bogota', dateStyle: 'short', timeStyle: 'short' })}</span></li>`).join('')}</ul></details>` : ''}

      <div class="actions lqacts">
        ${l.estado !== 'ANULADA' ? '<button class="btn sm danger" id="lAn">Anular</button>' : ''}
        ${['APROBADA', 'ANULADA'].includes(l.estado) ? '<button class="btn sm sec" id="lRe">↺ Reabrir</button>' : ''}
        <span class="grow" style="flex:1"></span>
        ${l.estado === 'ENVIADA' ? '<button class="btn sec" id="lOb">↩️ Devolver para corregir</button>' : ''}
        ${abierta ? `<button class="btn" id="lAp" ${l.bloqueantes.length ? 'disabled title="Tiene problemas sin resolver"' : ''}>✅ Aprobar</button>` : ''}
      </div>`, true);

    const reopen = () => revisar(id).then(() => render().catch(() => {}));
    // Jornada: mostrar/ocultar campos según el tipo y habilitar "Guardar"
    const f = b.querySelector('#asg');
    const sync = () => {
      const lleva = cfg.esquemas.find(e => e.valor === f.esquema.value).llevaZona;
      f.querySelectorAll('.zf').forEach(x => x.classList.toggle('hidden', !lleva || (x.classList.contains('mm') && !mmVisible())));
      f.querySelector('.om').classList.toggle('hidden', !(Number(f.otros_pagos.value) > 0));
    };
    const zonaMin = () => { const o = f.zona_id.selectedOptions[0]; return o && o.dataset.min != null ? Number(o.dataset.min) : 0; };
    const mmVisible = () => f.zona_id.value && Number(f.minimo.value) !== zonaMin();
    sync();
    if (abierta) {
      f.oninput = f.onchange = e => {
        if (e && e.target === f.zona_id) f.minimo.value = zonaMin();
        sync(); b.querySelector('#asgOk').disabled = false;
      };
      f.onsubmit = async e => {
        e.preventDefault();
        const x = A.formData(f);
        const body = { esquema: x.esquema, zona_id: x.zona_id ? Number(x.zona_id) : null, otros_pagos: Number(x.otros_pagos) || 0, otros_motivo: x.otros_motivo };
        if (mmVisible()) { body.minimo = Number(x.minimo); body.minimo_motivo = x.minimo_motivo; }
        try { await api('PUT', `/api/admin/liq/${id}/asignar`, body); toast('Cambios guardados'); reopen(); } catch (er) { toast(er.message, 4000); }
      };
    }
    // Planilla (el liquidador la llena o corrige)
    const pl = b.querySelector('#pl');
    if (abierta) {
      pl.oninput = () => { b.querySelector('#plOk').disabled = false; };
      pl.onsubmit = async e => {
        e.preventDefault();
        const lineas = l.operadores.map(o => {
          const v = k => { const i = pl.querySelector(`[data-op="${o.id}"][data-k="${k}"]`); return i ? Math.max(0, Math.round(Number(i.value) || 0)) : 0; };
          return { operador_id: o.id, total: v('total'), devoluciones: v('devoluciones'), dobles: v('dobles'), dejados: v('dejados'), domicilios: v('domicilios'), cuotas: v('cuotas') };
        });
        try { await api('PUT', `/api/admin/liq/${id}/lineas`, { lineas }); toast('Planilla guardada'); reopen(); } catch (er) { toast(er.message); }
      };
    }
    const borrar = async (kind, sub, txt) => {
      if (!(await ask({ tone: 'danger', title: txt, confirmText: 'Sí, borrar' }))) return revisar(id);
      try { await api('DELETE', `/api/admin/liq/${id}/${kind}/${sub}`); reopen(); } catch (e) { toast(e.message); }
    };
    b.querySelectorAll('[data-tdel]').forEach(x => x.onclick = () => borrar('transferencias', x.dataset.tdel, '¿Borrar esta transferencia?'));
    b.querySelectorAll('[data-vdel]').forEach(x => x.onclick = () => borrar('veredas', x.dataset.vdel, '¿Borrar esta vereda?'));
    if (b.querySelector('#addTr')) b.querySelector('#addTr').onclick = () => addItem(l, 'transferencia');
    if (b.querySelector('#addVe')) b.querySelector('#addVe').onclick = () => addItem(l, 'vereda');
    // Transferencias
    const verif = async (tid, v, nota) => { try { await api('PUT', '/api/admin/liq/transferencias/' + tid, { verificacion: v, nota }); reopen(); } catch (e) { toast(e.message); } };
    b.querySelectorAll('[data-ver]').forEach(x => x.onclick = () => verif(x.dataset.ver, 'VERIFICADA'));
    b.querySelectorAll('[data-pend]').forEach(x => x.onclick = () => verif(x.dataset.pend, 'PENDIENTE'));
    b.querySelectorAll('[data-rech]').forEach(x => x.onclick = async () => {
      const nota = await ask({ tone: 'danger', title: 'Rechazar transferencia', message: 'El mensajero tendrá que borrarla y registrarla bien antes de poder enviar. Si ya la envió, devuélvesela para corregir.', input: { label: '¿Por qué la rechazas?', placeholder: 'Ej: no aparece en la cuenta' }, validate: v => v ? '' : 'Escribe el motivo', confirmText: 'Rechazar' });
      if (nota) verif(x.dataset.rech, 'RECHAZADA', nota);
    });
    // Acciones
    const accion = async (path, body, msg) => { try { await api('POST', `/api/admin/liq/${id}/${path}`, body || {}); toast(msg); closeModal(); render(); } catch (e) { toast(e.message, 5000); } };
    if (b.querySelector('#lAp')) b.querySelector('#lAp').onclick = async () => {
      const rojas = (l.alertas || []).filter(a => a.severidad === 'ROJA');
      if (rojas.length) {
        const ok = await ask({ tone: 'warn', title: 'Tiene alertas rojas', message: '¿Ya las revisaste y aun así quieres aprobarla?', items: rojas.map(a => a.codigo), confirmText: 'Sí, aprobar' });
        if (!ok) return;
      }
      accion('aprobar', {}, 'Liquidación aprobada');
    };
    if (b.querySelector('#lOb')) b.querySelector('#lOb').onclick = async () => {
      const nota = await ask({ tone: 'warn', icon: '↩️', title: 'Devolver al mensajero', message: 'La verá en su celular con tu mensaje y podrá corregir y volver a enviar.', input: { label: '¿Qué debe corregir?', placeholder: 'Ej: revisa las devoluciones de Helpharma' }, validate: v => v ? '' : 'Escribe qué debe corregir', confirmText: 'Devolver' });
      if (nota) accion('observar', { nota }, 'Devuelta al mensajero');
    };
    if (b.querySelector('#lAn')) b.querySelector('#lAn').onclick = async () => {
      const nota = await ask({ tone: 'danger', title: 'Anular liquidación', message: 'No cuenta en los totales ni en los Excel. Puedes reabrirla después.', input: { label: 'Motivo', placeholder: 'Ej: registrada por error' }, validate: v => v ? '' : 'Escribe el motivo', confirmText: 'Anular' });
      if (nota) accion('anular', { nota }, 'Liquidación anulada');
    };
    if (b.querySelector('#lRe')) b.querySelector('#lRe').onclick = async () => {
      const nota = await ask({ tone: 'warn', title: 'Reabrir liquidación', message: 'Vuelve a quedar "por revisar" y se recalcula con las tarifas de esa fecha.', input: { label: 'Motivo', placeholder: 'Ej: faltaba una vereda' }, validate: v => v ? '' : 'Escribe el motivo', confirmText: 'Reabrir' });
      if (nota) accion('reabrir', { nota }, 'Liquidación reabierta');
    };
    b.querySelector('#lPr').onclick = () => A.printDoc({ tipo: 'liquidacion', id });
    b.querySelector('#lLn').onclick = async () => {
      const ok = await ask({ tone: 'info', icon: '＋', title: 'Agregar otra línea', message: `Para cuando ${l.full_name} trabajó en dos jornadas distintas el mismo día (por ejemplo, ruta y apoyo externo). Cada línea se liquida aparte.`, confirmText: 'Agregar línea' });
      if (!ok) return;
      try { const x = await api('POST', '/api/admin/liq/crear', { user_id: l.user_id, fecha: l.fecha }); revisar(x.id); render(); } catch (e) { toast(e.message); }
    };
  }
  /** Formulario para que el liquidador agregue una transferencia o una vereda. Vuelve a la revisión al terminar. */
  function addItem(l, kind) {
    const tr = kind === 'transferencia', cfg = S.cfg;
    const ops = l.operadores.filter(o => tr ? o.maneja_recaudo : o.maneja_veredas);
    const b = modal(`<h2>${tr ? '📲 Agregar transferencia' : '🏡 Agregar vereda'} · ${esc(l.full_name)}</h2><form id="itf"><div class="fgrid">
      <label class="f"><span>Operador</span><select name="operador_id">${ops.map(o => `<option value="${o.id}">${esc(o.nombre)}</option>`).join('')}</select></label>
      ${tr ? `<label class="f"><span>Valor</span><input type="number" name="monto" min="1" step="1" required></label>
        <label class="f"><span>Canal</span><select name="canal">${cfg.canales.map(c => `<option value="${c.valor}">${esc(c.etiqueta)}</option>`).join('')}</select></label>
        <label class="f"><span>Referencia</span><input type="text" name="referencia" required maxlength="60"></label>
        <label class="f"><span>Hora</span><input type="time" name="hora"></label>
        <label class="f"><span>Quién pagó (opcional)</span><input type="text" name="titular" maxlength="80"></label>`
      : `<label class="f"><span>Municipio o vereda</span><input type="text" name="municipio" required maxlength="80"></label>
        <label class="f"><span>Dirección</span><input type="text" name="direccion" maxlength="120"></label>
        <label class="f"><span>Paciente</span><input type="text" name="paciente" maxlength="80"></label>`}
      </div>
      <label class="f"><span>${tr ? 'Foto del comprobante (obligatoria)' : 'Foto (opcional)'}</span><input type="file" name="foto" accept="image/*" ${tr ? 'required' : ''}></label>
      <div class="actions"><button type="button" class="btn sec" id="itc">Cancelar</button><button class="btn" id="itok">Guardar</button></div></form>`);
    b.querySelector('#itc').onclick = () => revisar(l.id);
    b.querySelector('#itf').onsubmit = async e => {
      e.preventDefault();
      const f = e.target, x = A.formData(f), file = f.foto.files[0], ok = b.querySelector('#itok');
      ok.disabled = true; ok.textContent = 'Guardando…';
      try {
        const foto_id = file ? await A.uploadPhoto(file, tr ? 'comprobante' : 'vereda') : null;
        delete x.foto;
        await api('POST', `/api/admin/liq/${l.id}/${tr ? 'transferencias' : 'veredas'}`, { ...x, operador_id: Number(x.operador_id), monto: Number(x.monto), foto_id });
        toast(tr ? 'Transferencia agregada' : 'Vereda agregada'); revisar(l.id); render().catch(() => {});
      } catch (er) { toast(er.message, 4000); ok.disabled = false; ok.textContent = 'Guardar'; }
    };
  }

  const HIST = { liq_enviada: 'Enviada por el mensajero', liq_aprobar: 'Aprobada', liq_observar: 'Devuelta', liq_anular: 'Anulada', liq_reabrir: 'Reabierta', liq_asignacion: 'Cambio de jornada/zona', liq_verificacion: 'Transferencia revisada', liq_transferencia: 'Transferencia registrada', liq_linea_creada: 'Creada por el administrador', liq_datos_editados: 'Datos corregidos por el liquidador' };
  const histTxt = h => (HIST[h.action] || h.action) + (h.detail && h.detail.nota ? ': ' + h.detail.nota : h.detail && h.detail.verificacion ? ': ' + h.detail.verificacion.toLowerCase() : '');

  // =====================================================================
  // CONFIGURACIÓN
  // =====================================================================
  async function config() {
    const main = A.main(), sup = A.meta().usuario.super_admin;
    const c = await loadCfg(true);
    const TK = Object.keys(c.tarifa_txt);
    main.innerHTML = `<div class="bar"><button class="btn sm sec" id="back">‹ Volver a la consola</button><h2 style="margin:0 0 0 6px;font-size:1.15rem">Configuración de liquidación</h2></div>
      <div class="grid2">
        <div class="card"><h3>🏢 ¿Quién la llena desde el celular?</h3>
          <p class="small muted" style="margin-top:-4px">Encendida: los mensajeros de esa sede ven la pestaña “Liquidación”. Apagada: no la ven, pero aquí puedes seguir llenándola tú.</p>
          <ul class="list">${c.sedes.map(s => `<li><span><b>${esc(s.nombre)}</b> <span class="muted small">${s.mensajeros} mensajeros</span></span>
            <label class="sw"><input type="checkbox" data-sede="${s.id}" ${s.liquidacion_activa ? 'checked' : ''}><i></i><span>${s.liquidacion_activa ? 'Encendida' : 'Apagada'}</span></label></li>`).join('')}</ul>
          <div class="fgrid" style="margin-top:10px"><label class="f"><span>Hora de corte (después, sale alerta “tarde”)</span><input type="time" id="hc" value="${c.hora_corte}" ${sup ? '' : 'disabled'}></label></div>
        </div>
        <div class="card"><h3>💲 Tarifas vigentes hoy</h3>
          <table class="t">${TK.map(k => `<tr><td>${esc(c.tarifa_txt[k])}</td><td class="num"><b>${pesos(c.tarifas_vigentes[c.tarifa_key[k]])}</b></td></tr>`).join('')}</table>
          ${sup ? `<details style="margin-top:10px"><summary><b>Cambiar una tarifa</b></summary>
            <form id="tf" class="fgrid" style="margin-top:8px"><label class="f"><span>Tarifa</span><select name="codigo">${TK.map(k => `<option value="${k}">${esc(c.tarifa_txt[k])}</option>`).join('')}</select></label>
            <label class="f"><span>Nuevo valor</span><input type="number" name="valor" min="0" step="1" required></label>
            <label class="f"><span>Rige desde</span><input type="date" name="vigente_desde" value="${A.meta().hoy.date}" required></label>
            <div style="align-self:end;margin-bottom:10px"><button class="btn">Guardar tarifa</button></div></form>
            <p class="small muted">Las liquidaciones ya aprobadas no cambian. Las abiertas desde esa fecha se recalculan.</p>
            <table class="t small">${c.tarifas.map(t => `<tr><td>${esc(c.tarifa_txt[t.codigo])}</td><td class="num">${pesos(t.valor)}</td><td>desde ${fF(t.vigente_desde)}</td><td class="muted">${esc(t.autor || '')}</td></tr>`).join('')}</table></details>` : '<p class="small muted">Solo el administrador general cambia tarifas.</p>'}
        </div>
      </div>
      <div class="card"><div class="bar" style="margin:0 0 6px"><h3 style="margin:0">🗺 Zonas y mínimo de paquetes</h3><span class="grow"></span><input type="search" id="zq" placeholder="Buscar zona…" style="max-width:220px;min-height:38px;padding:6px 10px"><button class="btn sm" id="zNew">+ Nueva zona</button></div>
        <p class="small muted" style="margin-top:0">El mínimo es cuántos paquetes cubre el día; desde el siguiente se paga extra. Si lo cambias, aplica a las liquidaciones de hoy en adelante que no estén aprobadas.</p>
        <div class="tscroll"><table class="t" id="zt"></table></div></div>
      <div class="card"><h3>🏭 Operadores</h3>
        <table class="t"><thead><tr><th>Código</th><th>Nombre</th><th>Recauda dinero</th><th>Devoluciones/dobles</th><th>Veredas</th><th>Estado</th>${sup ? '<th></th>' : ''}</tr></thead><tbody>
        ${c.operadores.map(o => `<tr class="${o.active ? '' : 'off'}"><td><code>${esc(o.codigo)}</code></td><td><b>${esc(o.nombre)}</b></td><td>${o.maneja_recaudo ? '✔' : '—'}</td><td>${o.maneja_desglose ? '✔' : '—'}</td><td>${o.maneja_veredas ? '✔' : '—'}</td><td>${o.active ? 'Activo' : 'Inactivo'}</td>${sup ? `<td><button class="btn sm sec" data-op="${o.id}">✏️</button></td>` : ''}</tr>`).join('')}
        </tbody></table>${sup ? '<div class="actions"><button class="btn sm sec" id="opNew">+ Nuevo operador</button></div>' : ''}</div>`;
    $('back').onclick = () => { S.vista = 'dia'; render(); };
    main.querySelectorAll('[data-sede]').forEach(cb => cb.onchange = async () => {
      const s = c.sedes.find(x => String(x.id) === cb.dataset.sede);
      const ok = await ask(cb.checked
        ? { tone: 'info', icon: '💰', title: `¿Encender la liquidación en ${s.nombre}?`, message: `Los ${s.mensajeros} mensajeros verán la pestaña “Liquidación” en su celular y podrán llenarla y enviarla.`, confirmText: 'Encender' }
        : { tone: 'warn', title: `¿Apagar la liquidación en ${s.nombre}?`, message: 'Los mensajeros dejan de verla. Lo que ya llenaron se conserva.', confirmText: 'Apagar' });
      if (!ok) { cb.checked = !cb.checked; return; }
      try { await api('PUT', '/api/admin/liq/sedes/' + s.id, { activa: cb.checked }); toast(cb.checked ? 'Liquidación encendida' : 'Liquidación apagada'); config(); } catch (e) { toast(e.message); cb.checked = !cb.checked; }
    });
    if (sup) $('hc').onchange = async e => { try { await api('PUT', '/api/admin/liq/hora-corte', { hora_corte: e.target.value }); toast('Hora de corte guardada'); } catch (er) { toast(er.message); } };
    if ($('tf')) $('tf').onsubmit = async e => {
      e.preventDefault(); const x = A.formData(e.target);
      const ok = await ask({ tone: 'warn', title: 'Cambiar tarifa', message: `${c.tarifa_txt[x.codigo]}: ${pesos(Number(x.valor))} desde el ${fF(x.vigente_desde)}.`, confirmText: 'Guardar' });
      if (!ok) return;
      try { const r = await api('POST', '/api/admin/liq/tarifas', { ...x, valor: Number(x.valor) }); toast(`Tarifa guardada${r.recalculadas ? ` · ${r.recalculadas} liquidaciones recalculadas` : ''}`, 4000); config(); } catch (er) { toast(er.message); }
    };
    // Zonas
    const drawZ = (q = '') => {
      const multi = A.meta().sedes.length > 1;
      const list = c.zonas.filter(z => !q || z.nombre.toLowerCase().includes(q.toLowerCase()));
      $('zt').innerHTML = `<thead><tr><th>Zona</th>${multi ? '<th>Sede</th>' : ''}<th class="num">Mínimo</th><th>Estado</th><th></th></tr></thead><tbody>${list.map(z => `<tr class="${z.active ? '' : 'off'}"><td><b>${esc(z.nombre)}</b></td>${multi ? `<td>${esc(z.sede || 'Todas')}</td>` : ''}<td class="num"><b>${z.paqueteo_minimo}</b></td><td>${z.active ? 'Activa' : 'Inactiva'}</td><td><button class="btn sm sec" data-z="${z.id}">✏️</button></td></tr>`).join('')}</tbody>`;
      $('zt').querySelectorAll('[data-z]').forEach(bt => bt.onclick = () => editZona(c.zonas.find(z => String(z.id) === bt.dataset.z)));
    };
    drawZ(); $('zq').oninput = e => drawZ(e.target.value);
    $('zNew').onclick = () => editZona(null);
    main.querySelectorAll('[data-op]').forEach(bt => bt.onclick = () => editOp(c.operadores.find(o => String(o.id) === bt.dataset.op)));
    if ($('opNew')) $('opNew').onclick = () => editOp(null);
  }

  function editZona(z) {
    const isNew = !z, sup = A.meta().usuario.super_admin, sedes = A.meta().sedes.filter(s => s.active);
    if (!isNew && !z.sede_id && !sup) return toast('Esta zona es compartida por todas las sedes: solo el administrador general la cambia.', 4000);
    const b = modal(`<h2>${isNew ? 'Nueva zona' : 'Editar zona'}</h2><form id="zf"><div class="fgrid">
      <label class="f"><span>Nombre</span><input type="text" name="nombre" required maxlength="80" value="${esc(z ? z.nombre : '')}" style="text-transform:uppercase"></label>
      <label class="f"><span>Mínimo de paquetes del día</span><input type="number" name="paqueteo_minimo" required min="0" max="500" value="${z ? z.paqueteo_minimo : 45}"></label>
      ${isNew ? `<label class="f"><span>Sede</span><select name="sede_id">${sup ? '<option value="">Todas las sedes</option>' : ''}${sedes.map(s => `<option value="${s.id}" ${String(A.sede()) === String(s.id) ? 'selected' : ''}>${esc(s.nombre)}</option>`).join('')}</select></label>` : ''}
      </div>${isNew ? '' : `<label style="display:flex;gap:8px;align-items:center;margin:6px 0"><input type="checkbox" name="active" ${z.active ? 'checked' : ''}> Activa (si se desactiva, ya no aparece para elegir)</label>`}
      <div class="actions"><button type="button" class="btn sec" id="zc">Cancelar</button><button class="btn">Guardar</button></div></form>`);
    b.querySelector('#zc').onclick = closeModal;
    b.querySelector('#zf').onsubmit = async e => {
      e.preventDefault(); const x = A.formData(e.target);
      try {
        if (isNew) await api('POST', '/api/admin/liq/zonas', { nombre: x.nombre, paqueteo_minimo: Number(x.paqueteo_minimo), sede_id: x.sede_id ? Number(x.sede_id) : null });
        else { const r = await api('PUT', '/api/admin/liq/zonas/' + z.id, { nombre: x.nombre, paqueteo_minimo: Number(x.paqueteo_minimo), active: e.target.active.checked }); if (r.aplicadas) toast(`${r.aplicadas} liquidaciones abiertas tomaron el nuevo mínimo`, 4000); }
        closeModal(); toast('Zona guardada'); config();
      } catch (er) { toast(er.message); }
    };
  }

  function editOp(o) {
    const isNew = !o; o = o || { maneja_recaudo: true, maneja_desglose: true, maneja_veredas: false, active: true, orden: 9 };
    const ck = (k, t) => `<label style="display:flex;gap:8px;align-items:center;margin:6px 0"><input type="checkbox" name="${k}" ${o[k] ? 'checked' : ''}> ${t}</label>`;
    const b = modal(`<h2>${isNew ? 'Nuevo operador' : 'Editar · ' + esc(o.nombre)}</h2><form id="of"><div class="fgrid">
      <label class="f"><span>Código (para el Excel)</span><input type="text" name="codigo" required maxlength="30" value="${esc(o.codigo || '')}" style="text-transform:uppercase"></label>
      <label class="f"><span>Nombre</span><input type="text" name="nombre" required maxlength="60" value="${esc(o.nombre || '')}"></label>
      <label class="f"><span>Orden</span><input type="number" name="orden" value="${o.orden}"></label></div>
      ${ck('maneja_recaudo', 'El mensajero cobra dinero (domicilios, cuotas, transferencias)')}
      ${ck('maneja_desglose', 'Lleva devoluciones, dobles y dejados en oficina')}
      ${ck('maneja_veredas', 'Tiene entregas en vereda')}
      ${isNew ? '' : ck('active', 'Activo')}
      <div class="actions"><button type="button" class="btn sec" id="oc">Cancelar</button><button class="btn">Guardar</button></div></form>`);
    b.querySelector('#oc').onclick = closeModal;
    b.querySelector('#of').onsubmit = async e => {
      e.preventDefault(); const f = e.target;
      const body = { codigo: f.codigo.value, nombre: f.nombre.value, orden: Number(f.orden.value) || 0, maneja_recaudo: f.maneja_recaudo.checked, maneja_desglose: f.maneja_desglose.checked, maneja_veredas: f.maneja_veredas.checked, active: isNew ? true : f.active.checked };
      try { await api(isNew ? 'POST' : 'PUT', '/api/admin/liq/operadores' + (isNew ? '' : '/' + o.id), body); closeModal(); toast('Operador guardado'); config(); } catch (er) { toast(er.message); }
    };
  }

  window.LIQ_ADMIN = { render: () => { S.vista = S.vista || 'dia'; return render(); } };
})();
