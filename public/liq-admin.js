/* Liquidación diaria (administradores). Módulo aparte que se carga al cambiar el interruptor a "Liquidación".
 * Vistas: hoja del día (tipo hoja de cálculo), historial, informe, seguimiento y configuración. Siempre por sede.
 * Usa las utilidades de admin.js (window.ADM). */
(function () {
  'use strict';
  const A = window.ADM, { api, esc, fF, h12, qs, toast, modal, closeModal, ask, avatar, thumbUrl, fotoUrl } = A;
  const $ = id => document.getElementById(id);
  const pesos = n => (n < 0 ? '-$' : '$') + Math.abs(Math.round(n || 0)).toLocaleString('es-CO');
  const miles = n => Math.round(n || 0).toLocaleString('es-CO');
  const parseNum = v => { const t = String(v == null ? '' : v).replace(/[$\s.,]/g, ''); if (t === '') return 0; return /^-?\d+$/.test(t) ? Number(t) : NaN; };
  const hora = ts => ts ? new Date(ts).toLocaleTimeString('es-CO', { timeZone: 'America/Bogota', hour: 'numeric', minute: '2-digit' }) : '';
  const fechaHora = ts => ts ? new Date(ts).toLocaleString('es-CO', { timeZone: 'America/Bogota', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '';
  const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
  const diaSemana = f => DIAS[new Date(f + 'T12:00:00Z').getUTCDay()];
  const ESTADO = { EN_DILIGENCIAMIENTO: ['Sin enviar', 'p-na'], ENVIADA: ['Por revisar', 'p-warn'], OBSERVADA: ['Devuelta', 'p-bad'], APROBADA: ['Aprobada', 'p-ok'], ANULADA: ['Anulada', 'p-na'] };
  const estadoPill = e => `<span class="pill ${ESTADO[e][1]}">${ESTADO[e][0]}</span>`;
  const SEM = { ROJA: ['🔴', 'Alertas rojas'], AMARILLA: ['🟡', 'Revisar'], LIMPIA: ['🟢', 'Sin alertas'] };
  const ALERTA_TXT = { 'A-01': 'Comprobante repetido', 'A-02': 'La empresa le debe', 'A-03': 'Recaudo fuera de lo normal', 'A-04': 'Muchas transferencias', 'A-06': 'Más de 20 extras',
    'A-08': 'Referencia repetida', 'A-09': 'Cambió de zona', 'A-10': 'Devoluciones altas', 'A-11': 'Enviada tarde', 'A-12': 'No llegó al mínimo', 'A-14': 'Paquetes sin recaudo', 'M-01': 'Mínimo especial' };
  const ABIERTA = e => e === 'EN_DILIGENCIAMIENTO' || e === 'ENVIADA' || e === 'OBSERVADA';

  const S = { view: 'hoja', sede: null, fecha: null, filtro: 'todos', q: '', from: null, to: null, cfg: null, novedades: null };
  try { S.sede = Number(localStorage.getItem('liq_sede')) || null; } catch (e) { }

  // =====================================================================
  // SEDE (la liquidación siempre es de una sede)
  // =====================================================================
  const sedes = () => A.meta().sedes.filter(x => x.active);
  function pickSede() {
    const list = sedes();
    if (!list.some(x => x.id === S.sede)) S.sede = (list.find(x => String(x.id) === String(A.sede())) || list[0] || {}).id || null;
    try { localStorage.setItem('liq_sede', S.sede || ''); } catch (e) { }
    return S.sede;
  }
  function setSede(id) { S.sede = Number(id); try { localStorage.setItem('liq_sede', S.sede); } catch (e) { } render(S.view); }
  async function loadCfg(force) { if (!S.cfg || force) S.cfg = await api('GET', '/api/admin/liq/config'); return S.cfg; }
  function sedeBar(extra = '') {
    const list = sedes(), cur = S.cfg && S.cfg.sedes.find(x => x.id === S.sede);
    const sel = list.length > 1
      ? `<label class="lsede"><span>🏢</span><select id="lSede" aria-label="Sede">${list.map(x => `<option value="${x.id}" ${x.id === S.sede ? 'selected' : ''}>${esc(x.nombre)}</option>`).join('')}</select></label>`
      : `<div class="lsede"><span>🏢</span><b>${esc((list[0] || {}).nombre || '')}</b></div>`;
    const est = cur ? (cur.liquidacion_activa
      ? '<span class="lstat on" title="Los mensajeros de esta sede la llenan desde el celular">● Mensajeros la llenan</span>'
      : '<span class="lstat" title="Los mensajeros no la ven. La llena el liquidador.">○ La llena el liquidador</span>') : '';
    return `<div class="lbar">${sel}${est}<span class="grow"></span>${extra}</div>`;
  }
  function bindSedeBar() { if ($('lSede')) $('lSede').onchange = e => setSede(e.target.value); }

  async function render(view) {
    S.view = view || S.view || 'hoja';
    closeDrawer();
    if (!pickSede()) { A.main().innerHTML = '<div class="empty">No tienes sedes activas.</div>'; return; }
    await loadCfg();
    const fn = { hoja, historial, informe, seguimiento, config }[S.view] || hoja;
    return fn();
  }

  // Motor (copia del servidor) para ver los totales al instante mientras se digita
  function calcular(f, ops, tarifas) {
    let gest = 0, rec = 0, ver = 0;
    for (const o of ops) {
      const c = f.celdas[o.id] || {}, k = o.campos;
      gest += (c.total || 0) - (k.dobles ? c.dobles || 0 : 0) - (k.dejados ? c.dejados || 0 : 0);
      rec += (k.domicilios ? c.domicilios || 0 : 0) + (k.cuotas ? c.cuotas || 0 : 0) - (k.transferencias ? c.transferencias || 0 : 0);
      ver += k.veredas ? c.veredas || 0 : 0;
    }
    const extras = Math.max(0, gest - (f.minimo || 0));
    let pag = 0, tarifa = 0;
    if (f.esquema === 'RUTA_ESTANDAR') { pag = extras; tarifa = tarifas.extraEstandar; }
    else if (f.esquema === 'PRIORITARIO') { pag = extras; tarifa = tarifas.extraPrioritario; }
    else if (f.esquema === 'APOYO_EXTERNO_RUTA') { pag = gest; tarifa = tarifas.externoRuta; }
    else if (f.esquema === 'APOYO_EXTERNO_PRIORITARIO') { pag = gest; tarifa = tarifas.externoPrioritario; }
    const pagos = pag * (tarifa || 0) + ver * (tarifas.vereda || 0) + (f.otros_pagos || 0);
    return { gest, extras: ['RUTA_ESTANDAR', 'PRIORITARIO'].includes(f.esquema) ? extras : 0, pagamos: pagos, recaudo: rec, neto: rec - pagos };
  }

  // =====================================================================
  // HOJA DEL DÍA
  // =====================================================================
  let H = null;            // datos de la hoja
  const G = { rows: [], vis: [], cols: [], act: { r: 0, c: 2 }, anc: null, editing: null, undo: [], pend: new Map(), drag: false };
  const FIELD = {
    total: ['Planilla', 'num', 70], devoluciones: ['Devueltos', 'num', 74], dobles: ['Dobles', 'num', 62], dejados: ['Oficina', 'num', 64],
    domicilios: ['Domicilios', 'money', 104], cuotas: ['Cuotas', 'money', 88], transferencias: ['Transf.', 'link', 104], veredas: ['Veredas', 'link', 66],
  };
  const FIELD_HELP = {
    total: 'Total de paquetes de la planilla', devoluciones: 'Paquetes devueltos', dobles: 'Paquetes que venían dobles', dejados: 'Paquetes dejados en la oficina',
    domicilios: 'Todo lo cobrado en domicilios, incluidas las transferencias', cuotas: 'Cuotas moderadoras cobradas', transferencias: 'Suma de transferencias (clic para verlas)', veredas: 'Entregas en vereda (clic para verlas)',
  };

  function buildCols() {
    const cols = [
      { k: 'sem', label: '', w: 34, fz: true, type: 'sem' },
      { k: 'nombre', label: 'Mensajero', w: 230, fz: true, type: 'person' },
      { k: 'esquema', g: 'Jornada', gid: 'j', label: 'Tipo', w: 124, type: 'select', asg: true },
      { k: 'zona_id', g: 'Jornada', gid: 'j', label: 'Zona', w: 158, type: 'select', asg: true },
      { k: 'minimo', g: 'Jornada', gid: 'j', label: 'Mín.', w: 58, type: 'num', asg: true },
    ];
    for (const o of H.operadores) for (const f of Object.keys(FIELD)) if (o.campos[f]) {
      cols.push({ k: f, op: o.id, g: o.nombre, gid: 'o' + o.id, label: FIELD[f][0], type: FIELD[f][1], w: FIELD[f][2], help: FIELD_HELP[f] });
    }
    cols.push(
      { k: 'gest', g: 'Resultado', gid: 'r', label: 'Gestion.', w: 74, type: 'calc', help: 'Planilla − dobles − dejados en oficina' },
      { k: 'extras', g: 'Resultado', gid: 'r', label: 'Extras', w: 62, type: 'calc', help: 'Paquetes por encima del mínimo' },
      { k: 'pagamos', g: 'Resultado', gid: 'r', label: 'Le pagamos', w: 104, type: 'calcm', help: 'Extras × tarifa + veredas + otros pagos' },
      { k: 'otros_pagos', g: 'Resultado', gid: 'r', label: 'Otros pagos', w: 98, type: 'money', asg: true, help: 'Bonos o auxilios (pide motivo)' },
      { k: 'recaudo', g: 'Resultado', gid: 'r', label: 'Efectivo', w: 106, type: 'calcm', help: 'Lo cobrado menos las transferencias' },
      { k: 'neto', g: 'Resultado', gid: 'r', label: 'Entrega', w: 112, type: 'calcm', help: 'Efectivo − lo que le pagamos = lo que entrega' },
      { k: 'estado', g: 'Estado', gid: 's', label: 'Estado', w: 112, type: 'status' },
      { k: 'hora', g: 'Estado', gid: 's', label: 'Llenado', w: 170, type: 'info' },
    );
    let left = 0;
    for (const c of cols) { if (c.fz) { c.left = left; left += c.w; } }
    G.frozenW = left;
    return cols;
  }
  function buildRows() {
    const rows = H.filas.map(f => ({ key: 'L' + f.id, f, user_id: f.user_id, nombre: f.nombre, foto_id: f.foto_id }));
    for (const u of H.sin_liquidacion) {
      const celdas = {}; H.operadores.forEach(o => { celdas[o.id] = { total: 0, devoluciones: 0, dobles: 0, dejados: 0, domicilios: 0, cuotas: 0, transferencias: 0, ntrans: 0, veredas: 0 }; });
      rows.push({ key: 'U' + u.user_id, empty: true, u, user_id: u.user_id, nombre: u.nombre, foto_id: u.foto_id, novedad: u.novedad,
        f: { id: null, estado: null, esquema: 'RUTA_ESTANDAR', zona_id: null, minimo: 0, otros_pagos: 0, celdas, alertas: [], bloqueantes: [], editadas: [], llenado: {} } });
    }
    rows.sort((a, b) => a.nombre.localeCompare(b.nombre) || (a.f.linea || 0) - (b.f.linea || 0));
    return rows;
  }
  function filtrar() {
    const q = S.q.trim().toLowerCase(), f = S.filtro;
    G.vis = G.rows.filter(r => {
      if (q && !r.nombre.toLowerCase().includes(q)) return false;
      const e = r.f.estado;
      if (f === 'todos') return e !== 'ANULADA';
      if (f === 'revisar') return e === 'ENVIADA';
      if (f === 'faltan') return (r.empty && !r.novedad) || e === 'EN_DILIGENCIAMIENTO' || e === 'OBSERVADA';
      if (f === 'alertas') return ABIERTA(e) && (r.f.semaforo === 'ROJA' || r.f.bloqueantes.length);
      if (f === 'aprobadas') return e === 'APROBADA';
      if (f === 'excusas') return !!r.novedad;
      if (f === 'anuladas') return e === 'ANULADA';
      return true;
    });
  }

  async function hoja() {
    const main = A.main(), hoy = A.meta().hoy.date;
    S.fecha = S.fecha || hoy;
    main.innerHTML = sedeBar() + '<p class="muted">Cargando la hoja…</p>';
    bindSedeBar();
    H = await api('GET', '/api/admin/liq/hoja?' + qs({ sede_id: S.sede, fecha: S.fecha }));
    S.novedades = H.novedades;
    G.cols = buildCols(); G.rows = buildRows(); G.undo = [];
    const r = H.resumen;
    const diaTxt = !H.laborable ? `<span class="pill p-na">${H.festivo ? '🎉 ' + esc(H.festivo) : 'No laboral'}</span>` : '';
    main.innerHTML = sedeBar(`
        <div class="daynav"><button class="btn sm sec" id="dPrev" title="Día anterior">‹</button>
          <input type="date" id="dF" value="${S.fecha}" max="${hoy}" aria-label="Día">
          <button class="btn sm sec" id="dNext" title="Día siguiente" ${S.fecha >= hoy ? 'disabled' : ''}>›</button>
          ${S.fecha !== hoy ? '<button class="btn sm sec" id="dHoy">Hoy</button>' : ''}</div>`) + `
      <div class="lhead"><div><h2>${esc(diaSemana(S.fecha).replace(/^./, c => c.toUpperCase()))} ${fF(S.fecha)} ${diaTxt}</h2>
        <div class="muted small">${r.mensajeros} mensajeros · hora de corte ${h12(H.hora_corte)}</div></div>
        <span class="grow"></span>
        <div class="menu-wrap"><button class="btn sm sec" id="xMenu" aria-haspopup="true">⬇ Exportar ▾</button>
          <div class="menu hidden" id="xMenuL"><button data-x="web">🌐 Ver como página web / PDF</button><button data-x="xlsx">📗 Descargar Excel</button></div></div>
        ${r.aprobables ? `<button class="btn sm" id="lote">✅ Aprobar ${r.aprobables} sin alertas</button>` : ''}
      </div>
      <div class="lkpis">
        ${kpi(r.faltan, 'Sin llenar', r.faltan ? 'bad' : 'ok', 'faltan')}
        ${kpi(r.sin_enviar + r.devueltas, 'Sin enviar' + (r.devueltas ? ` · ${r.devueltas} devueltas` : ''), r.sin_enviar + r.devueltas ? 'warn' : '', 'faltan')}
        ${kpi(r.por_revisar, `Por revisar${r.rojas ? ` · 🔴 ${r.rojas}` : ''}`, r.por_revisar ? 'warn' : '', 'revisar')}
        ${kpi(r.aprobadas, 'Aprobadas', 'ok', 'aprobadas')}
        ${kpi(r.excusas, 'Con excusa', '', 'excusas')}
        ${kpi(miles(r.gestionados), 'Paquetes gestionados')}
        ${kpi(pesos(r.pagamos), 'Le pagamos')}
        ${kpi(pesos(r.neto), 'Efectivo a recibir', 'big')}
      </div>
      <div class="ltools">
        <input type="search" id="lq" placeholder="Buscar mensajero…" value="${esc(S.q)}">
        <div class="seg2" id="lf">${[['todos', 'Todos'], ['faltan', 'Pendientes'], ['revisar', 'Por revisar'], ['alertas', 'Con alertas'], ['aprobadas', 'Aprobadas'], ['excusas', 'Excusas'], ['anuladas', 'Anuladas']]
          .map(([k, t]) => `<button class="${S.filtro === k ? 'on' : ''}" data-f="${k}">${t}</button>`).join('')}</div>
        <span class="grow"></span>
        <span class="savest ok" id="saveSt" aria-live="polite">✓ Todo guardado</span>
        <button class="btn sm sec" id="undoB" title="Deshacer (Ctrl+Z)" disabled>↶ Deshacer</button>
        <button class="btn sm sec" id="kbB" title="Atajos de teclado">⌨️</button>
      </div>
      <div class="kbhelp hidden" id="kbh">
        <span><kbd>←↑→↓</kbd> moverse</span><span><kbd>Enter</kbd>/<kbd>F2</kbd> editar</span><span>Escribe un número para reemplazar</span>
        <span><kbd>Tab</kbd> siguiente</span><span><kbd>Supr</kbd> borrar a 0</span><span><kbd>Shift</kbd>+flechas o arrastrar: seleccionar</span>
        <span><kbd>Ctrl</kbd>+<kbd>C</kbd>/<kbd>V</kbd> copiar y pegar (también desde Excel)</span><span><kbd>Ctrl</kbd>+<kbd>Z</kbd> deshacer</span>
        <span><kbd>Espacio</kbd> en el nombre abre el detalle</span>
      </div>
      <div class="sheet" id="sheet" tabindex="0" role="grid" aria-label="Hoja de liquidación"></div>
      <div class="legend small"><span><i class="lg-ed"></i> Cambiado por el liquidador después de que el mensajero lo llenó</span><span><i class="lg-ro"></i> Calculado</span><span>🔒 Aprobada (reábrela para corregir)</span></div>`;
    bindSedeBar();
    const setF = f => { S.fecha = f; hoja(); };
    $('dF').onchange = e => e.target.value && setF(e.target.value);
    $('dPrev').onclick = () => setF(A.addDays(S.fecha, -1));
    $('dNext').onclick = () => setF(A.addDays(S.fecha, 1));
    if ($('dHoy')) $('dHoy').onclick = () => setF(hoy);
    $('lq').oninput = e => { S.q = e.target.value; drawGrid(); };
    main.querySelectorAll('[data-f]').forEach(b => b.onclick = () => { S.filtro = b.dataset.f; main.querySelectorAll('#lf button').forEach(x => x.classList.toggle('on', x === b)); drawGrid(); });
    main.querySelectorAll('[data-kf]').forEach(b => b.onclick = () => { S.filtro = b.dataset.kf; main.querySelectorAll('#lf button').forEach(x => x.classList.toggle('on', x.dataset.f === S.filtro)); drawGrid(); });
    $('kbB').onclick = () => $('kbh').classList.toggle('hidden');
    $('undoB').onclick = undo;
    $('xMenu').onclick = e => { e.stopPropagation(); $('xMenuL').classList.toggle('hidden'); };
    $('xMenuL').querySelectorAll('[data-x]').forEach(b => b.onclick = () => { $('xMenuL').classList.add('hidden'); b.dataset.x === 'web' ? openWeb({ tipo: 'liqdia', fecha: S.fecha }) : download('/api/admin/liq/export/dia.xlsx?' + qs({ fecha: S.fecha, sede_id: S.sede })); });
    if ($('lote')) $('lote').onclick = aprobarLote;
    drawGrid();
    bindSheet();
    A.setTimer(() => { if (!document.hidden && S.view === 'hoja' && !G.editing && !G.pend.size && !$('lqDrawer') && $('modal').classList.contains('hidden')) refresh(); }, 60000);
    updateBadge();
  }
  const kpi = (v, l, cls = '', f) => `<button class="lkpi ${cls}" ${f ? `data-kf="${f}"` : 'tabindex="-1"'}><b>${v}</b><span>${l}</span></button>`;
  const openWeb = p => window.open('/imprimir?' + qs({ ...p, sede_id: S.sede }), '_blank', 'noopener');
  const download = url => { location.href = url; };
  async function refresh() {
    if (!$('sheet')) return;
    const keep = G.vis[G.act.r] && G.vis[G.act.r].key, c = G.act.c, top = $('sheet').scrollTop, left = $('sheet').scrollLeft;
    H = await api('GET', '/api/admin/liq/hoja?' + qs({ sede_id: S.sede, fecha: S.fecha }));
    G.rows = buildRows();
    drawGrid();
    const i = G.vis.findIndex(r => r.key === keep); if (i >= 0) G.act = { r: i, c };
    paintSel(false);
    if ($('sheet')) { $('sheet').scrollTop = top; $('sheet').scrollLeft = left; }
    updateBadge();
  }
  function updateBadge() {
    if (!H || S.fecha !== A.meta().hoy.date) return;
    const n = H.resumen.por_revisar, b = $('liqBadge');
    if (b) { b.textContent = n; b.classList.toggle('hidden', !n); }
  }

  // ---------- dibujar la hoja ----------
  function cellVal(row, col) {
    const f = row.f;
    if (col.op) return (f.celdas[col.op] || {})[col.k] || 0;
    if (col.k === 'minimo') return f.minimo || 0;
    if (col.k === 'otros_pagos') return f.otros_pagos || 0;
    if (col.k === 'esquema') return f.esquema;
    if (col.k === 'zona_id') return f.zona_id;
    if (['gest', 'extras', 'pagamos', 'recaudo', 'neto'].includes(col.k)) return calcular(f, H.operadores, f.tarifas || H.tarifas)[col.k];
    return null;
  }
  const llevaZona = f => !!(H.esquemas.find(e => e.valor === f.esquema) || {}).llevaZona;
  /** ¿Se puede editar? Devuelve '' si sí, o el motivo si no. */
  function bloqueo(row, col) {
    if (!['num', 'money', 'select'].includes(col.type)) return col.type === 'link' ? 'link' : 'calc';
    if (row.novedad) return 'Tiene excusa ese día. Quítala (en el detalle) para llenar la liquidación.';
    if (row.f.estado === 'APROBADA') return 'Está aprobada. Reábrela para corregir.';
    if (row.f.estado === 'ANULADA') return 'Está anulada.';
    if ((col.k === 'zona_id' || col.k === 'minimo') && !llevaZona(row.f)) return 'Este tipo de jornada no lleva zona.';
    return '';
  }
  function cellHtml(row, col, ri, ci) {
    const f = row.f, blk = bloqueo(row, col);
    let cls = 'c t-' + col.type, inner = '', title = '';
    if (col.fz) cls += ' fz';
    if (col.type === 'sem') {
      inner = row.novedad ? '🗒' : row.empty ? '<span class="dot0">○</span>' : f.estado === 'APROBADA' ? '🔒' : f.estado === 'ANULADA' ? '✖' : (SEM[f.semaforo] || [''])[0];
      title = row.novedad ? 'Con excusa' : row.empty ? 'Sin llenar' : f.estado === 'APROBADA' ? 'Aprobada' : (SEM[f.semaforo] || ['', ''])[1];
    } else if (col.type === 'person') {
      const nv = row.novedad && H.novedades[row.novedad.tipo];
      const sub = nv ? `<span class="exc">${esc(nv[1] + ' ' + nv[0])}</span>`
        : row.empty ? '<span class="sub bad">Sin llenar</span>'
        : f.alertas.length && ABIERTA(f.estado) ? `<span class="sub warn">${esc(f.alertas.map(a => ALERTA_TXT[a.codigo] || a.codigo).slice(0, 2).join(' · '))}</span>`
        : ABIERTA(f.estado) && llevaZona(f) && !f.zona_id ? '<span class="sub warn">Falta la zona</span>'
        : f.zona ? `<span class="sub">${esc(f.zona)}</span>` : '';
      inner = `<div class="pcell">${avatar({ foto_id: row.foto_id, full_name: row.nombre }, 'xs')}<div class="pn"><div class="pnl"><button class="lnk" data-open="${ri}" tabindex="-1">${esc(row.nombre)}</button>${f.linea > 1 ? `<span class="ln" title="Línea ${f.linea} del día">L${f.linea}</span>` : ''}</div>${sub}</div></div>`;
    } else if (col.type === 'select') {
      const v = cellVal(row, col);
      if (col.k === 'esquema') inner = esc((H.esquemas.find(e => e.valor === v) || {}).corto || '');
      else if (!llevaZona(f)) inner = '<span class="na">—</span>';
      else { const z = H.zonas.find(x => x.id === v); inner = z ? esc(z.nombre) : f.zona ? esc(f.zona) : '<span class="ph">Elegir…</span>'; }
      if (!blk) inner += '<i class="caret">▾</i>';
    } else if (col.type === 'num' || col.type === 'money') {
      const v = cellVal(row, col);
      if (col.k === 'minimo' && !llevaZona(f)) inner = '<span class="na">—</span>';
      else inner = v ? (col.type === 'money' ? miles(v) : v) : '<span class="z">0</span>';
      if (col.k === 'minimo' && f.minimo_motivo) { cls += ' note'; title = 'Mínimo especial: ' + f.minimo_motivo; }
      if (col.k === 'otros_pagos' && f.otros_motivo) { cls += ' note'; title = f.otros_motivo; }
      const ed = col.op && (f.editadas || []).find(x => x.op === col.op && x.campo === col.k);
      if (ed) { cls += ' edited'; title = `El mensajero puso ${col.type === 'money' ? pesos(Number(ed.antes)) : ed.antes}. El liquidador lo cambió a las ${hora(ed.at)}.`; }
      const pk = G.pend.get(row.key);
      if (pk && pk.cells.has(col.op + ':' + col.k)) cls += pk.err ? ' err' : ' saving';
    } else if (col.type === 'link') {
      const c = f.celdas[col.op] || {};
      if (col.k === 'transferencias') {
        inner = c.ntrans ? `${miles(c.transferencias)} <span class="cnt">${c.ntrans}</span>${c.trech ? '<span class="cnt bad" title="Rechazada">✖</span>' : c.tpend ? '<span class="cnt pend" title="Sin verificar">?</span>' : ''}` : '<span class="z">—</span>';
      } else inner = c.veredas ? c.veredas : '<span class="z">—</span>';
      title = col.help;
    } else if (col.type === 'calc' || col.type === 'calcm') {
      const v = cellVal(row, col);
      if (row.empty || f.estado === 'ANULADA') inner = '';
      else inner = col.type === 'calcm' ? (col.k === 'neto' ? `<b class="${v < 0 ? 'neg' : ''}">${pesos(v)}</b>` : pesos(v)) : (v || '<span class="z">0</span>');
      if (col.k === 'gest' && !row.empty && ['RUTA_ESTANDAR', 'PRIORITARIO'].includes(f.esquema) && v && v < f.minimo) { cls += ' under'; title = `No llegó al mínimo (${f.minimo})`; }
      if (col.k === 'neto' && v < 0 && !row.empty) title = 'La empresa le debe al mensajero';
    } else if (col.type === 'status') {
      inner = row.novedad ? '<span class="pill p-na">Excusa</span>' : row.empty ? '<span class="pill p-bad">Sin llenar</span>' : estadoPill(f.estado);
    } else if (col.type === 'info') {
      const l = f.llenado || {};
      if (row.novedad) inner = `<span class="muted">${esc(row.novedad.nota || '')}</span>`;
      else if (row.empty) inner = '';
      else if (f.enviada_at) inner = `📱 ${hora(f.enviada_at)}${f.a_tiempo === false ? ' <span class="late">tarde</span>' : ''}${l.admin_hasta ? ' · ✏️' : ''}`;
      else if (l.mensajero_desde) inner = `📱 llenando desde ${hora(l.mensajero_desde)}`;
      else if (f.creada_por) inner = `🧑‍💼 ${esc(f.creada_por.split(' ')[0])}${l.admin_hasta ? ' ' + hora(l.admin_hasta) : ''}`;
      title = [f.creada_at && `Creada ${fechaHora(f.creada_at)}${f.creada_por ? ' por ' + f.creada_por : ''}`, l.mensajero_desde && `El mensajero llenó de ${hora(l.mensajero_desde)} a ${hora(l.mensajero_hasta)}`,
        f.enviada_at && `Enviada ${fechaHora(f.enviada_at)}`, l.admin_hasta && `Último cambio del liquidador ${fechaHora(l.admin_hasta)}`, f.aprobada_por && `Aprobó ${f.aprobada_por} ${fechaHora(f.aprobada_at)}`].filter(Boolean).join('\n');
    }
    if (blk && blk !== 'calc' && blk !== 'link') cls += ' ro';
    if (!blk) cls += ' ed';
    const st = col.fz ? ` style="left:${col.left}px"` : '';
    return `<td class="${cls}" data-r="${ri}" data-c="${ci}"${st}${title ? ` title="${esc(title)}"` : ''}>${inner}</td>`;
  }
  function rowHtml(row, ri) {
    const f = row.f;
    const cls = ['rw', row.novedad ? 'r-exc' : '', row.empty && !row.novedad ? 'r-empty' : '', f.estado === 'APROBADA' ? 'r-ok' : '', f.estado === 'ANULADA' ? 'r-anul' : '',
      ABIERTA(f.estado) && f.semaforo === 'ROJA' ? 'r-red' : ''].join(' ');
    return `<tr class="${cls}" data-key="${row.key}">${G.cols.map((c, ci) => cellHtml(row, c, ri, ci)).join('')}</tr>`;
  }
  function footHtml() {
    const vivas = G.vis.filter(r => !r.empty && r.f.estado !== 'ANULADA');
    return '<tr>' + G.cols.map(c => {
      const st = c.fz ? ` style="left:${c.left}px"` : '';
      if (c.k === 'nombre') return `<td class="c fz t-person"${st}><b>Total</b> <span class="muted small">${vivas.length} liquidaciones</span></td>`;
      if (c.fz) return `<td class="c fz"${st}></td>`;
      let v = null;
      if (c.op) v = vivas.reduce((a, r) => a + ((r.f.celdas[c.op] || {})[c.k] || 0), 0);
      else if (['gest', 'extras', 'pagamos', 'recaudo', 'neto', 'otros_pagos'].includes(c.k)) v = vivas.reduce((a, r) => a + (cellVal(r, c) || 0), 0);
      if (v == null) return '<td class="c"></td>';
      const money = c.type === 'money' || c.type === 'calcm' || c.k === 'transferencias';
      return `<td class="c t-num">${money ? pesos(v) : miles(v)}</td>`;
    }).join('') + '</tr>';
  }
  function drawGrid() {
    filtrar();
    const groups = [];
    for (const c of G.cols) { const g = groups[groups.length - 1]; if (g && g.gid === c.gid && c.gid) g.n++; else groups.push({ gid: c.gid, g: c.g || '', n: 1, fz: c.fz, left: c.left }); }
    const sh = $('sheet'); if (!sh) return;
    if (!G.vis.length) {
      sh.innerHTML = `<div class="empty">${G.rows.length ? 'Nadie coincide con este filtro.' : 'Esta sede no tiene mensajeros activos.'}</div>`; return;
    }
    sh.innerHTML = `<table class="grid" style="width:${G.cols.reduce((a, c) => a + c.w, 0)}px"><colgroup>${G.cols.map(c => `<col style="width:${c.w}px">`).join('')}</colgroup>
      <thead><tr class="gh">${groups.map(g => `<th colspan="${g.n}" class="${g.fz ? 'fz' : ''} g-${(g.gid || 'x')[0]}"${g.fz ? ` style="left:${g.left}px"` : ''}>${esc(g.g)}</th>`).join('')}</tr>
      <tr class="ch">${G.cols.map(c => `<th class="${c.fz ? 'fz' : ''} t-${c.type}"${c.fz ? ` style="left:${c.left}px"` : ''}${c.help ? ` title="${esc(c.help)}"` : ''}>${esc(c.label)}${c.type === 'money' || c.type === 'calcm' ? ' <small>$</small>' : ''}</th>`).join('')}</tr></thead>
      <tbody>${G.vis.map((r, i) => rowHtml(r, i)).join('')}</tbody>
      <tfoot>${footHtml()}</tfoot></table>`;
    if (G.act.r >= G.vis.length) G.act.r = G.vis.length - 1;
    paintSel(false);
  }
  function redrawRow(row) {
    const ri = G.vis.indexOf(row); if (ri < 0 || !$('sheet')) return;
    const tr = $('sheet').querySelector(`tr[data-key="${row.key}"]`); if (!tr) return;
    tr.outerHTML = rowHtml(row, ri);
    const tf = $('sheet').querySelector('tfoot'); if (tf) tf.innerHTML = footHtml();
    paintSel(false);
  }
  const td = (r, c) => $('sheet') && $('sheet').querySelector(`td[data-r="${r}"][data-c="${c}"]`);
  function range() {
    const a = G.anc || G.act;
    return { r1: Math.min(a.r, G.act.r), r2: Math.max(a.r, G.act.r), c1: Math.min(a.c, G.act.c), c2: Math.max(a.c, G.act.c) };
  }
  function paintSel(scroll = true) {
    const sh = $('sheet'); if (!sh) return;
    sh.querySelectorAll('td.act, td.sel').forEach(x => x.classList.remove('act', 'sel'));
    sh.querySelectorAll('tr.cur').forEach(x => x.classList.remove('cur'));
    const g = range();
    if (G.anc && (g.r1 !== g.r2 || g.c1 !== g.c2)) for (let r = g.r1; r <= g.r2; r++) for (let c = g.c1; c <= g.c2; c++) { const x = td(r, c); if (x) x.classList.add('sel'); }
    const cell = td(G.act.r, G.act.c);
    if (cell) {
      cell.classList.add('act'); cell.parentNode.classList.add('cur');
      if (scroll) cell.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }
  function move(dr, dc, extend) {
    if (extend) { if (!G.anc) G.anc = { ...G.act }; } else G.anc = null;
    G.act.r = Math.max(0, Math.min(G.vis.length - 1, G.act.r + dr));
    G.act.c = Math.max(1, Math.min(G.cols.length - 1, G.act.c + dc));
    paintSel();
  }

  // ---------- edición ----------
  function explicar(row, col) {
    const b = bloqueo(row, col);
    if (b === 'link') return openDrawer(row, col.k);
    if (b === 'calc') return toast('Esta celda se calcula sola', 1800);
    if (b) {
      if (row.f.estado === 'APROBADA') return ask({ tone: 'warn', title: 'Esta liquidación está aprobada', message: '¿Quieres reabrirla para corregirla? Vuelve a quedar "por revisar".', input: { label: 'Motivo', placeholder: 'Ej: faltaba una vereda' }, validate: v => v ? '' : 'Escribe el motivo', confirmText: 'Reabrir' })
        .then(nota => nota && api('POST', `/api/admin/liq/${row.f.id}/reabrir`, { nota }).then(() => { toast('Reabierta'); refresh(); }, e => toast(e.message)));
      return toast(b, 2600);
    }
  }
  function startEdit(initial) {
    const row = G.vis[G.act.r], col = G.cols[G.act.c];
    if (!row || !col) return;
    if (bloqueo(row, col)) return explicar(row, col);
    const cell = td(G.act.r, G.act.c);
    if (col.type === 'select') {
      const opts = col.k === 'esquema' ? H.esquemas.map(e => [e.valor, e.etiqueta]) : [['', 'Sin zona'], ...H.zonas.map(z => [z.id, `${z.nombre} (mín. ${z.paqueteo_minimo})`])];
      const cur = cellVal(row, col);
      cell.innerHTML = `<select class="cin">${opts.map(([v, t]) => `<option value="${v}" ${String(v) === String(cur == null ? '' : cur) ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
      const s = cell.firstChild; G.editing = { row, col, input: s };
      s.focus();
      s.onchange = () => { const v = s.value; endEdit(); setAsignacion(row, col, col.k === 'zona_id' ? (v ? Number(v) : null) : v); };
      s.onblur = () => { if (G.editing && G.editing.input === s) { endEdit(); redrawRow(row); } };
      s.onkeydown = e => { if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); endEdit(); redrawRow(row); $('sheet').focus(); if (e.key === 'Tab') move(0, e.shiftKey ? -1 : 1); } e.stopPropagation(); };
      return;
    }
    const cur = cellVal(row, col);
    cell.innerHTML = `<input class="cin" inputmode="numeric" autocomplete="off" value="${initial != null ? esc(initial) : cur ? (col.type === 'money' ? miles(cur) : cur) : ''}">`;
    const inp = cell.firstChild; G.editing = { row, col, input: inp, typed: initial != null };
    inp.focus();
    if (initial == null) inp.select(); else inp.setSelectionRange(inp.value.length, inp.value.length);
    inp.onkeydown = e => {
      e.stopPropagation();
      const k = e.key;
      if (k === 'Enter') { e.preventDefault(); if (commitEdit()) move(e.shiftKey ? -1 : 1, 0); }
      else if (k === 'Tab') { e.preventDefault(); if (commitEdit()) move(0, e.shiftKey ? -1 : 1); }
      else if (k === 'Escape') { e.preventDefault(); endEdit(); redrawRow(row); $('sheet').focus(); }
      else if (G.editing && G.editing.typed && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(k)) {
        e.preventDefault(); if (commitEdit()) move(k === 'ArrowUp' ? -1 : k === 'ArrowDown' ? 1 : 0, k === 'ArrowLeft' ? -1 : k === 'ArrowRight' ? 1 : 0);
      }
    };
    inp.oninput = () => { if (col.type === 'money') { const n = parseNum(inp.value); if (!isNaN(n) && n >= 1000) inp.value = miles(n); } };
    inp.onblur = () => { if (G.editing && G.editing.input === inp) commitEdit(true); };
  }
  function endEdit() { const e = G.editing; G.editing = null; return e; }
  function commitEdit(fromBlur) {
    const e = endEdit(); if (!e) return true;
    const v = parseNum(e.input.value);
    if (isNaN(v) || v < 0) { toast('Escribe un número entero, sin decimales ni negativos', 2600); redrawRow(e.row); if (!fromBlur) $('sheet').focus(); return false; }
    if (v !== cellVal(e.row, e.col)) {
      if (e.col.asg) { redrawRow(e.row); setAsignacion(e.row, e.col, v); }
      else setVals([{ row: e.row, col: e.col, v }]);
    } else redrawRow(e.row);
    if (!fromBlur) $('sheet').focus();
    return true;
  }
  /** Cambia celdas de planilla/dinero: se ve al instante, se guarda en segundo plano y queda para deshacer. */
  function setVals(changes, { noUndo } = {}) {
    const ok = changes.filter(x => x.col.op && ['num', 'money'].includes(x.col.type) && !bloqueo(x.row, x.col));
    const batch = [];
    for (const { row, col, v } of ok) {
      const c = row.f.celdas[col.op] || (row.f.celdas[col.op] = {});
      const max = col.type === 'money' ? 500000000 : 5000;
      const val = Math.min(Math.max(0, Math.round(v)), max);
      if ((c[col.k] || 0) === val) continue;
      batch.push({ key: row.key, op: col.op, k: col.k, before: c[col.k] || 0, after: val });
      c[col.k] = val;
      queueSave(row, col.op, col.k, val);
    }
    if (batch.length && !noUndo) { G.undo.push(batch); if (G.undo.length > 50) G.undo.shift(); }
    if ($('undoB')) $('undoB').disabled = !G.undo.length;
    new Set(ok.map(x => x.row)).forEach(redrawRow);
    return batch.length;
  }
  function undo() {
    const b = G.undo.pop(); if (!b) return;
    const ch = b.map(x => { const row = G.rows.find(r => r.key === x.key); const col = G.cols.find(c => c.op === x.op && c.k === x.k); return row && col ? { row, col, v: x.before } : null; }).filter(Boolean);
    setVals(ch, { noUndo: true });
    toast(b.length > 1 ? `${b.length} cambios deshechos` : 'Cambio deshecho', 1400);
  }
  function saveState() {
    const el = $('saveSt'); if (!el) return;
    const ps = [...G.pend.values()], err = ps.some(p => p.err);
    el.className = 'savest ' + (err ? 'err' : ps.length ? 'busy' : 'ok');
    el.textContent = err ? '⚠ Sin guardar (reintentando)' : ps.length ? 'Guardando…' : '✓ Todo guardado';
  }
  function queueSave(row, op, k, v) {
    let p = G.pend.get(row.key);
    if (!p) G.pend.set(row.key, p = { row, cells: new Set(), lineas: {}, timer: null, err: false });
    p.cells.add(op + ':' + k);
    (p.lineas[op] || (p.lineas[op] = { operador_id: op }))[k] = v;
    clearTimeout(p.timer); p.timer = setTimeout(() => flushRow(row.key), 600);
    saveState();
  }
  async function flushRow(key) {
    const p = G.pend.get(key); if (!p || p.busy) return;
    p.busy = true; p.err = false;
    const lineas = Object.values(p.lineas), sent = new Set(p.cells);
    p.lineas = {}; p.cells = new Set();
    try {
      let created = false;
      if (!p.row.f.id) {
        const x = await api('POST', '/api/admin/liq/crear', { user_id: p.row.user_id, fecha: S.fecha });
        p.row.f.id = x.id; created = true;
      }
      const r = await api('PUT', `/api/admin/liq/${p.row.f.id}/lineas`, { lineas });
      Object.assign(p.row.f, { resultado: r.resultado, semaforo: r.semaforo, alertas: r.alertas || [], bloqueantes: r.bloqueantes || [], estado: r.estado });
      p.busy = false;
      if (!p.cells.size) G.pend.delete(key); else flushRow(key);
      saveState();
      if (created) { await refresh(); toast('Liquidación creada', 1600); } else redrawRow(p.row);
    } catch (e) {
      p.busy = false; p.err = true;
      for (const l of lineas) { const cur = p.lineas[l.operador_id] || (p.lineas[l.operador_id] = { operador_id: l.operador_id }); for (const k of Object.keys(l)) if (cur[k] === undefined) cur[k] = l[k]; }
      sent.forEach(c => p.cells.add(c));
      redrawRow(p.row); toast(e.message, 3500);
      if (/aprobada|anulada|reábrela/i.test(e.message)) { G.pend.delete(key); refresh(); }
      else p.timer = setTimeout(() => flushRow(key), 5000);
      saveState();
    }
  }
  /** Jornada, zona, mínimo y otros pagos (piden motivo cuando hace falta). */
  async function setAsignacion(row, col, v) {
    const f = row.f, body = {};
    if (col.k === 'esquema') {
      body.esquema = v;
      if (v === 'NO_LABORO' && !(await ask({ tone: 'info', icon: '🛌', title: `¿${row.nombre} no laboró?`, message: 'Si no tiene datos queda aprobada en $0. Para incapacidades, permisos o vacaciones es mejor “Poner excusa” en el detalle.', confirmText: 'Sí, no laboró' }))) return redrawRow(row);
    }
    if (col.k === 'zona_id') { body.esquema = f.esquema; body.zona_id = v; }
    if (col.k === 'minimo') {
      const z = H.zonas.find(x => x.id === f.zona_id);
      if (!f.zona_id) { toast('Primero elige la zona', 2200); return redrawRow(row); }
      if (z && v !== z.paqueteo_minimo) {
        const m = await ask({ tone: 'info', icon: '✎', title: `Mínimo especial: ${v} paquetes`, message: `El mínimo de ${z.nombre} es ${z.paqueteo_minimo}. ¿Por qué cambia este día?`, input: { label: 'Motivo', placeholder: 'Ej: medio día por cita médica', value: f.minimo_motivo || '' }, validate: x => x ? '' : 'Escribe el motivo', confirmText: 'Guardar' });
        if (!m) return redrawRow(row);
        body.minimo = v; body.minimo_motivo = m;
      } else body.minimo = v;
      body.zona_id = f.zona_id; body.esquema = f.esquema;
    }
    if (col.k === 'otros_pagos') {
      if (v > 0) {
        const m = await ask({ tone: 'info', icon: '$', title: `Otros pagos: ${pesos(v)}`, message: 'Bonos, auxilios o ajustes. Queda en el historial.', input: { label: 'Motivo', placeholder: 'Ej: auxilio de transporte', value: f.otros_motivo || '' }, validate: x => x ? '' : 'Escribe el motivo', confirmText: 'Guardar' });
        if (!m) return redrawRow(row);
        body.otros_motivo = m;
      }
      body.otros_pagos = v;
    }
    try {
      if (!f.id) { const x = await api('POST', '/api/admin/liq/crear', { user_id: row.user_id, fecha: S.fecha }); f.id = x.id; }
      await api('PUT', `/api/admin/liq/${f.id}/asignar`, body);
    } catch (e) { toast(e.message, 3500); }
    await refresh();
    if ($('sheet')) $('sheet').focus({ preventScroll: true });
  }

  // ---------- teclado, ratón, copiar y pegar ----------
  function bindSheet() {
    const sh = $('sheet');
    sh.addEventListener('mousedown', e => {
      const cell = e.target.closest('td[data-c]'); if (!cell || e.target.closest('.cin') || cell.closest('tfoot')) return;
      if (e.target.closest('[data-open]')) return;
      const r = +cell.dataset.r, c = Math.max(1, +cell.dataset.c);
      const wasAct = G.act.r === r && G.act.c === c && !G.anc;
      if (G.editing) commitEdit(true);
      if (e.shiftKey) { if (!G.anc) G.anc = { ...G.act }; } else G.anc = { r, c };
      G.act = { r, c }; G.drag = true; paintSel(false);
      sh.focus({ preventScroll: true });
      e.preventDefault();
      if (wasAct && e.button === 0 && !e.shiftKey) {
        const col = G.cols[c]; G.drag = false;
        if (col.type === 'link') openDrawer(G.vis[r], col.k);
        else if (!bloqueo(G.vis[r], col)) startEdit();
      }
    });
    sh.addEventListener('mouseover', e => {
      if (!G.drag) return;
      const cell = e.target.closest('td[data-c]'); if (!cell || cell.closest('tfoot')) return;
      G.act = { r: +cell.dataset.r, c: Math.max(1, +cell.dataset.c) }; paintSel(false);
    });
    document.addEventListener('mouseup', () => { if (!G.drag) return; G.drag = false; if (G.anc && G.anc.r === G.act.r && G.anc.c === G.act.c) G.anc = null; });
    sh.addEventListener('dblclick', e => { const cell = e.target.closest('td[data-c]'); if (cell && !e.target.closest('.cin') && !e.target.closest('[data-open]') && !cell.closest('tfoot') && !G.editing) startEdit(); });
    sh.addEventListener('click', e => { const b = e.target.closest('[data-open]'); if (b) openDrawer(G.vis[+b.dataset.open]); });
    sh.addEventListener('keydown', e => {
      if (G.editing) return;
      const k = e.key, mod = e.ctrlKey || e.metaKey;
      if (mod && k.toLowerCase() === 'z') { e.preventDefault(); return undo(); }
      if (mod && k.toLowerCase() === 'a') { e.preventDefault(); G.anc = { r: 0, c: 2 }; G.act = { r: G.vis.length - 1, c: G.cols.length - 1 }; return paintSel(false); }
      if (mod) return; // copiar y pegar llegan por los eventos copy/paste
      const nav = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
      if (nav[k]) { e.preventDefault(); return move(...nav[k], e.shiftKey); }
      if (k === 'Tab') { e.preventDefault(); return move(0, e.shiftKey ? -1 : 1); }
      if (k === 'Home') { e.preventDefault(); G.anc = null; G.act.c = 2; return paintSel(); }
      if (k === 'End') { e.preventDefault(); G.anc = null; G.act.c = G.cols.length - 1; return paintSel(); }
      if (k === 'PageDown' || k === 'PageUp') { e.preventDefault(); return move(k === 'PageDown' ? 12 : -12, 0); }
      if (k === 'Escape') { G.anc = null; return paintSel(false); }
      const row = G.vis[G.act.r], col = G.cols[G.act.c];
      if (!row || !col) return;
      if (k === ' ' && col.k === 'nombre') { e.preventDefault(); return openDrawer(row); }
      if (k === 'Enter' || k === 'F2') {
        e.preventDefault();
        if (col.k === 'nombre' || col.type === 'link') return openDrawer(row, col.type === 'link' ? col.k : null);
        const b = bloqueo(row, col);
        if (!b) return startEdit();
        return k === 'Enter' && (b === 'calc') ? move(e.shiftKey ? -1 : 1, 0) : explicar(row, col);
      }
      if (k === 'Delete' || k === 'Backspace') { e.preventDefault(); return limpiar(); }
      if (/^[0-9]$/.test(k)) { e.preventDefault(); if (col.type === 'select') return startEdit(); return bloqueo(row, col) ? explicar(row, col) : startEdit(k); }
    });
    sh.addEventListener('copy', e => {
      if (G.editing) return;
      const g = range(), lines = [];
      for (let r = g.r1; r <= g.r2; r++) {
        const row = G.vis[r], out = [];
        for (let c = g.c1; c <= g.c2; c++) {
          const col = G.cols[c];
          if (col.k === 'nombre') out.push(row.nombre);
          else if (col.k === 'esquema') out.push((H.esquemas.find(x => x.valor === row.f.esquema) || {}).etiqueta || '');
          else if (col.k === 'zona_id') out.push(row.f.zona || '');
          else if (col.type === 'status') out.push(row.empty ? 'Sin llenar' : ESTADO[row.f.estado][0]);
          else if (col.type === 'info' || col.type === 'sem') out.push('');
          else if (col.type === 'link') out.push(String((row.f.celdas[col.op] || {})[col.k] || 0));
          else { const v = cellVal(row, col); out.push(v == null ? '' : String(v)); }
        }
        lines.push(out.join('\t'));
      }
      e.clipboardData.setData('text/plain', lines.join('\n'));
      e.preventDefault();
      const n = (g.r2 - g.r1 + 1) * (g.c2 - g.c1 + 1);
      toast(n > 1 ? `${n} celdas copiadas` : 'Copiado', 1200);
    });
    sh.addEventListener('paste', e => {
      if (G.editing) return;
      e.preventDefault();
      const txt = (e.clipboardData.getData('text/plain') || '').replace(/\r/g, '').replace(/\n+$/, '');
      if (!txt) return;
      const grid = txt.split('\n').map(l => l.split('\t'));
      const g = range(), single = grid.length === 1 && grid[0].length === 1;
      const changes = []; let skipped = 0, bad = 0;
      // Un solo valor sobre una selección llena toda la selección (como en Excel)
      const rows = single ? g.r2 - g.r1 + 1 : grid.length, cols = single ? g.c2 - g.c1 + 1 : Math.max(...grid.map(x => x.length));
      const r0 = single ? g.r1 : G.act.r, c0 = single ? g.c1 : G.act.c;
      for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) {
        const row = G.vis[r0 + i], col = G.cols[c0 + j];
        if (!row || !col) continue;
        const raw = single ? grid[0][0] : (grid[i] || [])[j];
        if (raw == null) continue;
        if (!col.op || !['num', 'money'].includes(col.type) || bloqueo(row, col)) { skipped++; continue; }
        const v = parseNum(raw); if (isNaN(v) || v < 0) { bad++; continue; }
        changes.push({ row, col, v });
      }
      const n = setVals(changes);
      toast(`${n} celda${n === 1 ? '' : 's'} pegada${n === 1 ? '' : 's'}${skipped ? ` · ${skipped} no editables` : ''}${bad ? ` · ${bad} no eran números` : ''}`, 2600);
    });
  }
  function limpiar() {
    const g = range(), ch = [];
    for (let r = g.r1; r <= g.r2; r++) for (let c = g.c1; c <= g.c2; c++) { const row = G.vis[r], col = G.cols[c]; if (row && col && col.op && !bloqueo(row, col)) ch.push({ row, col, v: 0 }); }
    if (ch.length) setVals(ch);
    else { const row = G.vis[G.act.r], col = G.cols[G.act.c]; if (row && col) explicar(row, col); }
  }
  async function aprobarLote() {
    const r = H.resumen;
    const ok = await ask({ tone: 'ok', icon: '✅', title: `¿Aprobar ${r.aprobables} liquidaciones?`, message: 'Se aprueban las enviadas sin alertas rojas ni problemas sin resolver. Las amarillas también: revísalas antes si quieres.', confirmText: 'Sí, aprobar' });
    if (!ok) return;
    try { const x = await api('POST', '/api/admin/liq/aprobar-lote?sede_id=' + S.sede, { fecha: S.fecha }); toast(`${x.aprobadas} aprobadas${x.no_aprobadas ? ` · ${x.no_aprobadas} quedaron para revisar` : ''}`, 4000); hoja(); }
    catch (e) { toast(e.message); }
  }

  // =====================================================================
  // PANEL LATERAL (detalle de una liquidación o de un mensajero sin llenar)
  // =====================================================================
  let DW = { row: null, tab: 'resumen' };
  function closeDrawer() {
    const d = $('lqDrawer');
    if (d) { d.remove(); document.body.classList.remove('dw-open'); }
    if ($('sheet') && S.view === 'hoja') $('sheet').focus({ preventScroll: true });
  }
  function drawerShell(html) {
    let d = $('lqDrawer');
    if (!d) {
      d = document.createElement('aside'); d.id = 'lqDrawer'; d.className = 'drawer'; d.setAttribute('role', 'dialog'); d.tabIndex = -1;
      document.body.appendChild(d); document.body.classList.add('dw-open');
      d.addEventListener('keydown', e => { if (e.key === 'Escape' && $('modal').classList.contains('hidden') && !document.querySelector('.dlg-ov')) closeDrawer(); });
      d.addEventListener('click', e => { if (!e.target.closest('.menu-wrap')) d.querySelectorAll('.menu').forEach(m => m.classList.add('hidden')); });
    }
    d.innerHTML = `<button class="mx dwx" id="dwx" aria-label="Cerrar">✕</button>${html}`;
    $('dwx').onclick = closeDrawer;
    d.focus({ preventScroll: true });
    return d;
  }
  async function openDrawer(row, tab) {
    if (!row) return;
    if (G.editing) commitEdit(true);
    DW = { row, tab: tab || (DW.row && DW.row.key === row.key ? DW.tab : 'resumen') };
    if (row.empty) return drawerEmpty(row);
    const d = drawerShell('<p class="muted" style="padding:20px">Cargando…</p>');
    let l;
    try { l = await api('GET', '/api/admin/liq/' + row.f.id); } catch (e) { d.innerHTML = `<div class="banner b-bad">${esc(e.message)}</div>`; return; }
    drawerLiq(row, l);
  }
  function drawerEmpty(row) {
    const nv = row.novedad, NV = H.novedades;
    drawerShell(`
      <div class="dwh">${avatar({ foto_id: row.foto_id, full_name: row.nombre })}<div><h2>${esc(row.nombre)}</h2><div class="muted">${esc(diaSemana(S.fecha))} ${fF(S.fecha)}</div></div></div>
      <div class="dwb">${nv ? `<div class="exccard"><div class="ei">${NV[nv.tipo][1]}</div><div><b>${esc(NV[nv.tipo][0])}</b>${nv.nota ? `<div>${esc(nv.nota)}</div>` : ''}<div class="small muted">Registrada por ${esc(nv.autor || '—')}</div></div></div>
          <p class="small muted">Con excusa no cuenta como “sin llenar” en los informes ni en el seguimiento.</p>
          <div class="actions" style="justify-content:flex-start"><button class="btn sec" id="dwEx">✏️ Cambiar excusa</button><button class="btn sec" id="dwQx">Quitar excusa</button></div>`
        : `<div class="banner b-warn">No ha llenado la liquidación de este día.</div>
          <div class="dwbig"><button class="btn block" id="dwFill">✏️ Llenarla yo en la hoja</button><button class="btn sec block" id="dwEx">🗒 Poner excusa (incapacidad, permiso, vacaciones…)</button></div>
          <p class="small muted">Si la llenas tú, queda marcada como “llenada por el liquidador”, con tu nombre y la hora de cada cambio.</p>`}
        <button class="btn sm sec" id="dwSeg" style="margin-top:12px">👤 Ver su seguimiento</button></div>`);
    const reopen = () => refresh().then(() => { const nr = G.rows.find(x => x.user_id === row.user_id && x.empty); if (nr) drawerEmpty(nr); else closeDrawer(); });
    if ($('dwFill')) $('dwFill').onclick = () => { closeDrawer(); const r = G.vis.indexOf(row); const c = G.cols.findIndex(x => x.op); if (r >= 0 && c >= 0) { G.act = { r, c }; G.anc = null; paintSel(); $('sheet').focus(); toast('Escribe los números y pasa con Tab o Enter', 2500); } };
    $('dwEx').onclick = () => excusaDialog({ user_id: row.user_id, nombre: row.nombre, fecha: S.fecha, nov: nv }, reopen);
    if ($('dwQx')) $('dwQx').onclick = async () => { try { await api('DELETE', '/api/admin/liq/novedades/' + nv.id); toast('Excusa quitada'); reopen(); } catch (e) { toast(e.message); } };
    $('dwSeg').onclick = () => { closeDrawer(); A.go('liq-seguimiento'); setTimeout(() => verMensajero(row.user_id), 400); };
  }
  function drawerLiq(row, l) {
    const r = l.resultado || {}, abierta = ABIERTA(l.estado);
    const alertas = [...(l.bloqueantes || []).map(b => ({ ...b, severidad: 'BLOQ' })), ...(l.alertas || [])];
    const trs = l.operadores.flatMap(o => o.transferencias.map(t => ({ ...t, op: o.nombre })));
    const ves = l.operadores.flatMap(o => o.veredas.map(v => ({ ...v, op: o.nombre })));
    const hayTr = l.operadores.some(o => o.campos.transferencias) || trs.length, hayVe = l.operadores.some(o => o.campos.veredas) || ves.length;
    const ll = row.f.llenado || {};
    const linea = [l.created_at && `🆕 Creada ${fechaHora(l.created_at)}${row.f.creada_por ? ' por ' + esc(row.f.creada_por) : ' por el mensajero'}`,
      ll.mensajero_desde && `📱 El mensajero llenó de ${hora(ll.mensajero_desde)} a ${hora(ll.mensajero_hasta)}`,
      l.enviada_at && `📤 Enviada ${fechaHora(l.enviada_at)}${row.f.a_tiempo === false ? ' <b class="late">tarde</b>' : ''}`,
      ll.admin_hasta && `✏️ Último cambio del liquidador ${fechaHora(ll.admin_hasta)}`,
      l.aprobada_at && `✅ Aprobada por ${esc(l.aprobada_por_nombre || '')} ${fechaHora(l.aprobada_at)}`].filter(Boolean);
    const tabs = [['resumen', 'Resumen'], ...(hayTr ? [['transferencias', `Transferencias (${trs.length})`]] : []), ...(hayVe ? [['veredas', `Veredas (${ves.length})`]] : []), ['historial', `Historial (${l.cambios.length})`]];
    if (!tabs.some(t => t[0] === DW.tab)) DW.tab = 'resumen';
    const d = drawerShell(`
      <div class="dwh">${avatar({ foto_id: l.user_foto, full_name: l.full_name })}<div style="min-width:0"><h2>${esc(l.full_name)}</h2>
        <div class="muted">${esc(diaSemana(l.fecha))} ${fF(l.fecha)}${l.linea > 1 ? ' · línea ' + l.linea : ''}</div>
        <div class="pf-tags">${estadoPill(l.estado)} ${abierta && SEM[l.semaforo] ? `<span class="pill p-na">${SEM[l.semaforo][0]} ${SEM[l.semaforo][1]}</span>` : ''}</div></div></div>
      <ul class="dwtl">${linea.map(x => `<li>${x}</li>`).join('')}</ul>
      <nav class="dwtabs">${tabs.map(([k, t]) => `<button data-dt="${k}" class="${DW.tab === k ? 'on' : ''}">${t}</button>`).join('')}</nav>
      <div class="dwb" id="dwb"></div>
      <div class="dwf">
        <div class="menu-wrap"><button class="btn sm sec" id="dwMore">⋯ Más</button><div class="menu up hidden" id="dwMoreL">
          <button data-a="print">🖨 Imprimir comprobante</button><button data-a="linea">＋ Otra línea este día</button>
          ${['APROBADA', 'ANULADA'].includes(l.estado) ? '<button data-a="reabrir">↺ Reabrir</button>' : ''}
          ${l.estado !== 'ANULADA' ? '<button data-a="anular" class="danger">Anular</button>' : ''}</div></div>
        <span class="grow"></span>
        ${l.estado === 'ENVIADA' ? '<button class="btn sec" id="dwOb">↩️ Devolver</button>' : ''}
        ${abierta ? `<button class="btn" id="dwAp" ${l.bloqueantes.length ? 'disabled title="Tiene problemas sin resolver"' : ''}>✅ Aprobar</button>` : ''}
        ${l.estado === 'APROBADA' ? '<button class="btn sec" id="dwRe">↺ Reabrir</button>' : ''}
      </div>`);
    const body = $('dwb');
    const after = async () => { await refresh(); const nr = G.rows.find(x => x.f.id === l.id) || row; openDrawer(nr); };
    const verDet = () => {
      if (DW.tab === 'resumen') {
        body.innerHTML = `
          ${l.nota && l.estado !== 'APROBADA' ? `<div class="banner ${l.estado === 'ANULADA' ? 'b-bad' : 'b-warn'}">${l.estado === 'ANULADA' ? 'Anulada' : 'Nota'}: ${esc(l.nota)}</div>` : ''}
          ${alertas.length && abierta ? alertas.map(a => `<div class="al ${a.severidad === 'AMARILLA' ? 'media' : 'alta'}"><div class="w"><div class="tt">${a.severidad === 'BLOQ' ? '⛔ No se puede aprobar' : (a.severidad === 'ROJA' ? '🔴 ' : '🟡 ') + esc(ALERTA_TXT[a.codigo] || a.codigo)}</div><div class="small">${esc(a.mensaje)}</div></div></div>`).join('') : ''}
          <div class="lqbig2 ${r.efectivoNeto < 0 ? 'neg' : ''}"><span>${r.efectivoNeto < 0 ? 'La empresa le debe' : 'Debe entregar en efectivo'}</span><b>${pesos(Math.abs(r.efectivoNeto || 0))}</b></div>
          <table class="t dwt">
            <tr><td>Jornada</td><td class="num">${esc(l.esquema_txt)}${l.zona_nombre ? ' · ' + esc(l.zona_nombre) : ''}</td></tr>
            <tr><td>Paquetes gestionados</td><td class="num">${r.gestionadosTotales}</td></tr>
            ${['RUTA_ESTANDAR', 'PRIORITARIO'].includes(l.esquema) ? `<tr><td>Extras sobre el mínimo (${l.paqueteo_minimo}${l.minimo_motivo ? '*' : ''})</td><td class="num">${r.extrasAPagar}</td></tr>` : ''}
            <tr><td>Paquetes: ${r.paquetesPagables} × ${pesos(r.tarifaAplicada)}</td><td class="num">${pesos(r.pagoPaquetes)}</td></tr>
            ${r.veredasTotales ? `<tr><td>Veredas: ${r.veredasTotales} × ${pesos(l.tarifas.vereda)}</td><td class="num">${pesos(r.pagoVeredas)}</td></tr>` : ''}
            ${l.otros_pagos ? `<tr><td>Otros pagos <span class="muted small">${esc(l.otros_motivo || '')}</span></td><td class="num">${pesos(l.otros_pagos)}</td></tr>` : ''}
            <tr class="tt"><td>Le pagamos</td><td class="num">${pesos(r.totalAPagar)}</td></tr>
            <tr><td>Efectivo recaudado (sin transferencias)</td><td class="num">${pesos(r.recaudoTotal)}</td></tr>
          </table>
          ${l.minimo_motivo ? `<p class="small muted">* Mínimo especial: ${esc(l.minimo_motivo)}</p>` : ''}
          <p class="small muted">💡 La jornada, la zona, el mínimo, los números y los otros pagos se cambian directamente en la hoja.</p>`;
      } else if (DW.tab === 'transferencias') {
        body.innerHTML = (trs.length ? trs.map(t => `
          <div class="lqtr ${t.verificacion.toLowerCase()}">
            ${t.foto_id ? `<a href="${fotoUrl(t.foto_id)}" target="_blank" rel="noopener" title="Abrir comprobante"><img src="${thumbUrl(t.foto_id)}" alt="Comprobante" loading="lazy"></a>` : '<span class="lqnof">Sin foto</span>'}
            <div class="w"><b>${pesos(t.monto)}</b> · ${esc(t.canal)} <span class="muted small">${esc(t.op)}</span>
              <div class="small">Ref. <b>${esc(t.referencia)}</b>${t.hora ? ' · ' + h12(t.hora) : ''}${t.titular ? ' · ' + esc(t.titular) : ''}</div>
              ${t.verificacion === 'RECHAZADA' ? `<div class="small" style="color:var(--bad)">Rechazada: ${esc(t.nota || '')}</div>` : t.verificacion === 'VERIFICADA' ? '<div class="small" style="color:var(--ok)">✔ Verificada</div>' : '<div class="small muted">Sin verificar</div>'}
              ${abierta ? `<div class="actions" style="justify-content:flex-start;margin-top:6px">
                ${t.verificacion !== 'VERIFICADA' ? `<button class="btn sm sec" data-ver="${t.id}">✔ Verificada</button>` : ''}
                ${t.verificacion !== 'RECHAZADA' ? `<button class="btn sm sec" data-rech="${t.id}">✖ Rechazar</button>` : ''}
                <button class="btn sm sec" data-tdel="${t.id}" title="Borrar">🗑</button></div>` : ''}
            </div></div>`).join('') : '<p class="muted">No hay transferencias.</p>') + (abierta ? '<button class="btn sec block" id="addTr" style="margin-top:10px">＋ Agregar transferencia</button>' : '');
      } else if (DW.tab === 'veredas') {
        body.innerHTML = (ves.length ? `<ul class="list">${ves.map(v => `<li><span class="who">${v.foto_id ? `<a href="${fotoUrl(v.foto_id)}" target="_blank" rel="noopener"><img class="lqvimg" src="${thumbUrl(v.foto_id)}" alt=""></a>` : '🏡'}<span><b>${esc(v.municipio)}</b><br><span class="small muted">${esc([v.direccion, v.paciente, v.op].filter(Boolean).join(' · '))}</span></span></span>${abierta ? `<button class="btn sm sec" data-vdel="${v.id}">🗑</button>` : ''}</li>`).join('')}</ul>` : '<p class="muted">No hay veredas.</p>')
          + (abierta ? '<button class="btn sec block" id="addVe" style="margin-top:10px">＋ Agregar vereda</button>' : '');
      } else {
        body.innerHTML = historialHtml(l.cambios);
      }
      bindDet();
    };
    const bindDet = () => {
      const verif = async (tid, v, nota) => { try { await api('PUT', '/api/admin/liq/transferencias/' + tid, { verificacion: v, nota }); after(); } catch (e) { toast(e.message); } };
      body.querySelectorAll('[data-ver]').forEach(x => x.onclick = () => verif(x.dataset.ver, 'VERIFICADA'));
      body.querySelectorAll('[data-rech]').forEach(x => x.onclick = async () => {
        const nota = await ask({ tone: 'danger', title: 'Rechazar transferencia', message: 'No se podrá aprobar hasta que se corrija.', input: { label: '¿Por qué?', placeholder: 'Ej: no aparece en la cuenta' }, validate: v => v ? '' : 'Escribe el motivo', confirmText: 'Rechazar' });
        if (nota) verif(x.dataset.rech, 'RECHAZADA', nota);
      });
      const borrar = async (kind, sub, t) => { if (!(await ask({ tone: 'danger', title: t, confirmText: 'Sí, borrar' }))) return; try { await api('DELETE', `/api/admin/liq/${l.id}/${kind}/${sub}`); after(); } catch (e) { toast(e.message); } };
      body.querySelectorAll('[data-tdel]').forEach(x => x.onclick = () => borrar('transferencias', x.dataset.tdel, '¿Borrar esta transferencia?'));
      body.querySelectorAll('[data-vdel]').forEach(x => x.onclick = () => borrar('veredas', x.dataset.vdel, '¿Borrar esta vereda?'));
      if ($('addTr')) $('addTr').onclick = () => addItem(l, 'transferencia', after);
      if ($('addVe')) $('addVe').onclick = () => addItem(l, 'vereda', after);
    };
    d.querySelectorAll('[data-dt]').forEach(b => b.onclick = () => { DW.tab = b.dataset.dt; d.querySelectorAll('[data-dt]').forEach(x => x.classList.toggle('on', x === b)); verDet(); });
    verDet();
    const accion = async (path, body2, msg) => { try { await api('POST', `/api/admin/liq/${l.id}/${path}`, body2 || {}); toast(msg); after(); } catch (e) { toast(e.message, 5000); } };
    if ($('dwAp')) $('dwAp').onclick = async () => {
      const rojas = (l.alertas || []).filter(a => a.severidad === 'ROJA');
      if (rojas.length && !(await ask({ tone: 'warn', title: 'Tiene alertas rojas', message: '¿Ya las revisaste y aun así la apruebas?', items: rojas.map(a => ALERTA_TXT[a.codigo] || a.codigo), confirmText: 'Sí, aprobar' }))) return;
      accion('aprobar', {}, 'Aprobada');
    };
    if ($('dwOb')) $('dwOb').onclick = async () => {
      const nota = await ask({ tone: 'warn', icon: '↩️', title: 'Devolver al mensajero', message: 'La verá en su celular con tu mensaje, la corrige y la vuelve a enviar.', input: { label: '¿Qué debe corregir?', placeholder: 'Ej: revisa las devoluciones' }, validate: v => v ? '' : 'Escribe qué debe corregir', confirmText: 'Devolver' });
      if (nota) accion('observar', { nota }, 'Devuelta al mensajero');
    };
    const reabrir = async () => { const nota = await ask({ tone: 'warn', title: 'Reabrir', message: 'Vuelve a quedar por revisar y se puede corregir.', input: { label: 'Motivo', placeholder: 'Ej: faltaba una vereda' }, validate: v => v ? '' : 'Escribe el motivo', confirmText: 'Reabrir' }); if (nota) accion('reabrir', { nota }, 'Reabierta'); };
    if ($('dwRe')) $('dwRe').onclick = reabrir;
    $('dwMore').onclick = e => { e.stopPropagation(); $('dwMoreL').classList.toggle('hidden'); };
    $('dwMoreL').querySelectorAll('[data-a]').forEach(b => b.onclick = async () => {
      $('dwMoreL').classList.add('hidden');
      const a = b.dataset.a;
      if (a === 'print') return openWeb({ tipo: 'liquidacion', id: l.id });
      if (a === 'reabrir') return reabrir();
      if (a === 'anular') { const nota = await ask({ tone: 'danger', title: 'Anular liquidación', message: 'No cuenta en totales ni en Excel. Se puede reabrir.', input: { label: 'Motivo', placeholder: 'Ej: registrada por error' }, validate: v => v ? '' : 'Escribe el motivo', confirmText: 'Anular' }); if (nota) accion('anular', { nota }, 'Anulada'); }
      if (a === 'linea') {
        if (!(await ask({ tone: 'info', icon: '＋', title: 'Agregar otra línea', message: `Para cuando ${l.full_name} trabajó dos jornadas distintas el mismo día (ej. ruta y apoyo externo). Cada línea se liquida aparte.`, confirmText: 'Agregar' }))) return;
        try { await api('POST', '/api/admin/liq/crear', { user_id: l.user_id, fecha: l.fecha }); toast('Línea agregada'); refresh(); } catch (e) { toast(e.message); }
      }
    });
  }
  /** Historial campo por campo: quién, qué y a qué hora. */
  function historialHtml(cambios) {
    if (!cambios.length) return '<p class="muted">Sin cambios registrados.</p>';
    const fmt = (c, v) => v == null || v === '' ? '—' : ['domicilios', 'cuotas', 'otros pagos'].includes(c.campo) ? pesos(Number(v)) : esc(v);
    let lastDay = '';
    return `<ol class="hist">${cambios.map(c => {
      const day = new Date(c.created_at).toLocaleDateString('es-CO', { timeZone: 'America/Bogota', weekday: 'long', day: 'numeric', month: 'long' });
      const head = day !== lastDay ? `<li class="hd">${esc(day)}</li>` : ''; lastDay = day;
      const who = c.origen === 'mensajero' ? `<span class="who-m">📱 ${esc((c.full_name || 'Mensajero').split(' ')[0])}</span>` : c.origen === 'admin' ? `<span class="who-a">🧑‍💼 ${esc((c.full_name || 'Liquidador').split(' ')[0])}</span>` : '<span class="who-s">⚙️ Sistema</span>';
      const what = c.campo === 'estado' ? `<b>${esc(c.despues)}</b>`
        : ['transferencia', 'vereda', 'verificación'].includes(c.campo) ? `${c.operador ? esc(c.operador) + ' · ' : ''}${c.campo === 'verificación' ? '' : esc(c.campo[0].toUpperCase() + c.campo.slice(1)) + ': '}${c.antes && c.despues === 'borrada' ? `<s>${esc(c.antes)}</s> borrada` : esc(c.despues)}`
        : `${c.operador ? esc(c.operador) + ' · ' : ''}${esc(c.campo_txt[0].toUpperCase() + c.campo_txt.slice(1))}: <span class="from">${fmt(c, c.antes)}</span> → <b>${fmt(c, c.despues)}</b>`;
      const t = c.updated_at && Math.abs(new Date(c.updated_at) - new Date(c.created_at)) > 60000 ? `${hora(c.created_at)}–${hora(c.updated_at)}` : hora(c.created_at);
      return `${head}<li><time>${t}</time>${who}<span class="what">${what}</span></li>`;
    }).join('')}</ol>`;
  }
  /** Formulario para agregar transferencia o vereda. */
  function addItem(l, kind, after) {
    const tr = kind === 'transferencia', cfg = S.cfg;
    const ops = l.operadores.filter(o => tr ? o.campos.transferencias : o.campos.veredas);
    if (!ops.length) return toast('Esta sede no tiene ese campo activo');
    const fotoObl = tr && l.campos && l.campos.foto_comprobante;
    const b = modal(`<h2>${tr ? '📲 Agregar transferencia' : '🏡 Agregar vereda'} · ${esc(l.full_name)}</h2><form id="itf"><div class="fgrid">
      ${ops.length > 1 ? `<label class="f"><span>Operador</span><select name="operador_id">${ops.map(o => `<option value="${o.id}">${esc(o.nombre)}</option>`).join('')}</select></label>` : `<input type="hidden" name="operador_id" value="${ops[0].id}">`}
      ${tr ? `<label class="f"><span>Valor</span><input type="text" inputmode="numeric" name="monto" required></label>
        <label class="f"><span>Canal</span><select name="canal">${cfg.canales.map(c => `<option value="${c.valor}">${esc(c.etiqueta)}</option>`).join('')}</select></label>
        <label class="f"><span>Referencia</span><input type="text" name="referencia" required maxlength="60"></label>
        <label class="f"><span>Hora</span><input type="time" name="hora"></label>
        <label class="f"><span>Quién pagó (opcional)</span><input type="text" name="titular" maxlength="80"></label>`
      : `<label class="f"><span>Municipio o vereda</span><input type="text" name="municipio" required maxlength="80"></label>
        <label class="f"><span>Dirección</span><input type="text" name="direccion" maxlength="120"></label>
        <label class="f"><span>Paciente</span><input type="text" name="paciente" maxlength="80"></label>`}
      </div>
      <label class="f"><span>${tr ? `Foto del comprobante${fotoObl ? ' (obligatoria)' : ' (opcional)'}` : 'Foto (opcional)'}</span><input type="file" name="foto" accept="image/*" ${fotoObl ? 'required' : ''}></label>
      <div class="actions"><button type="button" class="btn sec" id="itc">Cancelar</button><button class="btn" id="itok">Guardar</button></div></form>`);
    b.querySelector('#itc').onclick = closeModal;
    if (tr) { const m = b.querySelector('[name=monto]'); m.oninput = () => { const n = parseNum(m.value); if (!isNaN(n) && n >= 1000) m.value = miles(n); }; }
    b.querySelector('#itf').onsubmit = async e => {
      e.preventDefault();
      const f = e.target, x = A.formData(f), file = f.foto.files[0], ok = b.querySelector('#itok');
      ok.disabled = true; ok.textContent = 'Guardando…';
      try {
        const foto_id = file ? await A.uploadPhoto(file, tr ? 'comprobante' : 'vereda') : null;
        delete x.foto;
        await api('POST', `/api/admin/liq/${l.id}/${tr ? 'transferencias' : 'veredas'}`, { ...x, operador_id: Number(x.operador_id), monto: parseNum(x.monto), foto_id });
        closeModal(); toast(tr ? 'Transferencia agregada' : 'Vereda agregada'); after();
      } catch (er) { toast(er.message, 4000); ok.disabled = false; ok.textContent = 'Guardar'; }
    };
  }
  /** Excusa: por qué no llenó. Se puede poner para varios días seguidos (vacaciones, incapacidad). */
  function excusaDialog({ user_id, nombre, fecha, nov }, after) {
    const tipos = S.novedades || {};
    const b = modal(`<h2>🗒 Excusa · ${esc(nombre)}</h2><form id="exf">
      <div class="f"><span class="lql">Motivo</span><div class="chips exch">${Object.entries(tipos).map(([k, [t, i]], n) => `<label class="exo"><input type="radio" name="tipo" value="${k}" ${(nov ? nov.tipo === k : n === 0) ? 'checked' : ''}><span>${i} ${esc(t)}</span></label>`).join('')}</div></div>
      <div class="fgrid"><label class="f"><span>Desde</span><input type="date" name="desde" value="${fecha}" required></label>
        <label class="f"><span>Hasta (para varios días)</span><input type="date" name="hasta" value="${fecha}" required></label></div>
      <label class="f"><span>Nota (opcional)</span><input type="text" name="nota" maxlength="300" value="${esc((nov && nov.nota) || '')}" placeholder="Ej: incapacidad de 3 días por gripa"></label>
      <p class="small muted">Los días con excusa no cuentan como “sin llenar”. Si un día ya tiene liquidación, ese día no se cambia.</p>
      <div class="actions"><button type="button" class="btn sec" id="exc">Cancelar</button><button class="btn" id="exok">Guardar excusa</button></div></form>`);
    b.querySelector('#exc').onclick = closeModal;
    b.querySelector('#exf').onsubmit = async e => {
      e.preventDefault();
      const x = A.formData(e.target);
      if (x.hasta < x.desde) return toast('"Hasta" no puede ser antes de "Desde"');
      const dias = []; for (let d = x.desde; d <= x.hasta && dias.length < 62; d = A.addDays(d, 1)) dias.push(d);
      b.querySelector('#exok').disabled = true;
      let ok = 0, ya = 0;
      for (const d of dias) {
        try { await api('POST', '/api/admin/liq/novedades', { user_id, fecha: d, tipo: x.tipo, nota: x.nota }); ok++; }
        catch (er) { if (/ya tiene liquidación/.test(er.message)) ya++; else { toast(er.message); b.querySelector('#exok').disabled = false; return; } }
      }
      closeModal(); toast(`Excusa guardada${dias.length > 1 ? ` en ${ok} días` : ''}${ya ? ` · ${ya} día(s) ya tenían liquidación` : ''}`, 3500);
      if (after) after();
    };
  }

  // =====================================================================
  // RANGO DE FECHAS (historial, informe, seguimiento)
  // =====================================================================
  function rangeBar() {
    const hoy = A.meta().hoy.date;
    S.to = S.to || hoy; S.from = S.from || A.addDays(hoy, -29);
    return `<div class="rbar"><input type="date" id="rF" value="${S.from}" max="${hoy}" aria-label="Desde"><span>→</span><input type="date" id="rT" value="${S.to}" max="${hoy}" aria-label="Hasta">
      <div class="seg2">${[['7', '7 días'], ['30', '30 días'], ['mes', 'Este mes'], ['pmes', 'Mes pasado'], ['90', '90 días']].map(([k, t]) => `<button data-rg="${k}">${t}</button>`).join('')}</div></div>`;
  }
  function bindRange(reload) {
    const hoy = A.meta().hoy.date;
    $('rF').onchange = e => { S.from = e.target.value; reload(); };
    $('rT').onchange = e => { S.to = e.target.value; reload(); };
    A.main().querySelectorAll('[data-rg]').forEach(b => b.onclick = () => {
      const k = b.dataset.rg;
      if (k === 'mes') { S.from = hoy.slice(0, 8) + '01'; S.to = hoy; }
      else if (k === 'pmes') { const d = new Date(hoy.slice(0, 8) + '01T12:00:00Z'); d.setUTCDate(0); S.to = d.toISOString().slice(0, 10); S.from = S.to.slice(0, 8) + '01'; }
      else { S.to = hoy; S.from = A.addDays(hoy, -(Number(k) - 1)); }
      reload();
    });
  }
  const goDia = f => { S.fecha = f; A.go('liq-hoja'); };

  // =====================================================================
  // HISTORIAL POR DÍAS
  // =====================================================================
  async function historial() {
    const main = A.main();
    main.innerHTML = sedeBar(rangeBar()) + '<div id="hb"><p class="muted">Cargando…</p></div>';
    bindSedeBar(); bindRange(historial);
    const h = await api('GET', '/api/admin/liq/historial?' + qs({ sede_id: S.sede, from: S.from, to: S.to }));
    const tot = k => h.dias.reduce((a, d) => a + d[k], 0);
    $('hb').innerHTML = `
      <div class="lhead"><div><h2>Historial de liquidaciones</h2><div class="muted small">${h.dias.length} días con movimiento · ${fF(h.from)} a ${fF(h.to)} · clic en un día para abrir su hoja</div></div><span class="grow"></span>
        <button class="btn sm sec" id="hWeb">🌐 Informe web del rango</button><button class="btn sm sec" id="hX">📗 Excel del rango</button></div>
      ${h.dias.length ? `<div class="card" style="padding:0"><div class="tscroll"><table class="t hist-t"><thead><tr><th>Día</th><th>Estado</th><th>Avance</th><th class="num">Liquidaciones</th><th class="num">Sin llenar</th><th class="num">Excusas</th><th class="num">Tarde</th><th class="num">Paquetes</th><th class="num">Le pagamos</th><th class="num">Efectivo a recibir</th><th></th></tr></thead>
        <tbody>${h.dias.map(d => {
          const est = d.cerrado ? '<span class="pill p-ok">✓ Cerrado</span>' : d.faltan ? `<span class="pill p-bad">Faltan ${d.faltan}</span>` : d.por_revisar ? `<span class="pill p-warn">${d.por_revisar} por revisar</span>` : d.sin_enviar ? `<span class="pill p-na">${d.sin_enviar} sin enviar</span>` : '<span class="pill p-na">—</span>';
          const pct = d.lineas ? Math.round(d.aprobadas * 100 / d.lineas) : 0;
          return `<tr class="click" data-d="${d.fecha}"><td><b>${fF(d.fecha)}</b><div class="small muted">${diaSemana(d.fecha)}${d.festivo ? ' · ' + esc(d.festivo) : !d.laborable ? ' · no laboral' : ''}</div></td>
            <td>${est}${d.rojas ? ` <span class="pill p-bad">🔴 ${d.rojas}</span>` : ''}</td>
            <td><div class="prg ${pct === 100 ? 'ok' : ''}" title="${d.aprobadas} de ${d.lineas} aprobadas"><i style="width:${pct}%"></i></div><span class="small muted">${d.aprobadas}/${d.lineas} aprobadas</span></td>
            <td class="num">${d.lineas}</td><td class="num ${d.faltan ? 'neg' : ''}">${d.faltan || ''}</td><td class="num">${d.excusas || ''}</td><td class="num">${d.tarde || ''}</td>
            <td class="num">${miles(d.gestionados)}</td><td class="num">${pesos(d.pagamos)}</td><td class="num"><b class="${d.neto < 0 ? 'neg' : ''}">${pesos(d.neto)}</b></td>
            <td class="nowrap"><button class="btn sm sec" data-web="${d.fecha}" title="Ver como página web">🌐</button> <button class="btn sm sec" data-xl="${d.fecha}" title="Excel">📗</button></td></tr>`;
        }).join('')}</tbody>
        <tfoot><tr><td><b>Total</b></td><td></td><td></td><td class="num">${tot('lineas')}</td><td class="num">${tot('faltan')}</td><td class="num">${tot('excusas')}</td><td class="num">${tot('tarde')}</td><td class="num">${miles(tot('gestionados'))}</td><td class="num">${pesos(tot('pagamos'))}</td><td class="num"><b>${pesos(tot('neto'))}</b></td><td></td></tr></tfoot></table></div></div>`
        : '<div class="empty">No hay liquidaciones en este rango.</div>'}`;
    $('hWeb').onclick = () => openWeb({ tipo: 'liqinforme', from: S.from, to: S.to });
    $('hX').onclick = () => download('/api/admin/liq/export/periodo.xlsx?' + qs({ from: S.from, to: S.to, sede_id: S.sede }));
    main.querySelectorAll('tr[data-d]').forEach(tr => tr.onclick = e => { if (!e.target.closest('button')) goDia(tr.dataset.d); });
    main.querySelectorAll('[data-web]').forEach(b => b.onclick = () => openWeb({ tipo: 'liqdia', fecha: b.dataset.web }));
    main.querySelectorAll('[data-xl]').forEach(b => b.onclick = () => download('/api/admin/liq/export/dia.xlsx?' + qs({ fecha: b.dataset.xl, sede_id: S.sede })));
  }

  // =====================================================================
  // INFORME (KPIs)
  // =====================================================================
  async function informe() {
    const main = A.main();
    main.innerHTML = sedeBar(rangeBar()) + '<div id="ib"><p class="muted">Cargando…</p></div>';
    bindSedeBar(); bindRange(informe);
    const d = await api('GET', '/api/admin/liq/informe?' + qs({ sede_id: S.sede, from: S.from, to: S.to }));
    const k = d.kpis, pct = v => v == null ? '—' : v + '%';
    const tone = v => v == null ? '' : v >= 95 ? 'ok' : v >= 80 ? 'warn' : 'bad';
    const maxDia = Math.max(1, ...d.por_dia.map(x => Math.max(x.neto, x.pagamos)));
    const maxOp = Math.max(1, ...d.por_operador.map(o => o.gestionados));
    const maxCanal = Math.max(1, ...d.por_canal.map(c => c.monto));
    $('ib').innerHTML = `
      <div class="lhead"><div><h2>Informe de liquidación</h2><div class="muted small">${fF(d.from)} a ${fF(d.to)} · ${k.mensajeros} mensajeros · ${k.liquidaciones} liquidaciones</div></div><span class="grow"></span>
        <button class="btn sm sec" id="iWeb">🌐 Ver como página web / PDF</button><button class="btn sm sec" id="iX">📗 Excel</button></div>
      <h3 class="sec-t">💵 Dinero</h3>
      <div class="kpis">
        <div class="kpi"><div class="v">${pesos(k.neto)}</div><div class="l">Efectivo a recibir de mensajeros</div></div>
        <div class="kpi"><div class="v">${pesos(k.pagamos)}</div><div class="l">Pagado a mensajeros · paquetes ${pesos(k.pago_paquetes)} · veredas ${pesos(k.pago_veredas)}${k.otros ? ' · otros ' + pesos(k.otros) : ''}</div></div>
        <div class="kpi"><div class="v">${pesos(k.cobrado)}</div><div class="l">Cobrado en total</div></div>
        <div class="kpi ${k.pct_transferencias > 60 ? 'warn' : ''}"><div class="v">${pesos(k.transferencias)}</div><div class="l">Por transferencia (${pct(k.pct_transferencias)} de lo cobrado)</div></div>
        <div class="kpi ${k.dias_negativos ? 'bad' : ''}"><div class="v">${k.dias_negativos}</div><div class="l">Jornadas en que la empresa quedó debiendo</div></div>
      </div>
      <h3 class="sec-t">📦 Operación</h3>
      <div class="kpis">
        <div class="kpi"><div class="v">${miles(k.gestionados)}</div><div class="l">Paquetes gestionados</div></div>
        <div class="kpi"><div class="v">${miles(k.extras)}</div><div class="l">Paquetes extra pagados</div></div>
        <div class="kpi"><div class="v">${k.prom_paquetes == null ? '—' : k.prom_paquetes}</div><div class="l">Paquetes promedio por jornada de ruta</div></div>
        <div class="kpi"><div class="v">${miles(k.veredas)}</div><div class="l">Entregas en vereda</div></div>
      </div>
      <h3 class="sec-t">✅ Cumplimiento y control</h3>
      <div class="kpis">
        <div class="kpi ${tone(k.cumplimiento)}"><div class="v">${pct(k.cumplimiento)}</div><div class="l">Cumplimiento (${k.llenadas} de ${k.esperadas} esperadas)</div></div>
        <div class="kpi ${tone(k.a_tiempo)}"><div class="v">${pct(k.a_tiempo)}</div><div class="l">Enviadas a tiempo</div></div>
        <div class="kpi ${k.faltantes ? 'bad' : 'ok'}"><div class="v">${k.faltantes}</div><div class="l">Días sin llenar (sin excusa)</div></div>
        <div class="kpi"><div class="v">${k.excusas}</div><div class="l">Días con excusa</div></div>
        <div class="kpi"><div class="v">${k.por_admin}</div><div class="l">Llenadas por el liquidador</div></div>
        <div class="kpi ${k.pendientes ? 'warn' : 'ok'}"><div class="v">${k.pendientes}</div><div class="l">Sin aprobar</div></div>
        <div class="kpi ${k.rojas ? 'bad' : ''}"><div class="v">${k.rojas}</div><div class="l">Con alertas rojas</div></div>
        <div class="kpi ${k.rechazadas ? 'bad' : ''}"><div class="v">${k.rechazadas}</div><div class="l">Transferencias rechazadas</div></div>
      </div>
      <div class="card"><h3>Día a día</h3>
        <div class="bars2">${d.por_dia.map(x => `<div class="b2" title="${fF(x.fecha)}\nEfectivo a recibir: ${pesos(x.neto)}\nLe pagamos: ${pesos(x.pagamos)}\nPaquetes: ${x.gestionados}" data-d="${x.fecha}"><i class="n" style="height:${Math.max(0, x.neto) * 100 / maxDia}%"></i><i class="p" style="height:${x.pagamos * 100 / maxDia}%"></i></div>`).join('')}</div>
        <div class="xlab"><span>${fF(d.from)}</span><span>${fF(d.to)}</span></div>
        <div class="legend"><span><i style="background:#0f766e"></i>Efectivo a recibir</span><span><i style="background:#93c5fd"></i>Le pagamos</span></div></div>
      <div class="grid2">
        <div class="card"><h3>Por operador</h3>${d.por_operador.map(o => `<div class="hbar"><span>${esc(o.nombre)}</span><div class="tr"><div class="fi" style="width:${o.gestionados * 100 / maxOp}%"></div></div><span class="num">${miles(o.gestionados)}</span></div><div class="small muted" style="margin:-4px 0 8px">Cobrado ${pesos(o.cobrado)} · devueltos ${miles(o.devoluciones)}</div>`).join('') || '<p class="muted">Sin datos.</p>'}</div>
        <div class="card"><h3>Transferencias por canal</h3>${d.por_canal.map(c => `<div class="hbar hb2"><span>${esc(c.canal)} <span class="muted small">(${c.n})</span></span><div class="tr"><div class="fi" style="width:${c.monto * 100 / maxCanal}%"></div></div><span class="num small">${pesos(c.monto)}</span></div>`).join('') || '<p class="muted">Sin transferencias.</p>'}</div>
      </div>
      <div class="grid2">
        <div class="card"><h3>Mensajeros</h3><div class="tscroll"><table class="t"><thead><tr><th>Mensajero</th><th class="num">Jornadas</th><th class="num">Paquetes</th><th class="num">Le pagamos</th><th class="num">Entregó</th><th class="num">🔴</th></tr></thead>
          <tbody>${d.por_mensajero.map(m => `<tr class="click" data-u="${m.user_id}"><td><div class="who">${avatar(m, 'xs')}<b>${esc(m.nombre)}</b></div></td><td class="num">${m.jornadas}</td><td class="num">${miles(m.gestionados)}</td><td class="num">${pesos(m.pagamos)}</td><td class="num"><b class="${m.neto < 0 ? 'neg' : ''}">${pesos(m.neto)}</b></td><td class="num">${m.rojas || ''}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">Sin datos.</td></tr>'}</tbody></table></div></div>
        <div class="card"><h3>Alertas más frecuentes</h3>${d.alertas.length ? `<ul class="list">${d.alertas.map(a => `<li><span>${esc(ALERTA_TXT[a.codigo] || a.codigo)} <span class="muted small">${esc(a.codigo)}</span></span><b>${a.veces}</b></li>`).join('')}</ul>` : '<p class="muted">Sin alertas en este rango. 🎉</p>'}</div>
      </div>`;
    $('iWeb').onclick = () => openWeb({ tipo: 'liqinforme', from: S.from, to: S.to });
    $('iX').onclick = () => download('/api/admin/liq/export/periodo.xlsx?' + qs({ from: S.from, to: S.to, sede_id: S.sede }));
    main.querySelectorAll('.b2[data-d]').forEach(b => b.onclick = () => goDia(b.dataset.d));
    main.querySelectorAll('tr[data-u]').forEach(tr => tr.onclick = () => { A.go('liq-seguimiento'); setTimeout(() => verMensajero(Number(tr.dataset.u)), 400); });
  }

  // =====================================================================
  // SEGUIMIENTO A MENSAJEROS
  // =====================================================================
  async function seguimiento() {
    const main = A.main();
    main.innerHTML = sedeBar(rangeBar()) + '<div id="sb"><p class="muted">Cargando…</p></div>';
    bindSedeBar(); bindRange(seguimiento);
    const d = await api('GET', '/api/admin/liq/seguimiento?' + qs({ sede_id: S.sede, from: S.from, to: S.to }));
    S.novedades = d.novedades;
    let orden = 'faltan';
    const draw = () => {
      const list = d.mensajeros.slice().sort((a, b) => orden === 'faltan' ? (b.faltan - a.faltan || b.racha_faltas - a.racha_faltas || a.nombre.localeCompare(b.nombre))
        : orden === 'cumpl' ? ((a.cumplimiento ?? 101) - (b.cumplimiento ?? 101)) : orden === 'paq' ? b.gestionados - a.gestionados : orden === 'rojas' ? b.rojas - a.rojas : a.nombre.localeCompare(b.nombre));
      $('sb').innerHTML = `
        <div class="lhead"><div><h2>Seguimiento a mensajeros</h2><div class="muted small">${fF(d.from)} a ${fF(d.to)} · clic en un mensajero para ver su calendario y poner excusas</div></div><span class="grow"></span>
          <label class="f inl"><span>Ordenar por</span><select id="sOrd">${[['faltan', 'Más días sin llenar'], ['cumpl', 'Menor cumplimiento'], ['rojas', 'Más alertas rojas'], ['paq', 'Más paquetes'], ['nombre', 'Nombre']].map(([v, t]) => `<option value="${v}" ${orden === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label></div>
        <div class="card" style="padding:0"><div class="tscroll"><table class="t seg-t"><thead><tr><th>Mensajero</th><th>Cumplimiento</th><th class="num">Sin llenar</th><th class="num">Excusas</th><th class="num">Tarde</th><th class="num">Por liquidador</th><th class="num">🔴</th><th class="num">Empresa debió</th><th class="num">Paquetes</th><th class="num">Le pagamos</th><th class="num">Entregó</th><th>Última</th></tr></thead>
        <tbody>${list.map(m => `<tr class="click ${m.active ? '' : 'off'}" data-u="${m.user_id}">
          <td><div class="who">${avatar(m, 'xs')}<div><b>${esc(m.nombre)}</b>${m.racha_faltas >= 2 ? `<div class="small" style="color:var(--bad)">⚠ ${m.racha_faltas} días seguidos sin llenar</div>` : ''}</div></div></td>
          <td>${m.cumplimiento == null ? '<span class="muted">—</span>' : `<div class="prg ${m.cumplimiento >= 95 ? 'ok' : m.cumplimiento >= 80 ? 'warn' : 'bad'}"><i style="width:${m.cumplimiento}%"></i></div><span class="small">${m.cumplimiento}% · ${m.llenadas}/${m.esperadas}</span>`}</td>
          <td class="num ${m.faltan ? 'neg' : ''}"><b>${m.faltan || ''}</b></td><td class="num">${m.excusas || ''}</td><td class="num">${m.tarde || ''}</td><td class="num">${m.por_admin || ''}</td>
          <td class="num">${m.rojas || ''}</td><td class="num">${m.negativos || ''}</td><td class="num">${miles(m.gestionados)}</td><td class="num">${pesos(m.pagamos)}</td><td class="num"><b>${pesos(m.neto)}</b></td>
          <td class="small">${m.ultima ? fF(m.ultima) : '—'}</td></tr>`).join('') || '<tr><td colspan="12" class="empty">Sin mensajeros.</td></tr>'}</tbody></table></div></div>`;
      $('sOrd').onchange = e => { orden = e.target.value; draw(); };
      $('sb').querySelectorAll('tr[data-u]').forEach(tr => tr.onclick = () => verMensajero(Number(tr.dataset.u)));
    };
    draw();
  }
  const DSTAT = { aprobada: ['Aprobada', 'ok'], revisar: ['Por revisar', 'warn'], devuelta: ['Devuelta', 'warn2'], borrador: ['Sin enviar', 'warn2'], falta: ['Sin llenar', 'bad'], excusa: ['Excusa', 'exc'], nolab: ['No laboró', 'exc'], nolaboral: ['No laboral', 'off'], na: ['—', 'off'], futuro: ['', 'off'] };
  async function verMensajero(uid) {
    const hoy = A.meta().hoy.date, from = S.from || A.addDays(hoy, -29), to = S.to || hoy;
    drawerShell('<p class="muted" style="padding:20px">Cargando…</p>');
    let m;
    try { m = await api('GET', `/api/admin/liq/seguimiento/${uid}?` + qs({ sede_id: S.sede, from, to })); } catch (e) { $('lqDrawer').innerHTML = `<div class="banner b-bad">${esc(e.message)}</div>`; return; }
    S.novedades = m.novedades;
    // Calendario: semanas de lunes a domingo
    const first = m.dias[0].d, off = (new Date(first + 'T12:00:00Z').getUTCDay() + 6) % 7;
    const cells = [...Array(off).fill(null), ...m.dias];
    drawerShell(`
      <div class="dwh">${avatar({ foto_id: m.foto_id, full_name: m.nombre })}<div><h2>${esc(m.nombre)}</h2><div class="muted">${fF(from)} a ${fF(to)}</div></div></div>
      <div class="dwb">
        <div class="kpis k3">
          <div class="kpi ${m.cumplimiento == null ? '' : m.cumplimiento >= 95 ? 'ok' : m.cumplimiento >= 80 ? 'warn' : 'bad'}"><div class="v">${m.cumplimiento == null ? '—' : m.cumplimiento + '%'}</div><div class="l">Cumplimiento</div></div>
          <div class="kpi ${m.faltan ? 'bad' : 'ok'}"><div class="v">${m.faltan}</div><div class="l">Sin llenar</div></div>
          <div class="kpi"><div class="v">${pesos(m.neto)}</div><div class="l">Entregó</div></div>
        </div>
        <div class="lcal"><div class="calh">${['L', 'M', 'M', 'J', 'V', 'S', 'D'].map(x => `<span>${x}</span>`).join('')}</div>
          <div class="calg">${cells.map(x => x ? `<button class="cd st-${DSTAT[x.st][1]}" data-day="${x.d}" title="${fF(x.d)} · ${esc(x.st === 'excusa' ? ((m.novedades[x.tipo] || [''])[0] + (x.nota ? ': ' + x.nota : '')) : DSTAT[x.st][0])}${x.gest != null ? `\n${x.gest} paquetes · entrega ${pesos(x.neto)}` : ''}${x.tarde ? '\nEnviada tarde' : ''}${x.admin ? '\nLlenada por el liquidador' : ''}" ${x.st === 'futuro' ? 'disabled' : ''}>${Number(x.d.slice(8))}${x.tarde ? '<i>⏰</i>' : x.admin ? '<i>✏️</i>' : x.st === 'excusa' ? `<i>${(m.novedades[x.tipo] || ['', ''])[1]}</i>` : ''}</button>` : '<span></span>').join('')}</div>
          <div class="legend small">${[['ok', 'Aprobada'], ['warn', 'Por revisar'], ['warn2', 'Sin enviar'], ['bad', 'Sin llenar'], ['exc', 'Excusa'], ['off', 'No laboral']].map(([c, t]) => `<span><i class="st-${c}"></i>${t}</span>`).join('')}</div></div>
        <p class="small muted">Toca un día <b style="color:var(--bad)">sin llenar</b> para ponerle excusa o llenarlo. Toca un día con liquidación para abrirlo en la hoja.</p>
        <button class="btn sm sec" id="exR">🗒 Poner excusa para varios días</button>
        <table class="t dwt" style="margin-top:10px">
          <tr><td>Esperadas / llenadas</td><td class="num">${m.esperadas} / ${m.llenadas}</td></tr>
          <tr><td>Enviadas a tiempo / tarde</td><td class="num">${m.a_tiempo} / ${m.tarde}</td></tr>
          <tr><td>Llenadas por el liquidador</td><td class="num">${m.por_admin}</td></tr>
          <tr><td>Con excusa</td><td class="num">${m.excusas}</td></tr>
          <tr><td>Con alertas rojas</td><td class="num">${m.rojas}</td></tr>
          <tr><td>Paquetes gestionados</td><td class="num">${miles(m.gestionados)}</td></tr>
          <tr><td>Le pagamos</td><td class="num">${pesos(m.pagamos)}</td></tr>
        </table>
      </div>`);
    const back = () => { verMensajero(uid); if (S.view === 'seguimiento') seguimiento(); };
    $('exR').onclick = () => excusaDialog({ user_id: uid, nombre: m.nombre, fecha: hoy }, back);
    $('lqDrawer').querySelectorAll('[data-day]').forEach(b => b.onclick = async () => {
      const x = m.dias.find(y => y.d === b.dataset.day);
      if (x.st === 'falta' || x.st === 'excusa') {
        const opt = await ask({ tone: 'info', icon: '🗓', title: `${m.nombre} · ${fF(x.d)}`, message: x.st === 'excusa' ? 'Este día tiene excusa. ¿Quieres cambiarla?' : 'No llenó la liquidación este día.', confirmText: x.st === 'excusa' ? 'Cambiar excusa' : 'Poner excusa', cancelText: 'Ir a la hoja de ese día' });
        if (opt) excusaDialog({ user_id: uid, nombre: m.nombre, fecha: x.d, nov: x.st === 'excusa' ? { tipo: x.tipo, nota: x.nota } : null }, back);
        else { closeDrawer(); goDia(x.d); }
      } else { closeDrawer(); goDia(x.d); }
    });
  }

  // =====================================================================
  // CONFIGURACIÓN (por sede: activación y campos; generales: zonas, tarifas, operadores)
  // =====================================================================
  async function config() {
    const main = A.main(), sup = A.meta().usuario.super_admin;
    const c = await loadCfg(true);
    const sd = c.sedes.find(x => x.id === S.sede) || c.sedes[0];
    const cp = sd.campos;
    const TK = Object.keys(c.tarifa_txt);
    const CAMPOS = [['devoluciones', 'Devueltos', 'Paquetes que el mensajero devolvió'], ['dobles', 'Dobles', 'Paquetes repetidos en la planilla (se restan)'], ['dejados', 'Dejados en oficina', 'Paquetes que no salieron (se restan)'],
      ['domicilios', 'Cobrado en domicilios', 'Todo lo cobrado, incluidas las transferencias'], ['cuotas', 'Cuotas moderadoras', 'Dinero de cuotas moderadoras'], ['transferencias', 'Transferencias', 'Pagos por Nequi, Daviplata, Bancolombia…'], ['veredas', 'Entregas en vereda', 'Se pagan aparte']];
    main.innerHTML = sedeBar() + `
      <div class="lhead"><div><h2>Configuración · ${esc(sd.nombre)}</h2><div class="muted small">Quién la llena y qué campos se piden aplica solo a esta sede. Zonas generales, tarifas y operadores son para todas.</div></div></div>
      <div class="grid2">
        <div class="card"><h3>📱 ¿Quién la llena?</h3>
          <label class="sw big"><input type="checkbox" id="cfAct" ${sd.liquidacion_activa ? 'checked' : ''}><i></i><span>${sd.liquidacion_activa ? 'Los mensajeros la llenan desde el celular' : 'Apagada para mensajeros: la llena el liquidador'}</span></label>
          <p class="small muted">Encendida: los ${sd.mensajeros} mensajeros de la sede ven “💰 Liquidación” junto a la inspección. Apagada: no la ven y el liquidador la llena en la hoja.</p>
          <hr><label class="sw"><input type="checkbox" data-cp="zona_mensajero" ${cp.zona_mensajero ? 'checked' : ''}><i></i><span>El mensajero elige su zona</span></label>
          <label class="sw"><input type="checkbox" data-cp="foto_comprobante" ${cp.foto_comprobante ? 'checked' : ''}><i></i><span>Foto del comprobante obligatoria en transferencias</span></label>
          <div class="fgrid" style="margin-top:10px"><label class="f"><span>Hora de corte (después sale “tarde”) · todas las sedes</span><input type="time" id="hc" value="${c.hora_corte}" ${sup ? '' : 'disabled'}></label></div>
        </div>
        <div class="card"><h3>📝 Campos que se llenan en esta sede</h3>
          <div class="f"><span class="lql">Operadores con los que trabaja la sede</span><div class="chips">${c.operadores.filter(o => o.active).map(o => `<label class="exo"><input type="checkbox" data-op="${o.id}" ${!cp.operadores || cp.operadores.includes(o.id) ? 'checked' : ''}><span>${esc(o.nombre)}</span></label>`).join('')}</div></div>
          <div class="f"><span class="lql">Campos (el total de la planilla siempre se pide)</span>
            <div class="cflist">${CAMPOS.map(([k, t, h]) => `<label class="cfi"><input type="checkbox" data-cp="${k}" ${cp[k] ? 'checked' : ''}><span><b>${t}</b><small>${h}</small></span></label>`).join('')}</div></div>
          <div class="actions"><span class="small muted" id="cfMsg" style="flex:1;align-self:center"></span><button class="btn" id="cfSave" disabled>Guardar campos</button></div>
          <p class="small muted">Las liquidaciones abiertas se recalculan; las aprobadas no cambian. Un campo apagado no se pide ni se suma, y desaparece de la hoja y del celular.</p>
        </div>
      </div>
      <div class="card"><div class="bar" style="margin:0 0 6px"><h3 style="margin:0">🗺 Zonas y mínimo de paquetes</h3><span class="grow"></span><input type="search" id="zq" placeholder="Buscar zona…" style="max-width:220px;min-height:38px;padding:6px 10px"><button class="btn sm" id="zNew">+ Nueva zona</button></div>
        <p class="small muted" style="margin-top:0">El mínimo es cuántos paquetes cubre el día; desde el siguiente se paga extra. Si lo cambias, aplica a las liquidaciones abiertas de hoy en adelante.</p>
        <div class="tscroll"><table class="t" id="zt"></table></div></div>
      <div class="grid2">
        <div class="card"><h3>💲 Tarifas vigentes hoy</h3>
          <table class="t">${TK.map(k => `<tr><td>${esc(c.tarifa_txt[k])}</td><td class="num"><b>${pesos(c.tarifas_vigentes[c.tarifa_key[k]])}</b></td></tr>`).join('')}</table>
          ${sup ? `<details style="margin-top:10px"><summary><b>Cambiar una tarifa</b></summary>
            <form id="tf" class="fgrid" style="margin-top:8px"><label class="f"><span>Tarifa</span><select name="codigo">${TK.map(k => `<option value="${k}">${esc(c.tarifa_txt[k])}</option>`).join('')}</select></label>
            <label class="f"><span>Nuevo valor</span><input type="number" name="valor" min="0" step="1" required></label>
            <label class="f"><span>Rige desde</span><input type="date" name="vigente_desde" value="${A.meta().hoy.date}" required></label>
            <div style="align-self:end;margin-bottom:10px"><button class="btn">Guardar tarifa</button></div></form>
            <table class="t small">${c.tarifas.map(t => `<tr><td>${esc(c.tarifa_txt[t.codigo])}</td><td class="num">${pesos(t.valor)}</td><td>desde ${fF(t.vigente_desde)}</td><td class="muted">${esc(t.autor || '')}</td></tr>`).join('')}</table></details>` : '<p class="small muted">Solo el administrador general cambia tarifas.</p>'}
        </div>
        <div class="card"><h3>🏭 Operadores</h3>
          <table class="t"><thead><tr><th>Nombre</th><th>Cobra</th><th>Desglose</th><th>Veredas</th>${sup ? '<th></th>' : ''}</tr></thead><tbody>
          ${c.operadores.map(o => `<tr class="${o.active ? '' : 'off'}"><td><b>${esc(o.nombre)}</b> <code class="small">${esc(o.codigo)}</code>${o.active ? '' : ' <span class="muted small">inactivo</span>'}</td><td>${o.maneja_recaudo ? '✔' : '—'}</td><td>${o.maneja_desglose ? '✔' : '—'}</td><td>${o.maneja_veredas ? '✔' : '—'}</td>${sup ? `<td><button class="btn sm sec" data-opx="${o.id}">✏️</button></td>` : ''}</tr>`).join('')}
          </tbody></table>${sup ? '<div class="actions"><button class="btn sm sec" id="opNew">+ Nuevo operador</button></div>' : ''}</div>
      </div>`;
    bindSedeBar();
    $('cfAct').onchange = async e => {
      const on = e.target.checked;
      const ok = await ask(on ? { tone: 'info', icon: '📱', title: `¿Encender para los mensajeros de ${sd.nombre}?`, message: `Los ${sd.mensajeros} mensajeros verán “💰 Liquidación” en su celular y podrán llenarla y enviarla.`, confirmText: 'Encender' }
        : { tone: 'warn', title: `¿Apagar para los mensajeros de ${sd.nombre}?`, message: 'Dejan de verla. Lo que ya llenaron se conserva y la puedes seguir llenando tú.', confirmText: 'Apagar' });
      if (!ok) { e.target.checked = !on; return; }
      try { await api('PUT', '/api/admin/liq/sedes/' + sd.id, { activa: on }); toast(on ? 'Encendida para mensajeros' : 'Apagada para mensajeros'); config(); } catch (er) { toast(er.message); e.target.checked = !on; }
    };
    const dirty = () => { $('cfSave').disabled = false; $('cfMsg').textContent = 'Cambios sin guardar'; };
    main.querySelectorAll('[data-cp], [data-op]').forEach(x => x.onchange = dirty);
    $('cfSave').onclick = async () => {
      const body = {};
      main.querySelectorAll('[data-cp]').forEach(x => { body[x.dataset.cp] = x.checked; });
      body.operadores = [...main.querySelectorAll('[data-op]')].filter(x => x.checked).map(x => Number(x.dataset.op));
      try { const r = await api('PUT', `/api/admin/liq/sedes/${sd.id}/campos`, body); toast(`Campos guardados${r.recalculadas ? ` · ${r.recalculadas} liquidaciones recalculadas` : ''}`, 3500); config(); } catch (er) { toast(er.message); }
    };
    if (sup) $('hc').onchange = async e => { try { await api('PUT', '/api/admin/liq/hora-corte', { hora_corte: e.target.value }); toast('Hora de corte guardada'); } catch (er) { toast(er.message); } };
    if ($('tf')) $('tf').onsubmit = async e => {
      e.preventDefault(); const x = A.formData(e.target);
      if (!(await ask({ tone: 'warn', title: 'Cambiar tarifa', message: `${c.tarifa_txt[x.codigo]}: ${pesos(Number(x.valor))} desde el ${fF(x.vigente_desde)}.`, confirmText: 'Guardar' }))) return;
      try { const r = await api('POST', '/api/admin/liq/tarifas', { ...x, valor: Number(x.valor) }); toast(`Tarifa guardada${r.recalculadas ? ` · ${r.recalculadas} recalculadas` : ''}`, 4000); config(); } catch (er) { toast(er.message); }
    };
    const drawZ = (q = '') => {
      const list = c.zonas.filter(z => (!z.sede_id || z.sede_id === sd.id) && (!q || z.nombre.toLowerCase().includes(q.toLowerCase())));
      $('zt').innerHTML = `<thead><tr><th>Zona</th><th>Alcance</th><th class="num">Mínimo</th><th>Estado</th><th></th></tr></thead><tbody>${list.map(z => `<tr class="${z.active ? '' : 'off'}"><td><b>${esc(z.nombre)}</b></td><td class="small muted">${z.sede_id ? 'Solo esta sede' : 'Todas las sedes'}</td><td class="num"><b>${z.paqueteo_minimo}</b></td><td>${z.active ? 'Activa' : 'Inactiva'}</td><td><button class="btn sm sec" data-z="${z.id}">✏️</button></td></tr>`).join('')}</tbody>`;
      $('zt').querySelectorAll('[data-z]').forEach(bt => bt.onclick = () => editZona(c.zonas.find(z => String(z.id) === bt.dataset.z), sd));
    };
    drawZ(); $('zq').oninput = e => drawZ(e.target.value);
    $('zNew').onclick = () => editZona(null, sd);
    main.querySelectorAll('[data-opx]').forEach(bt => bt.onclick = () => editOp(c.operadores.find(o => String(o.id) === bt.dataset.opx)));
    if ($('opNew')) $('opNew').onclick = () => editOp(null);
  }
  function editZona(z, sd) {
    const isNew = !z, sup = A.meta().usuario.super_admin;
    if (!isNew && !z.sede_id && !sup) return toast('Esta zona es de todas las sedes: solo el administrador general la cambia.', 4000);
    const b = modal(`<h2>${isNew ? 'Nueva zona' : 'Editar zona'}</h2><form id="zf"><div class="fgrid">
      <label class="f"><span>Nombre</span><input type="text" name="nombre" required maxlength="80" value="${esc(z ? z.nombre : '')}" style="text-transform:uppercase"></label>
      <label class="f"><span>Mínimo de paquetes del día</span><input type="number" name="paqueteo_minimo" required min="0" max="500" value="${z ? z.paqueteo_minimo : 45}"></label>
      ${isNew ? `<label class="f"><span>Alcance</span><select name="sede_id"><option value="${sd.id}">Solo ${esc(sd.nombre)}</option>${sup ? '<option value="">Todas las sedes</option>' : ''}</select></label>` : ''}
      </div>${isNew ? '' : `<label style="display:flex;gap:8px;align-items:center;margin:6px 0"><input type="checkbox" name="active" ${z.active ? 'checked' : ''}> Activa</label>`}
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
      ${ck('maneja_recaudo', 'Se cobra dinero (domicilios, cuotas, transferencias)')}${ck('maneja_desglose', 'Lleva devueltos, dobles y dejados en oficina')}${ck('maneja_veredas', 'Tiene entregas en vereda')}${isNew ? '' : ck('active', 'Activo')}
      <div class="actions"><button type="button" class="btn sec" id="oc">Cancelar</button><button class="btn">Guardar</button></div></form>`);
    b.querySelector('#oc').onclick = closeModal;
    b.querySelector('#of').onsubmit = async e => {
      e.preventDefault(); const f = e.target;
      const body = { codigo: f.codigo.value, nombre: f.nombre.value, orden: Number(f.orden.value) || 0, maneja_recaudo: f.maneja_recaudo.checked, maneja_desglose: f.maneja_desglose.checked, maneja_veredas: f.maneja_veredas.checked, active: isNew ? true : f.active.checked };
      try { await api(isNew ? 'POST' : 'PUT', '/api/admin/liq/operadores' + (isNew ? '' : '/' + o.id), body); closeModal(); toast('Operador guardado'); config(); } catch (er) { toast(er.message); }
    };
  }

  // Cerrar menús al hacer clic fuera; avisar si se sale con cambios sin guardar
  document.addEventListener('click', e => { if (!e.target.closest('.menu-wrap')) document.querySelectorAll('.menu').forEach(m => m.classList.add('hidden')); });
  window.addEventListener('beforeunload', e => { if (G.pend.size) { e.preventDefault(); e.returnValue = ''; } });
  window.LIQ_ADMIN = { render };
})();
