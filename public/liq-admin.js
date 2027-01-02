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
  const I = (n, cls) => (window.RP_ICONS ? window.RP_ICONS.svg(n, cls) : '');
  const SEM = { ROJA: ['circle-alert', 'Alertas rojas', 'p-bad'], AMARILLA: ['triangle-alert', 'Revisar', 'p-warn'], LIMPIA: ['circle-check', 'Sin alertas', 'p-ok'] };
  const SEM_CLS = { ROJA: 'sem-roja', AMARILLA: 'sem-amarilla', LIMPIA: 'sem-limpia' };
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
      ? `<label class="lsede"><select id="lSede" aria-label="Sede">${list.map(x => `<option value="${x.id}" ${x.id === S.sede ? 'selected' : ''}>${esc(x.nombre)}</option>`).join('')}</select></label>`
      : `<div class="lsede"><b>${esc((list[0] || {}).nombre || '')}</b></div>`;
    const est = cur ? (cur.liquidacion_activa
      ? '<span class="lstat on" title="Los mensajeros de esta sede la llenan desde el celular">Mensajeros la llenan</span>'
      : '<span class="lstat" title="Los mensajeros no la ven. La llena el liquidador.">La llena el liquidador</span>') : '';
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
  const ajusteExtras = f => (H && H.extras ? H.extras : []).reduce((a, x) => a + (x.tipo === 'dinero' && x.efecto !== 'informativo' && f.extras && f.extras[x.id] ? (x.efecto === 'suma_pago' ? 1 : -1) * (parseInt(f.extras[x.id], 10) || 0) : 0), 0);
  function calcular(f, ops, tarifas) {
    let gest = 0, rec = 0, ver = 0;
    for (const o of ops) {
      const c = f.celdas[o.id] || {}, k = (f.campos_op || (H && H.campos_sede_op) || {})[o.id] || o.campos;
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
    const pagos = pag * (tarifa || 0) + ver * (tarifas.vereda || 0) + (f.otros_pagos || 0) + ajusteExtras(f);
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
    for (const x of H.extras || []) {
      cols.push({ k: 'x' + x.id, extra: x, g: 'Otros datos', gid: 'x', label: x.nombre, w: x.tipo === 'texto' ? 150 : x.tipo === 'dinero' ? 104 : 84,
        type: x.tipo === 'texto' ? 'text' : x.tipo === 'sino' ? 'sino' : x.tipo === 'dinero' ? 'money' : 'num',
        help: [x.ayuda, x.efecto === 'suma_pago' ? 'Se suma a lo que le pagamos' : x.efecto === 'resta_pago' ? 'Se resta de lo que le pagamos' : '', x.obligatorio ? 'Obligatorio' : '', x.zonas ? 'Solo en algunas zonas' : ''].filter(Boolean).join(', ') });
    }
    cols.push(
      { k: 'gest', g: 'Resultado', gid: 'r', label: 'Gestion.', w: 74, type: 'calc', help: 'Planilla − dobles − dejados en oficina' },
      { k: 'extras', g: 'Resultado', gid: 'r', label: 'Extras', w: 62, type: 'calc', help: 'Paquetes por encima del mínimo' },
      { k: 'pagamos', g: 'Resultado', gid: 'r', label: 'Le pagamos', w: 104, type: 'calcm', help: 'Extras × tarifa + veredas + otros pagos' },
      { k: 'otros_pagos', g: 'Resultado', gid: 'r', label: 'Otros pagos', w: 98, type: 'money', asg: true, help: 'Bonos o auxilios (pide motivo)' },
      { k: 'recaudo', g: 'Resultado', gid: 'r', label: 'Efectivo', w: 106, type: 'calcm', help: 'Lo cobrado menos las transferencias' },
      { k: 'neto', g: 'Resultado', gid: 'r', label: 'Entrega', w: 136, type: 'calcm', help: 'Efectivo − lo que le pagamos = lo que entrega' },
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
        f: { id: null, estado: null, esquema: 'RUTA_ESTANDAR', zona_id: null, minimo: 0, otros_pagos: 0, celdas, extras: {}, campos_op: H.campos_sede_op, alertas: [], bloqueantes: [], editadas: [], llenado: {} } });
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
    try { const ir = sessionStorage.getItem('liq_ir'); if (ir) { S.fecha = ir; sessionStorage.removeItem('liq_ir'); } } catch (e) { }
    S.fecha = S.fecha || hoy;
    main.innerHTML = sedeBar() + '<p class="muted">Cargando la hoja…</p>';
    bindSedeBar();
    H = await api('GET', '/api/admin/liq/hoja?' + qs({ sede_id: S.sede, fecha: S.fecha }));
    S.novedades = H.novedades;
    G.cols = buildCols(); G.rows = buildRows(); G.undo = [];
    const r = H.resumen;
    const diaTxt = !H.laborable ? `<span class="pill p-na">${H.festivo ? esc(H.festivo) : 'No laboral'}</span>` : '';
    main.innerHTML = sedeBar(`
        <div class="daynav"><button class="btn sm sec" id="dPrev" title="Día anterior" aria-label="Día anterior">${I('chevron-left')}</button>
          <input type="date" id="dF" value="${S.fecha}" max="${hoy}" aria-label="Día">
          <button class="btn sm sec" id="dNext" title="Día siguiente" aria-label="Día siguiente" ${S.fecha >= hoy ? 'disabled' : ''}>${I('chevron-right')}</button>
          ${S.fecha !== hoy ? '<button class="btn sm sec" id="dHoy">Hoy</button>' : ''}</div>`) + `
      <div class="lhead"><div><h2>${esc(diaSemana(S.fecha).replace(/^./, c => c.toUpperCase()))} ${fF(S.fecha)} ${diaTxt}</h2>
        <div class="muted small">${r.mensajeros} mensajeros, hora de corte ${h12(H.hora_corte)}</div></div>
        <span class="grow"></span>
        <div class="menu-wrap"><button class="btn sm sec" id="xMenu" aria-haspopup="true">Exportar</button>
          <div class="menu hidden" id="xMenuL"><button data-x="web">Ver como página web / PDF</button><button data-x="xlsx">Descargar Excel</button></div></div>
        ${r.aprobables ? `<button class="btn sm" id="lote">Aprobar ${r.aprobables} sin alertas</button>` : ''}
      </div>
      <div class="lkpis">
        ${kpi(r.faltan, 'Sin llenar', r.faltan ? 'bad' : 'ok', 'faltan')}
        ${kpi(r.sin_enviar + r.devueltas, 'Sin enviar' + (r.devueltas ? `, ${r.devueltas} devueltas` : ''), r.sin_enviar + r.devueltas ? 'warn' : '', 'faltan')}
        ${kpi(r.por_revisar, `Por revisar${r.rojas ? ` (${r.rojas} con alerta roja)` : ''}`, r.por_revisar ? 'warn' : '', 'revisar')}
        ${kpi(r.aprobadas, 'Aprobadas', 'ok', 'aprobadas')}
        ${kpi(r.excusas, 'Con excusa', '', 'excusas')}
        ${kpi(miles(r.gestionados), 'Paquetes')}
        ${kpi(pesos(r.pagamos), 'Le pagamos')}
        ${kpi(pesos(r.neto), 'Efectivo a recibir', 'big')}
      </div>
      <div class="ltools">
        <input type="search" id="lq" placeholder="Buscar mensajero…" value="${esc(S.q)}">
        <div class="seg2" id="lf">${[['todos', 'Todos'], ['faltan', 'Pendientes'], ['revisar', 'Por revisar'], ['alertas', 'Con alertas'], ['aprobadas', 'Aprobadas'], ['excusas', 'Excusas'], ['anuladas', 'Anuladas']]
          .map(([k, t]) => `<button class="${S.filtro === k ? 'on' : ''}" data-f="${k}">${t}</button>`).join('')}</div>
        <span class="grow"></span>
        <span class="savest ok" id="saveSt" aria-live="polite">Todo guardado</span>
        <button class="btn sm sec" id="undoB" title="Deshacer (Ctrl+Z)" disabled>Deshacer</button>
        <button class="btn sm sec" id="kbB" title="Atajos de teclado" aria-label="Atajos de teclado">${I('keyboard')}</button>
      </div>
      <div class="kbhelp hidden" id="kbh">
        <span><kbd>Flechas</kbd> moverse</span><span><kbd>Enter</kbd>/<kbd>F2</kbd> editar</span><span>Escribe un número para reemplazar</span>
        <span><kbd>Tab</kbd> siguiente</span><span><kbd>Supr</kbd> borrar a 0</span><span><kbd>Shift</kbd>+flechas o arrastrar: seleccionar</span>
        <span><kbd>Ctrl</kbd>+<kbd>C</kbd>/<kbd>V</kbd> copiar y pegar (también desde Excel)</span><span><kbd>Ctrl</kbd>+<kbd>Z</kbd> deshacer</span>
        <span><kbd>Espacio</kbd> en el nombre abre el detalle</span>
      </div>
      <div class="sheet" id="sheet" tabindex="0" role="grid" aria-label="Hoja de liquidación"></div>
      <div class="legend small"><span><i class="lg-ed"></i> Cambiado por el liquidador después de que el mensajero lo llenó</span><span><i class="lg-ro"></i> Calculado</span><span>${I('lock', 'ic-sm')} Aprobada (reábrela para corregir)</span></div>`;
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
    if (col.extra) { const v = (f.extras || {})[col.extra.id]; return col.type === 'num' || col.type === 'money' ? (parseInt(v, 10) || 0) : v == null ? '' : v; }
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
    if (!['num', 'money', 'select', 'text', 'sino'].includes(col.type)) return col.type === 'link' ? 'link' : 'calc';
    if (col.op && !((row.f.campos_op || H.campos_sede_op || {})[col.op] || {})[col.k]) return 'na';
    if (col.extra && col.extra.zonas && !col.extra.zonas.includes(row.f.zona_id)) return 'na';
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
      const borrador = f.estado === 'EN_DILIGENCIAMIENTO';
      inner = row.novedad ? `<span class="sem-neutral" title="Con excusa">${I('circle')}</span>` : row.empty ? `<span class="sem-neutral" title="Sin llenar">${I('circle')}</span>` : f.estado === 'APROBADA' ? `<span class="sem-neutral" title="Aprobada">${I('lock')}</span>` : f.estado === 'ANULADA' ? `<span class="sem-neutral" title="Anulada">${I('x')}</span>`
        : borrador ? (f.bloqueantes.length ? '<span class="dotp" title="Falta completar">!</span>' : `<span class="sem-neutral" title="Sin enviar">${I('pencil')}</span>`) : (f.semaforo && SEM[f.semaforo] ? `<span class="${SEM_CLS[f.semaforo]}">${I(SEM[f.semaforo][0])}</span>` : '');
      title = row.novedad ? 'Con excusa' : row.empty ? 'Sin llenar' : f.estado === 'APROBADA' ? 'Aprobada'
        : borrador ? (f.bloqueantes.length ? 'Falta: ' + f.bloqueantes.map(x => x.mensaje).join(' ') : 'Sin enviar') : (SEM[f.semaforo] || ['', ''])[1];
    } else if (col.type === 'person') {
      const nv = row.novedad && H.novedades[row.novedad.tipo];
      const sub = nv ? `<span class="exc">${esc(nv[0])}</span>`
        : row.empty ? '<span class="sub bad">Sin llenar</span>'
        : f.alertas.length && ABIERTA(f.estado) ? `<span class="sub warn">${esc(f.alertas.map(a => ALERTA_TXT[a.codigo] || a.codigo).slice(0, 2).join(', '))}</span>`
        : ABIERTA(f.estado) && llevaZona(f) && !f.zona_id ? '<span class="sub warn">Falta la zona</span>'
        : f.zona ? `<span class="sub">${esc(f.zona)}</span>` : '';
      inner = `<div class="pcell">${avatar({ foto_id: row.foto_id, full_name: row.nombre }, 'xs')}<div class="pn"><div class="pnl"><button class="lnk" data-open="${ri}" tabindex="-1" title="${esc(row.nombre)}">${esc(row.nombre)}</button>${f.linea > 1 ? `<span class="ln" title="Línea ${f.linea} del día">L${f.linea}</span>` : ''}</div>${sub}</div></div>`;
    } else if (col.type === 'select') {
      const v = cellVal(row, col);
      if (col.k === 'esquema') inner = esc((H.esquemas.find(e => e.valor === v) || {}).corto || '');
      else if (!llevaZona(f)) inner = '<span class="na">—</span>';
      else { const z = H.zonas.find(x => x.id === v); inner = z ? esc(z.nombre) : f.zona ? esc(f.zona) : '<span class="ph">Elegir…</span>'; }
      if (!blk) inner += '<i class="caret">' + I('chevron-down', 'ic-sm') + '</i>';
    } else if (blk === 'na') {
      inner = '<span class="na" title="No aplica en esta zona">—</span>';
    } else if (col.type === 'text') {
      inner = esc(cellVal(row, col));
      const pk = G.pend.get(row.key); if (pk && pk.cells.has('x:' + col.extra.id)) cls += pk.err ? ' err' : ' saving';
      if (col.extra.obligatorio && !cellVal(row, col) && ABIERTA(f.estado)) cls += ' req';
    } else if (col.type === 'sino') {
      const v = cellVal(row, col); inner = v === 'SI' ? '<span class="yes">Sí</span>' : v === 'NO' ? '<span class="no">No</span>' : '<span class="z">—</span>';
      if (!blk) inner += '<i class="caret">' + I('chevron-down', 'ic-sm') + '</i>';
      const pk = G.pend.get(row.key); if (pk && pk.cells.has('x:' + col.extra.id)) cls += pk.err ? ' err' : ' saving';
      if (col.extra.obligatorio && !v && ABIERTA(f.estado)) cls += ' req';
    } else if (col.type === 'num' || col.type === 'money') {
      const v = cellVal(row, col);
      if (col.k === 'minimo' && !llevaZona(f)) inner = '<span class="na">—</span>';
      else inner = v ? (col.type === 'money' ? miles(v) : v) : '<span class="z">0</span>';
      if (col.k === 'minimo' && f.minimo_motivo) { cls += ' note'; title = 'Mínimo especial: ' + f.minimo_motivo; }
      if (col.k === 'otros_pagos' && f.otros_motivo) { cls += ' note'; title = f.otros_motivo; }
      const ed = col.op && (f.editadas || []).find(x => x.op === col.op && x.campo === col.k);
      if (ed) { cls += ' edited'; title = `El mensajero puso ${col.type === 'money' ? pesos(Number(ed.antes)) : ed.antes}. El liquidador lo cambió a las ${hora(ed.at)}.`; }
      const pk = G.pend.get(row.key);
      if (pk && pk.cells.has(col.extra ? 'x:' + col.extra.id : col.op + ':' + col.k)) cls += pk.err ? ' err' : ' saving';
      if (col.extra && col.extra.obligatorio && (f.extras || {})[col.extra.id] == null && ABIERTA(f.estado)) cls += ' req';
    } else if (col.type === 'link') {
      const c = f.celdas[col.op] || {};
      if (col.k === 'transferencias') {
        inner = c.ntrans ? `${miles(c.transferencias)} <span class="cnt">${c.ntrans}</span>${c.trech ? '<span class="cnt bad" title="Rechazada">' + I('x', 'ic-sm') + '</span>' : c.tpend ? '<span class="cnt pend" title="Sin verificar">?</span>' : ''}` : '<span class="z">—</span>';
      } else inner = c.veredas ? c.veredas : '<span class="z">—</span>';
      title = col.help;
    } else if (col.type === 'calc' || col.type === 'calcm') {
      const v = cellVal(row, col);
      if (row.empty || f.estado === 'ANULADA') inner = '';
      else inner = col.type === 'calcm' ? (col.k === 'neto' ? `<b class="${v < 0 ? 'neg' : ''}">${pesos(v)}</b>${v < 0 ? ' <small class="negtxt">le debe</small>' : ''}` : pesos(v)) : (v || '<span class="z">0</span>');
      if (col.k === 'gest' && !row.empty && ['RUTA_ESTANDAR', 'PRIORITARIO'].includes(f.esquema) && v && v < f.minimo) { cls += ' under'; title = `No llegó al mínimo (${f.minimo})`; }
      if (col.k === 'neto' && v < 0 && !row.empty) title = 'La empresa le debe al mensajero';
    } else if (col.type === 'status') {
      inner = row.novedad ? '<span class="pill p-na">Excusa</span>' : row.empty ? '<span class="pill p-bad">Sin llenar</span>' : estadoPill(f.estado);
    } else if (col.type === 'info') {
      const l = f.llenado || {};
      if (row.novedad) inner = `<span class="muted">${esc(row.novedad.nota || '')}</span>`;
      else if (row.empty) inner = '';
      else if (f.enviada_at) inner = `${hora(f.enviada_at)}${f.a_tiempo === false ? ' <span class="late">tarde</span>' : ''}${l.admin_hasta ? ' ' + I('pencil', 'ic-sm') : ''}`;
      else if (l.mensajero_desde) inner = `llenando desde ${hora(l.mensajero_desde)}`;
      else if (f.creada_por) inner = `${esc(f.creada_por.split(' ')[0])}${l.admin_hasta ? ' ' + hora(l.admin_hasta) : ''}`;
      title = [f.creada_at && `Creada ${fechaHora(f.creada_at)}${f.creada_por ? ' por ' + f.creada_por : ''}`, l.mensajero_desde && `El mensajero llenó de ${hora(l.mensajero_desde)} a ${hora(l.mensajero_hasta)}`,
        f.enviada_at && `Enviada ${fechaHora(f.enviada_at)}`, l.admin_hasta && `Último cambio del liquidador ${fechaHora(l.admin_hasta)}`, f.aprobada_por && `Aprobó ${f.aprobada_por} ${fechaHora(f.aprobada_at)}`].filter(Boolean).join('\n');
    }
    if (blk && blk !== 'calc' && blk !== 'link') cls += blk === 'na' ? ' nap' : ' ro';
    if (!blk) cls += ' ed';
    if (col.gs) cls += ' gs';
    if (col.k === 'neto') cls += ' key';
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
      if (c.extra) v = c.type === 'num' || c.type === 'money' ? vivas.reduce((a, r) => a + cellVal(r, c), 0) : null;
      else if (c.op) v = vivas.reduce((a, r) => a + ((r.f.celdas[c.op] || {})[c.k] || 0), 0);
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
    G.cols.forEach((c, i) => { c.gs = i > 0 && c.gid !== G.cols[i - 1].gid; });
    sh.innerHTML = `<table class="grid" style="width:${G.cols.reduce((a, c) => a + c.w, 0)}px"><colgroup>${G.cols.map(c => `<col style="width:${c.w}px">`).join('')}</colgroup>
      <thead><tr class="gh">${groups.map(g => `<th colspan="${g.n}" class="${g.fz ? 'fz' : ''} gs g-${(g.gid || 'x')[0]}"${g.fz ? ` style="left:${g.left}px"` : ''}>${esc(g.g)}</th>`).join('')}</tr>
      <tr class="ch">${G.cols.map(c => `<th class="${c.fz ? 'fz' : ''} t-${c.type}${c.gs ? ' gs' : ''}${c.k === 'neto' ? ' key' : ''}"${c.fz ? ` style="left:${c.left}px"` : ''}${c.help ? ` title="${esc(c.help)}"` : ''}>${esc(c.label)}${c.type === 'money' || c.type === 'calcm' ? ' <small>$</small>' : ''}</th>`).join('')}</tr></thead>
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
      sh.querySelectorAll('thead tr.ch th.hl').forEach(x => x.classList.remove('hl'));
      const hc = sh.querySelectorAll('thead tr.ch th')[G.act.c]; if (hc) hc.classList.add('hl');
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
    if (b === 'na') return toast(col.extra ? 'Este campo no aplica en la zona de este mensajero' : 'Este campo no se pide en la zona de este mensajero', 2400);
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
    if (col.type === 'sino') {
      const cur = cellVal(row, col);
      cell.innerHTML = `<select class="cin"><option value="">—</option><option value="SI" ${cur === 'SI' ? 'selected' : ''}>Sí</option><option value="NO" ${cur === 'NO' ? 'selected' : ''}>No</option></select>`;
      const s2 = cell.firstChild; G.editing = { row, col, input: s2 };
      s2.focus();
      s2.onchange = () => { const v = s2.value; endEdit(); setExtra(row, col, v); $('sheet').focus(); };
      s2.onblur = () => { if (G.editing && G.editing.input === s2) { endEdit(); redrawRow(row); } };
      s2.onkeydown = e => { if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); endEdit(); redrawRow(row); $('sheet').focus(); if (e.key === 'Tab') move(0, e.shiftKey ? -1 : 1); } e.stopPropagation(); };
      return;
    }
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
    cell.innerHTML = col.type === 'text' ? `<input class="cin txt" autocomplete="off" maxlength="200" value="${esc(initial != null ? initial : cur)}">`
      : `<input class="cin" inputmode="numeric" autocomplete="off" value="${initial != null ? esc(initial) : cur ? (col.type === 'money' ? miles(cur) : cur) : ''}">`;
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
    if (e.col.type === 'text') {
      const v = e.input.value.trim();
      if (v !== cellVal(e.row, e.col)) setExtra(e.row, e.col, v); else redrawRow(e.row);
      if (!fromBlur) $('sheet').focus();
      return true;
    }
    const v = parseNum(e.input.value);
    if (isNaN(v) || v < 0) { toast('Escribe un número entero, sin decimales ni negativos', 2600); redrawRow(e.row); if (!fromBlur) $('sheet').focus(); return false; }
    if (v !== cellVal(e.row, e.col)) {
      if (e.col.asg) { redrawRow(e.row); setAsignacion(e.row, e.col, v); }
      else if (e.col.extra) setExtra(e.row, e.col, String(v));
      else setVals([{ row: e.row, col: e.col, v }]);
    } else redrawRow(e.row);
    if (!fromBlur) $('sheet').focus();
    return true;
  }
  /** Cambia celdas de planilla/dinero: se ve al instante, se guarda en segundo plano y queda para deshacer. */
  function setVals(changes, { noUndo } = {}) {
    const ok = changes.filter(x => (x.col.op || x.col.extra) && ['num', 'money', 'text'].includes(x.col.type) && !bloqueo(x.row, x.col));
    const batch = [];
    for (const { row, col, v } of ok) {
      if (col.extra) {
        const before = (row.f.extras || {})[col.extra.id] ?? '', after = col.type === 'text' ? String(v) : String(Math.max(0, Math.round(v)));
        if (String(before) === after) continue;
        batch.push({ key: row.key, x: col.extra.id, before, after });
        (row.f.extras || (row.f.extras = {}))[col.extra.id] = after === '' ? null : after;
        queueExtra(row, col.extra.id, after);
        continue;
      }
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
    const ch = b.map(x => { const row = G.rows.find(r => r.key === x.key); const col = x.x ? G.cols.find(c => c.extra && c.extra.id === x.x) : G.cols.find(c => c.op === x.op && c.k === x.k); return row && col ? { row, col, v: x.x && col.type !== 'text' && col.type !== 'sino' ? (parseInt(x.before, 10) || 0) : x.before } : null; }).filter(Boolean);
    const sino = ch.filter(x => x.col.type === 'sino');
    sino.forEach(x => { (x.row.f.extras || (x.row.f.extras = {}))[x.col.extra.id] = x.v === '' ? null : x.v; queueExtra(x.row, x.col.extra.id, x.v); redrawRow(x.row); });
    setVals(ch.filter(x => x.col.type !== 'sino'), { noUndo: true });
    toast(b.length > 1 ? `${b.length} cambios deshechos` : 'Cambio deshecho', 1400);
  }
  function saveState() {
    const el = $('saveSt'); if (!el) return;
    const ps = [...G.pend.values()], err = ps.some(p => p.err);
    el.className = 'savest ' + (err ? 'err' : ps.length ? 'busy' : 'ok');
    el.textContent = err ? 'Sin guardar (reintentando)' : ps.length ? 'Guardando…' : 'Todo guardado';
  }
  function pendOf(row) {
    let p = G.pend.get(row.key);
    if (!p) G.pend.set(row.key, p = { row, cells: new Set(), lineas: {}, extras: {}, timer: null, err: false });
    return p;
  }
  function queueExtra(row, id, v) {
    const p = pendOf(row);
    p.cells.add('x:' + id); p.extras[id] = v;
    clearTimeout(p.timer); p.timer = setTimeout(() => flushRow(row.key), 600);
    saveState();
  }
  /** Campos propios de sí/no o texto: mismo autoguardado y se pueden deshacer. */
  function setExtra(row, col, v) {
    if (bloqueo(row, col)) return explicar(row, col);
    const before = (row.f.extras || {})[col.extra.id] ?? '';
    if (String(before) === String(v)) return redrawRow(row);
    G.undo.push([{ key: row.key, x: col.extra.id, before, after: v }]); if ($('undoB')) $('undoB').disabled = false;
    (row.f.extras || (row.f.extras = {}))[col.extra.id] = v === '' ? null : v;
    queueExtra(row, col.extra.id, v);
    redrawRow(row);
  }
  function queueSave(row, op, k, v) {
    const p = pendOf(row);
    p.cells.add(op + ':' + k);
    (p.lineas[op] || (p.lineas[op] = { operador_id: op }))[k] = v;
    clearTimeout(p.timer); p.timer = setTimeout(() => flushRow(row.key), 600);
    saveState();
  }
  async function flushRow(key) {
    const p = G.pend.get(key); if (!p || p.busy) return;
    p.busy = true; p.err = false;
    const lineas = Object.values(p.lineas), extras = p.extras, sent = new Set(p.cells);
    p.lineas = {}; p.extras = {}; p.cells = new Set();
    try {
      let created = false;
      if (!p.row.f.id) {
        const x = await api('POST', '/api/admin/liq/crear', { user_id: p.row.user_id, fecha: S.fecha });
        p.row.f.id = x.id; created = true;
      }
      const r = await api('PUT', `/api/admin/liq/${p.row.f.id}/lineas`, { lineas, extras });
      Object.assign(p.row.f, { resultado: r.resultado, semaforo: r.semaforo, alertas: r.alertas || [], bloqueantes: r.bloqueantes || [], estado: r.estado });
      p.busy = false;
      if (!p.cells.size) G.pend.delete(key); else flushRow(key);
      saveState();
      if (created) { await refresh(); toast('Liquidación creada', 1600); } else redrawRow(p.row);
    } catch (e) {
      p.busy = false; p.err = true;
      for (const l of lineas) { const cur = p.lineas[l.operador_id] || (p.lineas[l.operador_id] = { operador_id: l.operador_id }); for (const k of Object.keys(l)) if (cur[k] === undefined) cur[k] = l[k]; }
      for (const k of Object.keys(extras)) if (p.extras[k] === undefined) p.extras[k] = extras[k];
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
      if (v === 'NO_LABORO' && !(await ask({ tone: 'info', title: `¿${row.nombre} no laboró?`, message: 'Si no tiene datos queda aprobada en $0. Para incapacidades, permisos o vacaciones es mejor “Poner excusa” en el detalle.', confirmText: 'Sí, no laboró' }))) return redrawRow(row);
    }
    if (col.k === 'zona_id') { body.esquema = f.esquema; body.zona_id = v; }
    if (col.k === 'minimo') {
      const z = H.zonas.find(x => x.id === f.zona_id);
      if (!f.zona_id) { toast('Primero elige la zona', 2200); return redrawRow(row); }
      if (z && v !== z.paqueteo_minimo) {
        const m = await ask({ tone: 'info', title: `Mínimo especial: ${v} paquetes`, message: `El mínimo de ${z.nombre} es ${z.paqueteo_minimo}. ¿Por qué cambia este día?`, input: { label: 'Motivo', placeholder: 'Ej: medio día por cita médica', value: f.minimo_motivo || '' }, validate: x => x ? '' : 'Escribe el motivo', confirmText: 'Guardar' });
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
      if (col.type === 'text' && k.length === 1 && !bloqueo(row, col)) { e.preventDefault(); return startEdit(k); }
      if (/^[0-9]$/.test(k)) { e.preventDefault(); if (col.type === 'select' || col.type === 'sino') return startEdit(); return bloqueo(row, col) ? explicar(row, col) : startEdit(k); }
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
        if (!(col.op || col.extra) || !['num', 'money', 'text'].includes(col.type) || bloqueo(row, col)) { skipped++; continue; }
        if (col.type === 'text') { changes.push({ row, col, v: raw.trim() }); continue; }
        const v = parseNum(raw); if (isNaN(v) || v < 0) { bad++; continue; }
        changes.push({ row, col, v });
      }
      const n = setVals(changes);
      toast(`${n} celda${n === 1 ? '' : 's'} pegada${n === 1 ? '' : 's'}${skipped ? `, ${skipped} no editables` : ''}${bad ? `, ${bad} no eran números` : ''}`, 2600);
    });
  }
  function limpiar() {
    const g = range(), ch = [];
    for (let r = g.r1; r <= g.r2; r++) for (let c = g.c1; c <= g.c2; c++) { const row = G.vis[r], col = G.cols[c]; if (row && col && (col.op || (col.extra && col.type !== 'sino')) && !bloqueo(row, col)) ch.push({ row, col, v: col.type === 'text' ? '' : 0 }); }
    if (ch.length) setVals(ch);
    else { const row = G.vis[G.act.r], col = G.cols[G.act.c]; if (row && col) explicar(row, col); }
  }
  async function aprobarLote() {
    const r = H.resumen;
    const ok = await ask({ tone: 'ok', icon: 'circle-check', title: `¿Aprobar ${r.aprobables} liquidaciones?`, message: 'Se aprueban las enviadas sin alertas rojas ni problemas sin resolver. Las amarillas también: revísalas antes si quieres.', confirmText: 'Sí, aprobar' });
    if (!ok) return;
    try { const x = await api('POST', '/api/admin/liq/aprobar-lote?sede_id=' + S.sede, { fecha: S.fecha }); toast(`${x.aprobadas} aprobadas${x.no_aprobadas ? `, ${x.no_aprobadas} quedaron para revisar` : ''}`, 4000); hoja(); }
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
    d.innerHTML = `<button class="mx dwx" id="dwx" aria-label="Cerrar">${I('x')}</button>${html}`;
    $('dwx').onclick = closeDrawer;
    d.focus({ preventScroll: true });
    return d;
  }
  async function openDrawer(row, tab) {
    if (!row) return;
    if (G.editing) commitEdit(true);
    DW = { row, tab: tab || (DW.row && DW.row.key === row.key ? DW.tab : 'resumen') };
    if (row.empty) return drawerEmpty(row);
    const d = drawerShell('<p class="muted" style="padding:var(--s5)">Cargando…</p>');
    let l;
    try { l = await api('GET', '/api/admin/liq/' + row.f.id); } catch (e) { d.innerHTML = `<div class="banner b-bad">${esc(e.message)}</div>`; return; }
    drawerLiq(row, l);
  }
  function drawerEmpty(row) {
    const nv = row.novedad, NV = H.novedades;
    drawerShell(`
      <div class="dwh">${avatar({ foto_id: row.foto_id, full_name: row.nombre })}<div><h2>${esc(row.nombre)}</h2><div class="muted">${esc(diaSemana(S.fecha))} ${fF(S.fecha)}</div></div></div>
      <div class="dwb">${nv ? `<div class="exccard"><div><b>${esc(NV[nv.tipo][0])}</b>${nv.nota ? `<div>${esc(nv.nota)}</div>` : ''}<div class="small muted">Registrada por ${esc(nv.autor || '—')}</div></div></div>
          <p class="small muted">Con excusa no cuenta como “sin llenar” en los informes ni en el seguimiento.</p>
          <div class="actions" style="justify-content:flex-start"><button class="btn sec" id="dwEx">Cambiar excusa</button><button class="btn sec" id="dwQx">Quitar excusa</button></div>`
        : `<div class="banner b-warn">No ha llenado la liquidación de este día.</div>
          <div class="dwbig"><button class="btn block" id="dwFill">Llenarla yo en la hoja</button><button class="btn sec block" id="dwEx">Poner excusa (incapacidad, permiso, vacaciones…)</button></div>
          <p class="small muted">Si la llenas tú, queda marcada como “llenada por el liquidador”, con tu nombre y la hora de cada cambio.</p>`}
        <button class="btn sm sec" id="dwSeg" style="margin-top:var(--s3)">Ver su seguimiento</button></div>`);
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
    const linea = [l.created_at && `Creada ${fechaHora(l.created_at)}${row.f.creada_por ? ' por ' + esc(row.f.creada_por) : ' por el mensajero'}`,
      ll.mensajero_desde && `El mensajero llenó de ${hora(ll.mensajero_desde)} a ${hora(ll.mensajero_hasta)}`,
      l.enviada_at && `Enviada ${fechaHora(l.enviada_at)}${row.f.a_tiempo === false ? ' <b class="late">tarde</b>' : ''}`,
      ll.admin_hasta && `Último cambio del liquidador ${fechaHora(ll.admin_hasta)}`,
      l.aprobada_at && `Aprobada por ${esc(l.aprobada_por_nombre || '')} ${fechaHora(l.aprobada_at)}`].filter(Boolean);
    const tabs = [['resumen', 'Resumen'], ...(hayTr ? [['transferencias', `Transferencias (${trs.length})`]] : []), ...(hayVe ? [['veredas', `Veredas (${ves.length})`]] : []), ['historial', `Historial (${l.cambios.length})`]];
    if (!tabs.some(t => t[0] === DW.tab)) DW.tab = 'resumen';
    const d = drawerShell(`
      <div class="dwh">${avatar({ foto_id: l.user_foto, full_name: l.full_name })}<div style="min-width:0"><h2>${esc(l.full_name)}</h2>
        <div class="muted">${esc(diaSemana(l.fecha))} ${fF(l.fecha)}${l.linea > 1 ? ', línea ' + l.linea : ''}</div>
        <div class="pf-tags">${estadoPill(l.estado)} ${abierta && SEM[l.semaforo] ? `<span class="pill ${SEM[l.semaforo][2]}">${I(SEM[l.semaforo][0])} ${SEM[l.semaforo][1]}</span>` : ''}</div></div></div>
      <ul class="dwtl">${linea.map(x => `<li>${x}</li>`).join('')}</ul>
      <nav class="dwtabs">${tabs.map(([k, t]) => `<button data-dt="${k}" class="${DW.tab === k ? 'on' : ''}">${t}</button>`).join('')}</nav>
      <div class="dwb" id="dwb"></div>
      <div class="dwf">
        <div class="menu-wrap"><button class="btn sm sec" id="dwMore">Más</button><div class="menu up hidden" id="dwMoreL">
          <button data-a="print">Imprimir comprobante</button><button data-a="tope">Tope y tarifa de la zona</button><button data-a="linea">Otra línea este día</button>
          ${['APROBADA', 'ANULADA'].includes(l.estado) ? '<button data-a="reabrir">Reabrir</button>' : ''}
          ${l.estado !== 'ANULADA' ? '<button data-a="anular" class="danger">Anular</button>' : ''}</div></div>
        <span class="grow"></span>
        ${l.estado === 'ENVIADA' ? '<button class="btn sec" id="dwOb">Devolver</button>' : ''}
        ${abierta ? `<button class="btn" id="dwAp" ${l.bloqueantes.length ? 'disabled title="Tiene problemas sin resolver"' : ''}>Aprobar</button>` : ''}
        ${l.estado === 'APROBADA' ? '<button class="btn sec" id="dwRe">Reabrir</button>' : ''}
      </div>`);
    const body = $('dwb');
    const after = async () => { await refresh(); const nr = G.rows.find(x => x.f.id === l.id) || row; openDrawer(nr); };
    const verDet = () => {
      if (DW.tab === 'resumen') {
        body.innerHTML = `
          ${l.nota && l.estado !== 'APROBADA' ? `<div class="banner ${l.estado === 'ANULADA' ? 'b-bad' : 'b-warn'}">${l.estado === 'ANULADA' ? 'Anulada' : 'Nota'}: ${esc(l.nota)}</div>` : ''}
          ${alertas.length && abierta ? alertas.map(a => `<div class="al ${a.severidad === 'AMARILLA' ? 'media' : 'alta'}"><div class="w"><div class="tt">${a.severidad === 'BLOQ' ? 'No se puede aprobar' : esc(ALERTA_TXT[a.codigo] || a.codigo)} <span class="sev">${a.severidad === 'BLOQ' ? 'Bloqueante' : a.severidad === 'ROJA' ? 'Roja' : 'Amarilla'}</span></div><div class="small">${esc(a.mensaje)}</div></div></div>`).join('') : ''}
          <div class="lqbig2 ${r.efectivoNeto < 0 ? 'neg' : ''}"><span>${r.efectivoNeto < 0 ? 'La empresa le debe' : 'Debe entregar en efectivo'}</span><b>${pesos(Math.abs(r.efectivoNeto || 0))}</b></div>
          <table class="t dwt">
            <tr><td>Jornada</td><td class="num">${esc(l.esquema_txt)}${l.zona_nombre ? ', ' + esc(l.zona_nombre) : ''}</td></tr>
            <tr><td>Paquetes gestionados</td><td class="num">${r.gestionadosTotales}</td></tr>
            ${['RUTA_ESTANDAR', 'PRIORITARIO'].includes(l.esquema) ? `<tr><td>Extras sobre el mínimo (${l.paqueteo_minimo}${l.minimo_motivo ? '*' : ''})</td><td class="num">${r.extrasAPagar}</td></tr>` : ''}
            <tr><td>Paquetes: ${r.paquetesPagables} × ${pesos(r.tarifaAplicada)}</td><td class="num">${pesos(r.pagoPaquetes)}</td></tr>
            ${r.veredasTotales ? `<tr><td>Veredas: ${r.veredasTotales} × ${pesos(l.tarifas.vereda)}</td><td class="num">${pesos(r.pagoVeredas)}</td></tr>` : ''}
            ${l.otros_pagos ? `<tr><td>Otros pagos <span class="muted small">${esc(l.otros_motivo || '')}</span></td><td class="num">${pesos(l.otros_pagos)}</td></tr>` : ''}
            <tr class="tt"><td>Le pagamos</td><td class="num">${pesos(r.totalAPagar)}</td></tr>
            <tr><td>Efectivo recaudado (sin transferencias)</td><td class="num">${pesos(r.recaudoTotal)}</td></tr>
          </table>
          ${l.extras && l.extras.length ? `<h3 class="sec-t">Otros datos</h3><table class="t dwt">${l.extras.map(x => `<tr><td>${esc(x.nombre)}${x.efecto !== 'informativo' ? ` <span class="muted small">(${x.efecto === 'suma_pago' ? 'suma' : 'resta'})</span>` : ''}</td><td class="num">${x.valor == null ? '<span class="muted">—</span>' : x.tipo === 'dinero' ? pesos(Number(x.valor)) : x.tipo === 'sino' ? (x.valor === 'SI' ? 'Sí' : 'No') : esc(x.valor)}</td></tr>`).join('')}</table>` : ''}
          ${l.minimo_motivo ? `<p class="small muted">* Mínimo especial: ${esc(l.minimo_motivo)}</p>` : ''}
          <p class="small muted">La jornada, la zona, el mínimo, los números y los otros pagos se cambian directamente en la hoja.</p>`;
      } else if (DW.tab === 'transferencias') {
        body.innerHTML = (trs.length ? trs.map(t => `
          <div class="lqtr ${t.verificacion.toLowerCase()}">
            ${t.foto_id ? `<a href="${fotoUrl(t.foto_id)}" target="_blank" rel="noopener" title="Abrir comprobante"><img src="${thumbUrl(t.foto_id)}" alt="Comprobante" loading="lazy"></a>` : '<span class="lqnof">Sin foto</span>'}
            <div class="w"><b>${pesos(t.monto)}</b>, ${esc(t.canal)} <span class="muted small">${esc(t.op)}</span>
              <div class="small">Ref. <b>${esc(t.referencia)}</b>${t.hora ? ', ' + h12(t.hora) : ''}${t.titular ? ', ' + esc(t.titular) : ''}</div>
              ${t.verificacion === 'RECHAZADA' ? `<div class="small" style="color:var(--bad)">Rechazada: ${esc(t.nota || '')}</div>` : t.verificacion === 'VERIFICADA' ? '<div class="small" style="color:var(--ok)">Verificada</div>' : '<div class="small muted">Sin verificar</div>'}
              ${abierta ? `<div class="actions" style="justify-content:flex-start;margin-top:var(--s2)">
                ${t.verificacion !== 'VERIFICADA' ? `<button class="btn sm sec" data-ver="${t.id}">Verificada</button>` : ''}
                ${t.verificacion !== 'RECHAZADA' ? `<button class="btn sm sec" data-rech="${t.id}">Rechazar</button>` : ''}
                <button class="btn sm sec" data-tdel="${t.id}" title="Borrar" aria-label="Borrar">${I('trash-2')}</button></div>` : ''}
            </div></div>`).join('') : '<p class="muted">No hay transferencias.</p>') + (abierta ? '<button class="btn sec block" id="addTr" style="margin-top:var(--s3)">Agregar transferencia</button>' : '');
      } else if (DW.tab === 'veredas') {
        body.innerHTML = (ves.length ? `<ul class="list">${ves.map(v => `<li><span class="who">${v.foto_id ? `<a href="${fotoUrl(v.foto_id)}" target="_blank" rel="noopener"><img class="lqvimg" src="${thumbUrl(v.foto_id)}" alt=""></a>` : I('map-pin')}<span><b>${esc(v.municipio)}</b><br><span class="small muted">${esc([v.direccion, v.paciente, v.op].filter(Boolean).join(', '))}</span></span></span>${abierta ? `<button class="btn sm sec" data-vdel="${v.id}" title="Borrar" aria-label="Borrar">${I('trash-2')}</button>` : ''}</li>`).join('')}</ul>` : '<p class="muted">No hay veredas.</p>')
          + (abierta ? '<button class="btn sec block" id="addVe" style="margin-top:var(--s3)">Agregar vereda</button>' : '');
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
      const nota = await ask({ tone: 'warn', title: 'Devolver al mensajero', message: 'La verá en su celular con tu mensaje, la corrige y la vuelve a enviar.', input: { label: '¿Qué debe corregir?', placeholder: 'Ej: revisa las devoluciones' }, validate: v => v ? '' : 'Escribe qué debe corregir', confirmText: 'Devolver' });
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
      if (a === 'tope') {
        if (!l.zona_id) return toast('Primero elige la zona de esta liquidación');
        const cc = await loadCfg(true), zz = cc.zonas.find(x => x.id === l.zona_id);
        if (!zz) return toast('Zona no encontrada');
        return valoresDialog(zz, (cc.sedes.find(x => x.id === S.sede) || {}).nombre || '', cc, l, refresh);
      }
      if (a === 'anular') { const nota = await ask({ tone: 'danger', title: 'Anular liquidación', message: 'No cuenta en totales ni en Excel. Se puede reabrir.', input: { label: 'Motivo', placeholder: 'Ej: registrada por error' }, validate: v => v ? '' : 'Escribe el motivo', confirmText: 'Anular' }); if (nota) accion('anular', { nota }, 'Anulada'); }
      if (a === 'linea') {
        if (!(await ask({ tone: 'info', title: 'Agregar otra línea', message: `Para cuando ${l.full_name} trabajó dos jornadas distintas el mismo día (ej. ruta y apoyo externo). Cada línea se liquida aparte.`, confirmText: 'Agregar' }))) return;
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
      const who = c.origen === 'mensajero' ? `<span class="who-m">${esc((c.full_name || 'Mensajero').split(' ')[0])}</span>` : c.origen === 'admin' ? `<span class="who-a">${esc((c.full_name || 'Liquidador').split(' ')[0])}</span>` : '<span class="who-s">Sistema</span>';
      const what = c.campo === 'estado' ? `<b>${esc(c.despues)}</b>`
        : ['transferencia', 'vereda', 'verificación'].includes(c.campo) ? `${c.operador ? esc(c.operador) + ', ' : ''}${c.campo === 'verificación' ? '' : esc(c.campo[0].toUpperCase() + c.campo.slice(1)) + ': '}${c.antes && c.despues === 'borrada' ? `<s>${esc(c.antes)}</s> borrada` : esc(c.despues)}`
        : `${c.operador ? esc(c.operador) + ', ' : ''}${esc(c.campo_txt[0].toUpperCase() + c.campo_txt.slice(1))}: <span class="from">${fmt(c, c.antes)}</span> → <b>${fmt(c, c.despues)}</b>`;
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
    const b = modal(`<h2>${tr ? 'Agregar transferencia' : 'Agregar vereda'}, ${esc(l.full_name)}</h2><form id="itf"><div class="fgrid">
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
    const b = modal(`<h2>Excusa, ${esc(nombre)}</h2><form id="exf">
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
      closeModal(); toast(`Excusa guardada${dias.length > 1 ? ` en ${ok} días` : ''}${ya ? `, ${ya} día(s) ya tenían liquidación` : ''}`, 3500);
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
      <div class="lhead"><div><h2>Historial de liquidaciones</h2><div class="muted small">${h.dias.length} días con movimiento, ${fF(h.from)} a ${fF(h.to)}, clic en un día para abrir su hoja</div></div><span class="grow"></span>
        <button class="btn sm sec" id="hWeb">Informe web del rango</button><button class="btn sm sec" id="hX">Excel del rango</button></div>
      ${h.dias.length ? `<div class="card" style="padding:0"><div class="tscroll"><table class="t hist-t"><thead><tr><th>Día</th><th>Estado</th><th>Avance</th><th class="num">Liquidaciones</th><th class="num">Sin llenar</th><th class="num">Excusas</th><th class="num">Tarde</th><th class="num">Paquetes</th><th class="num">Le pagamos</th><th class="num">Efectivo a recibir</th><th></th></tr></thead>
        <tbody>${h.dias.map(d => {
          const est = d.cerrado ? '<span class="pill p-ok">Cerrado</span>' : d.faltan ? `<span class="pill p-bad">Faltan ${d.faltan}</span>` : d.por_revisar ? `<span class="pill p-warn">${d.por_revisar} por revisar</span>` : d.sin_enviar ? `<span class="pill p-na">${d.sin_enviar} sin enviar</span>` : '<span class="pill p-na">—</span>';
          const pct = d.lineas ? Math.round(d.aprobadas * 100 / d.lineas) : 0;
          return `<tr class="click" data-d="${d.fecha}"><td><b>${fF(d.fecha)}</b><div class="small muted">${diaSemana(d.fecha)}${d.festivo ? ', ' + esc(d.festivo) : !d.laborable ? ', no laboral' : ''}</div></td>
            <td>${est}${d.rojas ? ` <span class="pill p-bad">${d.rojas} roja${d.rojas > 1 ? 's' : ''}</span>` : ''}</td>
            <td><div class="prg ${pct === 100 ? 'ok' : ''}" title="${d.aprobadas} de ${d.lineas} aprobadas"><i style="width:${pct}%"></i></div><span class="small muted">${d.aprobadas}/${d.lineas} aprobadas</span></td>
            <td class="num">${d.lineas}</td><td class="num ${d.faltan ? 'neg' : ''}">${d.faltan || ''}</td><td class="num">${d.excusas || ''}</td><td class="num">${d.tarde || ''}</td>
            <td class="num">${miles(d.gestionados)}</td><td class="num">${pesos(d.pagamos)}</td><td class="num"><b class="${d.neto < 0 ? 'neg' : ''}">${pesos(d.neto)}</b></td>
            <td class="nowrap"><button class="btn sm sec" data-web="${d.fecha}" title="Ver como página web">Web</button> <button class="btn sm sec" data-xl="${d.fecha}" title="Excel">Excel</button></td></tr>`;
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
      <div class="lhead"><div><h2>Informe de liquidación</h2><div class="muted small">${fF(d.from)} a ${fF(d.to)}, ${k.mensajeros} mensajeros, ${k.liquidaciones} liquidaciones</div></div><span class="grow"></span>
        <button class="btn sm sec" id="iWeb">Ver como página web / PDF</button><button class="btn sm sec" id="iX">Excel</button></div>
      <h3 class="sec-t">Dinero</h3>
      <div class="kpis">
        <div class="kpi"><div class="v">${pesos(k.neto)}</div><div class="l">Efectivo a recibir de mensajeros</div></div>
        <div class="kpi"><div class="v">${pesos(k.pagamos)}</div><div class="l">Pagado a mensajeros, paquetes ${pesos(k.pago_paquetes)}, veredas ${pesos(k.pago_veredas)}${k.otros ? ', otros ' + pesos(k.otros) : ''}</div></div>
        <div class="kpi"><div class="v">${pesos(k.cobrado)}</div><div class="l">Cobrado en total</div></div>
        <div class="kpi ${k.pct_transferencias > 60 ? 'warn' : ''}"><div class="v">${pesos(k.transferencias)}</div><div class="l">Por transferencia (${pct(k.pct_transferencias)} de lo cobrado)</div></div>
        <div class="kpi ${k.dias_negativos ? 'bad' : ''}"><div class="v">${k.dias_negativos}</div><div class="l">Jornadas en que la empresa quedó debiendo</div></div>
      </div>
      <h3 class="sec-t">Operación</h3>
      <div class="kpis">
        <div class="kpi"><div class="v">${miles(k.gestionados)}</div><div class="l">Paquetes gestionados</div></div>
        <div class="kpi"><div class="v">${miles(k.extras)}</div><div class="l">Paquetes extra pagados</div></div>
        <div class="kpi"><div class="v">${k.prom_paquetes == null ? '—' : k.prom_paquetes}</div><div class="l">Paquetes promedio por jornada de ruta</div></div>
        <div class="kpi"><div class="v">${miles(k.veredas)}</div><div class="l">Entregas en vereda</div></div>
      </div>
      <h3 class="sec-t">Cumplimiento y control</h3>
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
        <div class="legend"><span><i style="background:var(--accent)"></i>Efectivo a recibir</span><span><i style="background:var(--line-strong)"></i>Le pagamos</span></div></div>
      <div class="grid2">
        <div class="card"><h3>Por operador</h3>${d.por_operador.map(o => `<div class="hbar"><span>${esc(o.nombre)}</span><div class="tr"><div class="fi" style="width:${o.gestionados * 100 / maxOp}%"></div></div><span class="num">${miles(o.gestionados)}</span></div><div class="small muted" style="margin:calc(-1 * var(--s1)) 0 var(--s2)">Cobrado ${pesos(o.cobrado)}, devueltos ${miles(o.devoluciones)}</div>`).join('') || '<p class="muted">Sin datos.</p>'}</div>
        <div class="card"><h3>Transferencias por canal</h3>${d.por_canal.map(c => `<div class="hbar hb2"><span>${esc(c.canal)} <span class="muted small">(${c.n})</span></span><div class="tr"><div class="fi" style="width:${c.monto * 100 / maxCanal}%"></div></div><span class="num small">${pesos(c.monto)}</span></div>`).join('') || '<p class="muted">Sin transferencias.</p>'}</div>
      </div>
      <div class="grid2">
        <div class="card"><h3>Mensajeros</h3><div class="tscroll"><table class="t"><thead><tr><th>Mensajero</th><th class="num">Jornadas</th><th class="num">Paquetes</th><th class="num">Le pagamos</th><th class="num">Entregó</th><th class="num" title="Con alertas rojas">Rojas</th></tr></thead>
          <tbody>${d.por_mensajero.map(m => `<tr class="click" data-u="${m.user_id}"><td><div class="who">${avatar(m, 'xs')}<b>${esc(m.nombre)}</b></div></td><td class="num">${m.jornadas}</td><td class="num">${miles(m.gestionados)}</td><td class="num">${pesos(m.pagamos)}</td><td class="num"><b class="${m.neto < 0 ? 'neg' : ''}">${pesos(m.neto)}</b></td><td class="num">${m.rojas || ''}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">Sin datos.</td></tr>'}</tbody></table></div></div>
        <div class="card"><h3>Alertas más frecuentes</h3>${d.alertas.length ? `<ul class="list">${d.alertas.map(a => `<li><span>${esc(ALERTA_TXT[a.codigo] || a.codigo)} <span class="muted small">${esc(a.codigo)}</span></span><b>${a.veces}</b></li>`).join('')}</ul>` : '<p class="muted">Sin alertas en este rango.</p>'}</div>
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
        <div class="lhead"><div><h2>Seguimiento a mensajeros</h2><div class="muted small">${fF(d.from)} a ${fF(d.to)}, clic en un mensajero para ver su calendario y poner excusas</div></div><span class="grow"></span>
          <label class="f inl"><span>Ordenar por</span><select id="sOrd">${[['faltan', 'Más días sin llenar'], ['cumpl', 'Menor cumplimiento'], ['rojas', 'Más alertas rojas'], ['paq', 'Más paquetes'], ['nombre', 'Nombre']].map(([v, t]) => `<option value="${v}" ${orden === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label></div>
        <div class="card" style="padding:0"><div class="tscroll"><table class="t seg-t"><thead><tr><th>Mensajero</th><th>Cumplimiento</th><th class="num">Sin llenar</th><th class="num">Excusas</th><th class="num">Tarde</th><th class="num">Por liquidador</th><th class="num" title="Con alertas rojas">Rojas</th><th class="num">Empresa debió</th><th class="num">Paquetes</th><th class="num">Le pagamos</th><th class="num">Entregó</th><th>Última</th></tr></thead>
        <tbody>${list.map(m => `<tr class="click ${m.active ? '' : 'off'}" data-u="${m.user_id}">
          <td><div class="who">${avatar(m, 'xs')}<div><b>${esc(m.nombre)}</b>${m.racha_faltas >= 2 ? `<div class="small" style="color:var(--bad)">${I('triangle-alert', 'ic-sm')} ${m.racha_faltas} días seguidos sin llenar</div>` : ''}</div></div></td>
          <td>${m.cumplimiento == null ? '<span class="muted">—</span>' : `<div class="prg ${m.cumplimiento >= 95 ? 'ok' : m.cumplimiento >= 80 ? 'warn' : 'bad'}"><i style="width:${m.cumplimiento}%"></i></div><span class="small">${m.cumplimiento}%, ${m.llenadas}/${m.esperadas}</span>`}</td>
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
    drawerShell('<p class="muted" style="padding:var(--s5)">Cargando…</p>');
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
          <div class="calg">${cells.map(x => x ? `<button class="cd st-${DSTAT[x.st][1]}" data-day="${x.d}" title="${fF(x.d)}, ${esc(x.st === 'excusa' ? ((m.novedades[x.tipo] || [''])[0] + (x.nota ? ': ' + x.nota : '')) : DSTAT[x.st][0])}${x.gest != null ? `\n${x.gest} paquetes, entrega ${pesos(x.neto)}` : ''}${x.tarde ? '\nEnviada tarde' : ''}${x.admin ? '\nLlenada por el liquidador' : ''}" ${x.st === 'futuro' ? 'disabled' : ''}>${Number(x.d.slice(8))}${x.tarde ? `<i>${I('clock', 'ic-sm')}</i>` : x.admin ? `<i>${I('pencil', 'ic-sm')}</i>` : ''}</button>` : '<span></span>').join('')}</div>
          <div class="legend small">${[['ok', 'Aprobada'], ['warn', 'Por revisar'], ['warn2', 'Sin enviar'], ['bad', 'Sin llenar'], ['exc', 'Excusa'], ['off', 'No laboral']].map(([c, t]) => `<span><i class="st-${c}"></i>${t}</span>`).join('')}</div></div>
        <p class="small muted">Toca un día <b style="color:var(--bad)">sin llenar</b> para ponerle excusa o llenarlo. Toca un día con liquidación para abrirlo en la hoja.</p>
        <button class="btn sm sec" id="exR">Poner excusa para varios días</button>
        <table class="t dwt" style="margin-top:var(--s3)">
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
        const opt = await ask({ tone: 'info', title: `${m.nombre}, ${fF(x.d)}`, message: x.st === 'excusa' ? 'Este día tiene excusa. ¿Quieres cambiarla?' : 'No llenó la liquidación este día.', confirmText: x.st === 'excusa' ? 'Cambiar excusa' : 'Poner excusa', cancelText: 'Ir a la hoja de ese día' });
        if (opt) excusaDialog({ user_id: uid, nombre: m.nombre, fecha: x.d, nov: x.st === 'excusa' ? { tipo: x.tipo, nota: x.nota } : null }, back);
        else { closeDrawer(); goDia(x.d); }
      } else { closeDrawer(); goDia(x.d); }
    });
  }

  // =====================================================================
  // CONFIGURACIÓN — secciones simples: Sedes, Formulario, Zonas, Tarifas, Operadores, Horario
  // =====================================================================
  const CFG_TABS = [['sedes', 'Sedes', '¿Quién la llena en cada sede?'], ['form', 'Formulario', 'Qué se pide y campos propios'], ['zonas', 'Zonas', 'Mínimo de paquetes y campos por zona'],
    ['tarifas', 'Tarifas', 'Cuánto se paga'], ['ops', 'Operadores', 'Helpharma, Diswifarma…'], ['hora', 'Horario', 'Hora de corte']];
  const STD = [
    { g: 'Paquetes', items: [['total', 'Total de la planilla', 'Siempre se pide', true], ['devoluciones', 'Devueltos', 'Paquetes que devolvió'], ['dobles', 'Dobles', 'Repetidos en la planilla (se restan)'], ['dejados', 'Dejados en oficina', 'No salieron (se restan)']] },
    { g: 'Dinero', items: [['domicilios', 'Cobrado en domicilios', 'Todo lo cobrado, incluidas transferencias'], ['cuotas', 'Cuotas moderadoras', 'Dinero de cuotas'], ['transferencias', 'Transferencias', 'Nequi, Daviplata, Bancolombia…']] },
    { g: 'Otros', items: [['veredas', 'Entregas en vereda', 'Se pagan aparte']] },
  ];
  const TIPO_TXT = { numero: ['hash', 'Número'], dinero: ['banknote', 'Dinero'], texto: ['type', 'Texto'], sino: ['circle-check', 'Sí / No'] };
  const EFECTO_TXT = { informativo: 'Solo para registro', suma_pago: 'Se suma a lo que le pagamos', resta_pago: 'Se resta de lo que le pagamos' };
  S.cfgTab = S.cfgTab || 'sedes';

  async function config() {
    const main = A.main();
    const c = await loadCfg(true);
    const sd = c.sedes.find(x => x.id === S.sede) || c.sedes[0];
    main.innerHTML = sedeBar() + `
      <p class="muted small" style="margin:0 0 var(--s2)">Configurando <b>${esc(sd.nombre)}</b>. Los cambios de aquí solo afectan a esta sede.</p>
      <div class="cfg">
        <nav class="cfgnav" aria-label="Secciones">${CFG_TABS.map(([k, t, h]) => `<button data-ct="${k}" class="${S.cfgTab === k ? 'on' : ''}"><span><b>${t}</b><small>${h}</small></span></button>`).join('')}</nav>
        <section class="cfgbody" id="cfgb"></section>
      </div>`;
    bindSedeBar();
    main.querySelectorAll('[data-ct]').forEach(b => b.onclick = () => { if (FORM.dirty && !confirmDescartar()) return; S.cfgTab = b.dataset.ct; main.querySelectorAll('[data-ct]').forEach(x => x.classList.toggle('on', x === b)); cfgSection(c, sd); });
    cfgSection(c, sd);
  }
  const confirmDescartar = () => window.confirm('Tienes cambios sin guardar en el formulario. ¿Descartarlos?');
  function cfgSection(c, sd) {
    FORM.dirty = false;
    ({ sedes: cfgSedes, form: cfgForm, zonas: cfgZonas, tarifas: cfgTarifas, ops: cfgOps, hora: cfgHora })[S.cfgTab](c, sd, $('cfgb'));
  }
  const camposResumen = (c, sd) => {
    const cp = sd.campos, ops = (c.operadores_sede[sd.id] || []).filter(o => o.active && o.activo);
    const on = STD.flatMap(g => g.items).filter(([k]) => k === 'total' || cp[k]).length, tot = STD.flatMap(g => g.items).length;
    const propios = c.extras.filter(x => x.sede_id === sd.id || !x.sede_id).length;
    return { ops, on, tot, propios };
  };

  // ---------- Sedes ----------
  function cfgSedes(c, sd, box) {
    box.innerHTML = `<div class="cfgh"><h2>Sedes</h2><p>Cada sede decide si sus mensajeros llenan la liquidación desde el celular o si la llena el liquidador. Toca <b>Formulario</b> para elegir qué se pide en cada una.</p></div>
      <div class="sedecards">${c.sedes.map(x => { const r = camposResumen(c, x); return `
        <article class="scard ${x.id === sd.id ? 'cur' : ''}">
          <header><span class="sic">${I('building-2', 'ic-lg')}</span><div><h3>${esc(x.nombre)}</h3><span class="muted small">${x.mensajeros} mensajero${x.mensajeros === 1 ? '' : 's'}</span></div>${x.id === sd.id ? '<span class="pill p-na">Seleccionada</span>' : ''}</header>
          <label class="sw big"><input type="checkbox" data-act="${x.id}" ${x.liquidacion_activa ? 'checked' : ''}><i></i><span>${x.liquidacion_activa ? 'Los mensajeros la llenan' : 'La llena el liquidador'}</span></label>
          <ul class="sfacts"><li><b>${r.ops.map(o => esc(o.nombre)).join(', ') || '—'}</b><span>Operadores</span></li><li><b>${r.on} de ${r.tot}</b><span>Campos que se piden</span></li><li><b>${r.propios}</b><span>Campos propios</span></li></ul>
          ${x.faltan.length ? `<p class="small muted">Para encender faltan: ${x.faltan.map(esc).join(', ')}.</p>` : ''}<div class="actions" style="justify-content:flex-start"><button class="btn sm" data-form="${x.id}">Editar formulario</button><button class="btn sm sec" data-zon="${x.id}">Zonas</button></div>
        </article>`; }).join('')}</div>`;
    box.querySelectorAll('[data-act]').forEach(cb => cb.onchange = async () => {
      const x = c.sedes.find(y => String(y.id) === cb.dataset.act), on = cb.checked;
      const ok = await ask(on ? { tone: 'info', title: `¿Encender para los mensajeros de ${x.nombre}?`, message: `Los ${x.mensajeros} mensajeros verán “Liquidación” en su celular y podrán llenarla y enviarla.`, confirmText: 'Encender' }
        : { tone: 'warn', title: `¿Apagar para los mensajeros de ${x.nombre}?`, message: 'Dejan de verla. Lo que ya llenaron se conserva y la puedes seguir llenando tú en la hoja.', confirmText: 'Apagar' });
      if (!ok) { cb.checked = !on; return; }
      try { await api('PUT', '/api/admin/liq/sedes/' + x.id, { activa: on }); toast(on ? 'Encendida para mensajeros' : 'Apagada para mensajeros'); config(); } catch (e) { toast(e.message); cb.checked = !on; }
    });
    const elegir = (id, tab) => { S.sede = Number(id); try { localStorage.setItem('liq_sede', S.sede); } catch (e) { } S.cfgTab = tab; config(); };
    box.querySelectorAll('[data-form]').forEach(b => b.onclick = () => elegir(b.dataset.form, 'form'));
    box.querySelectorAll('[data-zon]').forEach(b => b.onclick = () => elegir(b.dataset.zon, 'zonas'));
  }

  // ---------- Formulario (campos de la sede + campos propios) con vista previa del celular ----------
  const FORM = { dirty: false, st: null };
  function cfgForm(c, sd, box) {
    const st = FORM.st = JSON.parse(JSON.stringify(sd.campos));
    const activos = (c.operadores_sede[sd.id] || []).filter(o => o.active && o.activo);
    const extras = () => c.extras.filter(x => x.sede_id === sd.id || !x.sede_id);
    box.innerHTML = `<div class="cfgh"><h2>Formulario de ${esc(sd.nombre)}</h2><p>Prende o apaga lo que se pide. A la derecha ves cómo le queda al mensajero en el celular. Una zona puede tener ajustes propios (en <b>Zonas</b>).</p></div>
      <div class="formgrid">
        <div class="formed">
          <div class="card"><h3>Operadores de esta sede</h3><p class="small muted" style="margin:0">${activos.length ? activos.map(o => esc(o.nombre)).join(', ') : 'Ninguno'}. Para cambiarlos usa la sección <b>Operadores</b>.</p></div>
          ${STD.map(g => `<div class="card"><h3>${g.g}</h3>${g.items.map(([k, t, h, fijo]) => `
            <label class="frow ${fijo ? 'fijo' : ''}"><span><b>${t}</b><small>${h}</small></span>${fijo ? '<span class="lock">Siempre</span>' : `<span class="sw"><input type="checkbox" data-fk="${k}" ${st[k] ? 'checked' : ''}><i></i></span>`}</label>
            ${k === 'transferencias' ? `<label class="frow sub ${st.transferencias ? '' : 'dim'}" id="fotoRow"><span><b>Foto del comprobante obligatoria</b><small>Si se apaga, la foto queda opcional</small></span><span class="sw"><input type="checkbox" data-fk="foto_comprobante" ${st.foto_comprobante ? 'checked' : ''}><i></i></span></label>` : ''}`).join('')}</div>`).join('')}
          <div class="card"><h3>Zona</h3><label class="frow"><span><b>El mensajero elige su zona</b><small>Si se apaga, la asigna el liquidador en la hoja</small></span><span class="sw"><input type="checkbox" data-fk="zona_mensajero" ${st.zona_mensajero ? 'checked' : ''}><i></i></span></label></div>
          <div class="card"><div class="bar" style="margin:0 0 var(--s1)"><h3 style="margin:0">Campos propios</h3><span class="grow"></span><button class="btn sm" id="xNew">Agregar campo</button></div>
            <p class="small muted" style="margin-top:0">Cosas que no están arriba: peajes, gasolina, kilómetros, número de guía, “¿entregó el datáfono?”… Pueden ser solo informativos o sumar/restar a lo que se le paga.</p>
            <div id="xList"></div></div>
        </div>
        <aside class="formprev"><div class="phone"><div class="pnotch"></div><div class="pscreen" id="prev"></div></div><p class="small muted" style="text-align:center">Vista previa del celular del mensajero</p></aside>
      </div>
      <div class="savebar hidden" id="sbar"><span>Tienes cambios sin guardar</span><span class="grow"></span><button class="btn sm sec" id="sbNo">Descartar</button><button class="btn sm" id="sbOk">Guardar cambios</button></div>`;
    const preview = () => {
      const ops = activos;
      const f = (l, k) => `<div class="pf ${k ? 'k-' + k : ''}"><span>${l}</span><i></i></div>`;
      const ex = extras().filter(x => !x.zonas);
      const exZ = extras().filter(x => x.zonas);
      $('prev').innerHTML = `<div class="ptop">Liquidación</div>
        ${st.zona_mensajero ? '<div class="pcard"><b>¿En qué zona trabajaste?</b>' + f('Elige tu zona…') + '</div>' : '<div class="pcard muted small">La zona la asigna el liquidador</div>'}
        <div class="pcard"><b>Paquetes</b>${ops.map(o => `<div class="pop">${esc(o.nombre)}</div>${f('Total de la planilla')}${[['devoluciones', 'Devueltos'], ['dobles', 'Dobles'], ['dejados', 'En oficina']].filter(([k]) => st[k] && o.maneja_desglose).map(([k, l]) => f(l)).join('')}`).join('') || '<div class="muted small">Sin operadores</div>'}</div>
        ${ops.some(o => o.maneja_recaudo) && (st.domicilios || st.cuotas) ? `<div class="pcard"><b>Dinero</b>${st.domicilios ? f('Cobrado en domicilios') : ''}${st.cuotas ? f('Cuotas moderadoras') : ''}</div>` : ''}
        ${ops.some(o => o.maneja_recaudo) && st.transferencias ? `<div class="pcard"><b>Transferencias</b><div class="pbtn">Agregar transferencia</div>${st.foto_comprobante ? '<div class="muted small">con foto del comprobante</div>' : ''}</div>` : ''}
        ${ops.some(o => o.maneja_veredas) && st.veredas ? '<div class="pcard"><b>Veredas</b><div class="pbtn">Agregar vereda</div></div>' : ''}
        ${ex.length || exZ.length ? `<div class="pcard"><b>Otros datos</b>${ex.map(x => f(esc(x.nombre) + (x.obligatorio ? ' *' : ''), x.tipo)).join('')}${exZ.length ? `<div class="muted small">+ ${exZ.length} solo en algunas zonas</div>` : ''}</div>` : ''}
        <div class="pcard ptot"><span>Debes entregar</span><b>$ —</b></div><div class="pbtn main">Enviar liquidación</div>`;
    };
    const drawX = () => {
      const list = extras();
      $('xList').innerHTML = list.length ? `<ul class="xlist">${list.map((x, i) => `<li>
          <span class="xi">${I(TIPO_TXT[x.tipo][0])}</span>
          <div class="xb"><b>${esc(x.nombre)}</b>${x.obligatorio ? ' <span class="pill p-bad">Obligatorio</span>' : ''}
            <div class="xchips"><span>${TIPO_TXT[x.tipo][1]}</span>${x.tipo === 'dinero' ? `<span class="${x.efecto}">${EFECTO_TXT[x.efecto]}</span>` : ''}<span>${x.zonas ? `${x.zonas.length} zona${x.zonas.length === 1 ? '' : 's'}` : 'Todas las zonas'}</span>${x.sede_id ? '' : '<span>Todas las sedes</span>'}</div>
            ${x.ayuda ? `<small class="muted">${esc(x.ayuda)}</small>` : ''}</div>
          <div class="xa"><button class="ib" data-up="${x.id}" ${i === 0 ? 'disabled' : ''} title="Subir" aria-label="Subir">${I('chevron-up')}</button><button class="ib" data-dn="${x.id}" ${i === list.length - 1 ? 'disabled' : ''} title="Bajar" aria-label="Bajar">${I('chevron-down')}</button><button class="ib" data-ex="${x.id}" title="Editar" aria-label="Editar">${I('pencil')}</button><button class="ib" data-del="${x.id}" title="Quitar" aria-label="Quitar">${I('trash-2')}</button></div></li>`).join('')}</ul>`
        : '<div class="xempty">Aún no hay campos propios.<br><button class="btn sm sec" id="xNew2">Crear el primero</button></div>';
      if ($('xNew2')) $('xNew2').onclick = () => editExtra(null, sd, c);
      $('xList').querySelectorAll('[data-ex]').forEach(b => b.onclick = () => editExtra(c.extras.find(x => String(x.id) === b.dataset.ex), sd, c));
      $('xList').querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
        const x = c.extras.find(y => String(y.id) === b.dataset.del);
        if (!(await ask({ tone: 'danger', title: `¿Quitar “${x.nombre}”?`, message: 'Deja de pedirse desde ya. Lo que ya se llenó se conserva en el historial y en los Excel anteriores.', confirmText: 'Quitar' }))) return;
        try { await api('DELETE', '/api/admin/liq/campos-extra/' + x.id); toast('Campo quitado'); c.extras = c.extras.filter(y => y !== x); drawX(); preview(); } catch (e) { toast(e.message); }
      });
      const mover = async (idx, d) => {
        const l = extras(); const a = l[idx], b2 = l[idx + d]; if (!a || !b2) return;
        l.splice(idx, 1); l.splice(idx + d, 0, a);
        try { for (let i = 0; i < l.length; i++) if (l[i].orden !== i) { await api('PUT', '/api/admin/liq/campos-extra/' + l[i].id, { orden: i }); l[i].orden = i; } c.extras.sort((x, y) => x.orden - y.orden); drawX(); preview(); } catch (e) { toast(e.message); }
      };
      $('xList').querySelectorAll('[data-up]').forEach(b => b.onclick = () => mover(extras().findIndex(x => String(x.id) === b.dataset.up), -1));
      $('xList').querySelectorAll('[data-dn]').forEach(b => b.onclick = () => mover(extras().findIndex(x => String(x.id) === b.dataset.dn), 1));
    };
    const dirty = () => { FORM.dirty = true; $('sbar').classList.remove('hidden'); preview(); };
    box.querySelectorAll('[data-fk]').forEach(cb => cb.onchange = () => { st[cb.dataset.fk] = cb.checked; if (cb.dataset.fk === 'transferencias') $('fotoRow').classList.toggle('dim', !cb.checked); dirty(); });
    $('xNew').onclick = () => editExtra(null, sd, c);
    $('sbNo').onclick = () => { FORM.dirty = false; cfgForm(c, sd, box); };
    $('sbOk').onclick = async () => {
      try {
        const r = await api('PUT', `/api/admin/liq/sedes/${sd.id}/campos`, st);
        sd.campos = r.campos; FORM.dirty = false; $('sbar').classList.add('hidden');
        toast(`Formulario guardado${r.recalculadas ? `, ${r.recalculadas} liquidaciones recalculadas` : ''}`, 3000);
      } catch (e) { toast(e.message); }
    };
    drawX(); preview();
    FORM.redraw = () => { drawX(); preview(); };
  }
  /** Crear o editar un campo propio. */
  function editExtra(x, sd, c) {
    const isNew = !x, sup = A.meta().usuario.super_admin;
    x = x || { tipo: 'numero', efecto: 'informativo', obligatorio: false, zonas: null, sede_id: sd.id };
    const zonas = c.zonas.filter(z => z.active && (!z.sede_id || z.sede_id === sd.id));
    const b = modal(`<h2>${isNew ? 'Nuevo campo' : 'Editar campo'}</h2><form id="xf">
      <label class="f"><span>Nombre (así lo verá el mensajero)</span><input type="text" name="nombre" required maxlength="60" value="${esc(x.nombre || '')}" placeholder="Ej: Peajes, Kilómetros, ¿Entregó datáfono?"></label>
      <div class="f"><span class="lql">Tipo</span><div class="tipos">${Object.entries(TIPO_TXT).map(([k, [i, t]]) => `<label class="tipo"><input type="radio" name="tipo" value="${k}" ${x.tipo === k ? 'checked' : ''}><span><em>${I(i, 'ic-lg')}</em>${t}</span></label>`).join('')}</div></div>
      <div class="f" id="efBox"><span class="lql">¿Afecta lo que se le paga?</span><div class="efs">${Object.entries(EFECTO_TXT).map(([k, t]) => `<label class="exo"><input type="radio" name="efecto" value="${k}" ${x.efecto === k ? 'checked' : ''}><span>${t}</span></label>`).join('')}</div>
        <small class="muted">Ej: “Peajes” suma (se le reembolsa); “Préstamo” resta (se le descuenta).</small></div>
      <label class="f"><span>Ayuda (opcional, sale debajo del campo)</span><input type="text" name="ayuda" maxlength="160" value="${esc(x.ayuda || '')}" placeholder="Ej: Suma de todos los recibos de peaje"></label>
      <label class="frow" style="border:var(--bw) solid var(--line);border-radius:var(--r-field);padding:var(--s2) var(--s3)"><span><b>Obligatorio</b><small>No se puede enviar sin llenarlo</small></span><span class="sw"><input type="checkbox" name="obligatorio" ${x.obligatorio ? 'checked' : ''}><i></i></span></label>
      <div class="f" style="margin-top:var(--s3)"><span class="lql">¿En qué zonas se pide?</span>
        <div class="efs"><label class="exo"><input type="radio" name="alcz" value="todas" ${!x.zonas ? 'checked' : ''}><span>Todas las zonas</span></label><label class="exo"><input type="radio" name="alcz" value="algunas" ${x.zonas ? 'checked' : ''}><span>Solo algunas</span></label></div>
        <div id="zPick" class="${x.zonas ? '' : 'hidden'}"><input type="search" id="zpq" placeholder="Buscar zona…" style="margin:var(--s2) 0;min-height:40px;padding:var(--s2) var(--s3)">
          <div class="zpick">${zonas.map(z => `<label class="exo"><input type="checkbox" name="zz" value="${z.id}" ${x.zonas && x.zonas.includes(z.id) ? 'checked' : ''}><span>${esc(z.nombre)}</span></label>`).join('')}</div></div></div>
      ${isNew && sup ? `<div class="f"><span class="lql">¿Para qué sedes?</span><div class="efs"><label class="exo"><input type="radio" name="sedex" value="${sd.id}" checked><span>Solo ${esc(sd.nombre)}</span></label><label class="exo"><input type="radio" name="sedex" value=""><span>Todas las sedes</span></label></div></div>` : ''}
      <div class="actions"><button type="button" class="btn sec" id="xc">Cancelar</button><button class="btn">${isNew ? 'Crear campo' : 'Guardar'}</button></div></form>`);
    const f = b.querySelector('#xf');
    const sync = () => { b.querySelector('#efBox').classList.toggle('hidden', f.tipo.value !== 'dinero'); b.querySelector('#zPick').classList.toggle('hidden', f.alcz.value !== 'algunas'); };
    f.onchange = sync; sync();
    b.querySelector('#zpq').oninput = e => b.querySelectorAll('.zpick .exo').forEach(l => { l.style.display = l.textContent.toLowerCase().includes(e.target.value.toLowerCase()) ? '' : 'none'; });
    b.querySelector('#xc').onclick = closeModal;
    f.onsubmit = async e => {
      e.preventDefault();
      const zz = [...f.querySelectorAll('[name=zz]:checked')].map(i => Number(i.value));
      if (f.alcz.value === 'algunas' && !zz.length) return toast('Elige al menos una zona');
      const body = { nombre: f.nombre.value, tipo: f.tipo.value, efecto: f.tipo.value === 'dinero' ? f.efecto.value : 'informativo', ayuda: f.ayuda.value, obligatorio: f.obligatorio.checked,
        zonas: f.alcz.value === 'algunas' ? zz : null, orden: isNew ? c.extras.length : x.orden, sede_id: isNew ? (f.sedex ? (f.sedex.value ? Number(f.sedex.value) : null) : sd.id) : x.sede_id };
      try {
        const r = await api(isNew ? 'POST' : 'PUT', '/api/admin/liq/campos-extra' + (isNew ? '' : '/' + x.id), body);
        if (isNew) c.extras.push(r); else Object.assign(x, r);
        closeModal(); toast(isNew ? 'Campo creado' : 'Campo guardado'); if (FORM.redraw) FORM.redraw();
      } catch (er) { toast(er.message); }
    };
  }

  // ---------- Zonas ----------
  function cfgZonas(c, sd, box) {
    const sup = A.meta().usuario.super_admin;
    let q = '', filtro = 'activas';
    box.innerHTML = `<div class="cfgh"><h2>Zonas de ${esc(sd.nombre)}</h2><p>El <b>mínimo</b> son los paquetes que cubre el día; desde el siguiente se paga extra. Cambia el número con − y +, se guarda solo. En <b>Campos</b> puedes hacer que una zona pida algo distinto a la sede.</p></div>
      <div class="ltools"><input type="search" id="zq" placeholder="Buscar zona…"><div class="seg2" id="zf">${[['activas', 'Activas'], ['propios', 'Con campos propios'], ['inactivas', 'Inactivas']].map(([k, t]) => `<button data-zf="${k}" class="${k === filtro ? 'on' : ''}">${t}</button>`).join('')}</div><span class="grow"></span><button class="btn sm" id="zNew">Nueva zona</button></div>
      <div class="zgrid" id="zg"></div>`;
    const resumenCampos = z => {
      if (!z.campos) return '<span class="zc same">Igual que la sede</span>';
      const off = STD.flatMap(g => g.items).filter(([k]) => z.campos[k] === false).map(([, t]) => t), on = STD.flatMap(g => g.items).filter(([k]) => z.campos[k] === true && !sd.campos[k]).map(([, t]) => t);
      return `<span class="zc own" title="${esc([...off.map(t => 'Sin ' + t), ...on.map(t => 'Con ' + t)].join(', '))}">${off.length + on.length + (z.campos.operadores ? 1 : 0)} ajuste${off.length + on.length + (z.campos.operadores ? 1 : 0) === 1 ? '' : 's'}</span>`;
    };
    const draw = () => {
      const list = c.zonas.filter(z => (!z.sede_id || z.sede_id === sd.id) && (!q || z.nombre.toLowerCase().includes(q))
        && (filtro === 'activas' ? z.active : filtro === 'inactivas' ? !z.active : z.active && z.campos));
      const extrasDe = z => c.extras.filter(x => x.zonas && x.zonas.includes(z.id)).length;
      $('zg').innerHTML = list.map(z => {
        const puede = z.sede_id ? true : sup;
        return `<article class="zcard ${z.active ? '' : 'off'}" data-zid="${z.id}">
          <header><h3 title="${esc(z.nombre)}">${esc(z.nombre)}</h3><span class="zs">Solo esta sede</span></header>
          <div class="zmin"><button class="ib big" data-mm="-1" ${puede ? '' : 'disabled'} aria-label="Menos">−</button><div><input type="number" min="0" max="500" value="${z.paqueteo_minimo}" data-min ${puede ? '' : 'disabled'} aria-label="Mínimo de paquetes"><small>paquetes mínimo</small></div><button class="ib big" data-mm="1" ${puede ? '' : 'disabled'} aria-label="Más">+</button></div>
          <p class="vig small muted">${esc(vigTexto(c, z.id))}</p>
          <footer>${resumenCampos(z)}${extrasDe(z) ? `<span class="zc own">${extrasDe(z)} propio${extrasDe(z) === 1 ? '' : 's'}</span>` : ''}<span class="grow"></span>
            <button class="btn sm sec" data-tt ${puede ? '' : 'disabled'}>Tope y tarifa</button><button class="btn sm sec" data-zc ${puede ? '' : 'disabled title="Solo el administrador general"'}>Campos</button><button class="btn sm sec" data-zm title="Más opciones" ${puede ? '' : 'disabled'}>Más</button></footer>
          ${puede ? '' : `<div class="zlock" title="Zona compartida: solo el administrador general la cambia">${I('lock')}</div>`}
        </article>`;
      }).join('') || '<div class="empty">No hay zonas con este filtro.</div>';
      $('zg').querySelectorAll('.zcard').forEach(card => {
        const z = c.zonas.find(x => String(x.id) === card.dataset.zid), inp = card.querySelector('[data-min]');
        let t = null;
        const guardar = v => {
          v = Math.max(0, Math.min(500, Math.round(Number(v) || 0))); inp.value = v;
          clearTimeout(t); card.classList.add('saving');
          t = setTimeout(async () => {
            try { const cc = S.cfg || c; const hv = vigenteHoy(cc, z.id); if (hv && hv.paqueteo_minimo === v) { card.classList.remove('saving'); return; } const r = await cambioRapido(cc, z, sd.nombre, v, () => {}); z.paqueteo_minimo = v; card.classList.remove('saving'); card.classList.add('saved'); setTimeout(() => card.classList.remove('saved'), 1200); if (!r) { inp.value = z.paqueteo_minimo; return; } toast(`${z.nombre}: mínimo ${v}${r.recalculadas ? `, ${r.recalculadas} liquidaciones abiertas actualizadas` : ''}`, 2200); }
            catch (e) { card.classList.remove('saving'); toast(e.message); inp.value = z.paqueteo_minimo; }
          }, 700);
        };
        card.querySelectorAll('[data-mm]').forEach(bt => bt.onclick = () => guardar(Number(inp.value) + Number(bt.dataset.mm)));
        inp.onchange = () => guardar(inp.value);
        card.querySelector('[data-zc]').onclick = () => zonaCampos(z, sd, c, draw);
        card.querySelector('[data-tt]').onclick = async () => { const cc = await loadCfg(true); valoresDialog(cc.zonas.find(x => x.id === z.id) || z, sd.nombre, cc, null, () => config()); };
        card.querySelector('[data-zm]').onclick = () => editZona(z, sd);
      });
    };
    draw();
    $('zq').oninput = e => { q = e.target.value.toLowerCase(); draw(); };
    box.querySelectorAll('[data-zf]').forEach(b => b.onclick = () => { filtro = b.dataset.zf; box.querySelectorAll('[data-zf]').forEach(x => x.classList.toggle('on', x === b)); draw(); });
    $('zNew').onclick = () => editZona(null, sd);
  }
  /** Ajustes de campos de una zona: cada campo puede ser "como la sede", "sí" o "no". */
  function zonaCampos(z, sd, c, after) {
    const cur = z.campos || {}, activos = (c.operadores_sede[sd.id] || []).filter(o => o.active && o.activo);
    const sedeOps = activos.map(o => o.id);
    const tri = (k, t) => { const v = cur[k] === true ? 'si' : cur[k] === false ? 'no' : 'sede'; const base = sd.campos[k];
      return `<div class="tri"><span><b>${t}</b><small>En la sede: ${base ? 'se pide' : 'no se pide'}</small></span><div class="seg2" data-tri="${k}">${[['sede', 'Como la sede'], ['si', 'Pedir'], ['no', 'No pedir']].map(([o, l]) => `<button type="button" data-v="${o}" class="${v === o ? 'on' : ''}">${l}</button>`).join('')}</div></div>`; };
    const zx = c.extras.filter(x => (x.sede_id === sd.id || !x.sede_id) && (!x.zonas || x.zonas.includes(z.id)));
    const b = modal(`<h2>Campos en ${esc(z.nombre)}</h2>
      <p class="muted small" style="margin-top:calc(-1 * var(--s2))">Lo que pongas aquí manda sobre lo de la sede${z.sede_id ? '' : '. Esta zona es de todas las sedes: el ajuste aplica en todas'}.</p>
      ${STD.map(g => `<h3 class="sec-t">${g.g}</h3>${g.items.filter(([, , , fijo]) => !fijo).map(([k, t]) => tri(k, t)).join('')}`).join('')}
      <h3 class="sec-t">Operadores</h3>
      <div class="efs"><label class="exo"><input type="radio" name="zops" value="sede" ${!cur.operadores ? 'checked' : ''}><span>Los de la sede</span></label><label class="exo"><input type="radio" name="zops" value="propios" ${cur.operadores ? 'checked' : ''}><span>Solo estos:</span></label></div>
      <div class="optog" id="zopl" style="margin-top:var(--s2)">${activos.map(o => `<label class="tog"><input type="checkbox" value="${o.id}" ${(cur.operadores || sedeOps).includes(o.id) ? 'checked' : ''}><span>${esc(o.nombre)}</span></label>`).join('')}</div>
      <h3 class="sec-t">Campos propios en esta zona</h3>
      ${zx.length ? `<ul class="list small">${zx.map(x => `<li><span>${I(TIPO_TXT[x.tipo][0])} ${esc(x.nombre)}</span><span class="muted">${x.zonas ? 'Solo algunas zonas' : 'Todas las zonas'}</span></li>`).join('')}</ul>` : '<p class="muted small">Ninguno. Créalos en <b>Formulario → Campos propios</b> y elige “Solo algunas zonas”.</p>'}
      <div class="actions"><button type="button" class="btn sm sec" id="zcR" ${z.campos ? '' : 'disabled'}>Dejar igual que la sede</button><span class="grow" style="flex:1"></span><button type="button" class="btn sec" id="zcC">Cancelar</button><button type="button" class="btn" id="zcOk">Guardar</button></div>`);
    b.querySelectorAll('[data-tri]').forEach(seg => seg.querySelectorAll('button').forEach(bt => bt.onclick = () => seg.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === bt))));
    const syncOps = () => b.querySelector('#zopl').classList.toggle('dim', b.querySelector('[name=zops]:checked').value === 'sede');
    b.querySelectorAll('[name=zops]').forEach(r => r.onchange = syncOps); syncOps();
    b.querySelector('#zcC').onclick = closeModal;
    const save = async campos => {
      try { await api('PUT', '/api/admin/liq/zonas/' + z.id, { campos }); z.campos = campos && Object.keys(campos).length ? campos : null; closeModal(); toast('Campos de la zona guardados'); after(); } catch (e) { toast(e.message); }
    };
    b.querySelector('#zcR').onclick = () => save(null);
    b.querySelector('#zcOk').onclick = () => {
      const campos = {};
      b.querySelectorAll('[data-tri]').forEach(seg => { const v = seg.querySelector('.on').dataset.v; if (v !== 'sede') campos[seg.dataset.tri] = v === 'si'; });
      if (b.querySelector('[name=zops]:checked').value === 'propios') {
        const ops = [...b.querySelectorAll('#zopl input:checked')].map(i => Number(i.value));
        if (!ops.length) return toast('Elige al menos un operador');
        campos.operadores = ops;
      }
      save(Object.keys(campos).length ? campos : null);
    };
  }
  function editZona(z, sd) {
    const isNew = !z, sup = A.meta().usuario.super_admin;
    if (!isNew && !z.sede_id && !sup) return toast('Esta zona es de todas las sedes: solo el administrador general la cambia.', 4000);
    const b = modal(`<h2>${isNew ? 'Nueva zona' : esc(z.nombre)}</h2><form id="zfm"><div class="fgrid">
      <label class="f"><span>Nombre</span><input type="text" name="nombre" required maxlength="80" value="${esc(z ? z.nombre : '')}" style="text-transform:uppercase"></label>
      <label class="f"><span>Mínimo de paquetes del día</span><input type="number" name="paqueteo_minimo" required min="0" max="500" value="${z ? z.paqueteo_minimo : 45}"></label>

      </div>${isNew ? '' : `<label class="frow" style="border:var(--bw) solid var(--line);border-radius:var(--r-field);padding:var(--s2) var(--s3)"><span><b>Zona activa</b><small>Si se desactiva, ya no aparece para elegir</small></span><span class="sw"><input type="checkbox" name="active" ${z.active ? 'checked' : ''}><i></i></span></label>`}
      <div class="actions"><button type="button" class="btn sec" id="zc">Cancelar</button><button class="btn">Guardar</button></div></form>`);
    b.querySelector('#zc').onclick = closeModal;
    b.querySelector('#zfm').onsubmit = async e => {
      e.preventDefault(); const x = A.formData(e.target);
      try {
        if (isNew) await api('POST', '/api/admin/liq/zonas', { nombre: x.nombre, paqueteo_minimo: Number(x.paqueteo_minimo), sede_id: sd.id });
        else { const r = await api('PUT', '/api/admin/liq/zonas/' + z.id, { nombre: x.nombre, paqueteo_minimo: Number(x.paqueteo_minimo), active: e.target.active.checked }); if (r.aplicadas) toast(`${r.aplicadas} liquidaciones abiertas tomaron el nuevo mínimo`, 4000); }
        closeModal(); toast('Zona guardada'); S.cfgTab = 'zonas'; config();
      } catch (er) { toast(er.message); }
    };
  }

  // ---------- Tope y tarifa por zona, con vigencia ----------
  const hoyStr = () => A.meta().hoy.date;
  const sumaDias = (s, n) => { const d = new Date(s + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  /** Vigencia que rige hoy (la lista llega de más reciente a más antigua). */
  const vigenteHoy = (c, zid) => (c.vigencias || []).find(v => v.zona_id === zid && v.vigente_desde <= hoyStr() && (!v.hasta || v.hasta >= hoyStr())) || null;
  const proximoCambio = (c, zid) => (c.vigencias || []).filter(v => v.zona_id === zid && v.vigente_desde > hoyStr()).reduce((a, v) => (!a || v.vigente_desde < a.vigente_desde ? v : a), null);
  const valorTarifa = v => (v == null ? 'general' : pesos(v));
  const numOpt = v => { const t = String(v ?? '').replace(/[^\d]/g, ''); return t === '' ? null : Number(t); };
  /** Texto corto de lo que rige en la zona hoy y su próximo cambio (para la tarjeta). */
  function vigTexto(c, zid) {
    const h = vigenteHoy(c, zid), p = proximoCambio(c, zid);
    return `Extra ${valorTarifa(h && h.tarifa_estandar)} · prioritario ${valorTarifa(h && h.tarifa_prioritario)}${h ? ` · desde ${fF(h.vigente_desde)}` : ''}${p ? ` · próximo cambio ${fF(p.vigente_desde)}` : ''}`;
  }
  /** Texto de la vista previa: cuántas abiertas cambian y cuántas aprobadas quedan iguales. */
  const textoPrevia = pv => `${pv.abiertas === 1 ? 'Una liquidación abierta cambia' : pv.abiertas + ' liquidaciones abiertas cambian'}. ${pv.aprobadas === 1 ? 'Una aprobada queda igual' : pv.aprobadas + ' aprobadas quedan iguales'}.`;
  /** Revisa, confirma y guarda un cambio de tope y tarifas. Si viene una liquidación, también puede ser solo para ese mensajero. */
  function valoresDialog(z, sedeNombre, c, liq, after) {
    const h = vigenteHoy(c, z.id) || {}, hoy = hoyStr(), minHoy = h.paqueteo_minimo ?? z.paqueteo_minimo;
    const opts = liq
      ? [['liq', `Solo este mensajero (${liq.full_name}, ${fF(liq.fecha)})`], ['un_dia', 'Toda la zona solo hoy'], ['desde_hoy', 'Toda la zona desde hoy'], ['desde_fecha', 'Toda la zona desde otra fecha']]
      : [['desde_hoy', 'Desde hoy en adelante'], ['desde_fecha', 'Desde otra fecha'], ['un_dia', 'Solo un día']];
    const b = modal(`<h2>Tope y tarifa de ${esc(z.nombre)}</h2>
      <p class="muted small" style="margin-top:calc(-1 * var(--s2))">Sede: <b>${esc(sedeNombre)}</b>. Hoy: mínimo ${minHoy}, extra estándar ${valorTarifa(h.tarifa_estandar)}, prioritario ${valorTarifa(h.tarifa_prioritario)}.</p>
      <form id="vf"><div class="fgrid">
        <label class="f"><span>Mínimo de paquetes</span><input type="number" name="min" min="0" max="500" required value="${liq ? liq.paqueteo_minimo : minHoy}"></label>
        <label class="f"><span>Extra ruta estándar (vacío = general)</span><input type="text" inputmode="numeric" name="std" placeholder="General" value="${liq && liq.tarifa_manual != null && liq.esquema === 'RUTA_ESTANDAR' ? liq.tarifa_manual : (h.tarifa_estandar ?? '')}"></label>
        <label class="f"><span>Extra prioritario (vacío = general)</span><input type="text" inputmode="numeric" name="prio" placeholder="General" value="${liq && liq.tarifa_manual != null && liq.esquema === 'PRIORITARIO' ? liq.tarifa_manual : (h.tarifa_prioritario ?? '')}"></label>
      </div>
      <div class="efs" role="radiogroup" aria-label="Alcance">${opts.map(([v, t], i) => `<label class="exo"><input type="radio" name="alc" value="${v}" ${i === 0 ? 'checked' : ''}><span>${esc(t)}</span></label>`).join('')}</div>
      <label class="f" id="fechaRow" style="display:none"><span>Fecha</span><input type="date" name="fecha" value="${hoy}" min="${hoy}"></label>
      <label class="f"><span>Motivo</span><input type="text" name="motivo" maxlength="200" placeholder="Ej: aumento acordado con la sede"></label>
      <p class="small" id="prevTxt"></p>
      <div class="actions"><button type="button" class="btn sec" id="vc">Cancelar</button><button class="btn">Revisar y guardar</button></div></form>`);
    const f = b.querySelector('#vf'), alc = () => f.alc.value;
    const cuerpo = () => ({ paqueteo_minimo: Number(f.min.value), tarifa_estandar: numOpt(f.std.value), tarifa_prioritario: numOpt(f.prio.value), cuando: alc() === 'liq' ? 'desde_hoy' : alc(), fecha: f.fecha.value, motivo: f.motivo.value.trim() });
    const sync = async () => {
      const esZona = alc() !== 'liq';
      b.querySelector('#fechaRow').style.display = alc() === 'desde_fecha' || alc() === 'un_dia' ? '' : 'none';
      f.fecha.min = alc() === 'desde_fecha' ? sumaDias(hoy, 1) : hoy;
      if (!esZona) { b.querySelector('#prevTxt').textContent = 'Solo cambia la liquidación de este mensajero. La zona no cambia.'; return; }
      try {
        const pv = await api('POST', `/api/admin/liq/zonas/${z.id}/vigencias/preview`, cuerpo());
        b.querySelector('#prevTxt').textContent = textoPrevia(pv);
      } catch (e) { b.querySelector('#prevTxt').textContent = e.message; }
    };
    b.querySelectorAll('[name=alc]').forEach(r => r.onchange = sync);
    f.fecha.onchange = sync; f.min.oninput = () => {}; f.std.oninput = f.prio.oninput = () => {};
    sync();
    b.querySelector('#vc').onclick = closeModal;
    f.onsubmit = async e => {
      e.preventDefault();
      const min = Number(f.min.value), std = numOpt(f.std.value), prio = numOpt(f.prio.value), motivo = f.motivo.value.trim();
      if (!Number.isInteger(min) || min < 0 || min > 500) return toast('El mínimo debe estar entre 0 y 500');
      if (alc() === 'liq') {
        if (!motivo) return toast('Escribe el motivo para este mensajero');
        const esq = liq.esquema, tman = esq === 'RUTA_ESTANDAR' ? std : esq === 'PRIORITARIO' ? prio : null;
        const ok = await ask({ tone: 'warn', title: `¿Cambiar solo la liquidación de ${liq.full_name}?`, message: `Sede: ${sedeNombre}. Mínimo: ${min} paquetes. ${tman != null ? `Tarifa a mano: ${pesos(tman)}. ` : ''}La zona no cambia. Motivo: ${motivo}.`, confirmText: 'Sí, cambiar' });
        if (!ok) return;
        try {
          await api('PUT', `/api/admin/liq/${liq.id}/asignar`, { esquema: esq, zona_id: z.id, minimo: min, minimo_motivo: min !== z.paqueteo_minimo ? motivo : undefined, tarifa_manual: tman, tarifa_motivo: tman != null ? motivo : undefined });
          closeModal(); toast('Liquidación actualizada'); after && after();
        } catch (er) { toast(er.message, 4500); }
        return;
      }
      const cuerpoZ = cuerpo();
      const fecha = alc() === 'desde_fecha' ? f.fecha.value : alc() === 'un_dia' ? f.fecha.value || hoy : hoy;
      const cuando = alc();
      const fmt = v => (v == null ? 'general' : pesos(v));
      const ok = await ask({ tone: 'warn', title: `¿Guardar el cambio en ${z.nombre}?`,
        message: `Sede: ${sedeNombre}. Mínimo: antes ${minHoy}, ahora ${min}. Extra estándar: antes ${fmt(h.tarifa_estandar)}, ahora ${fmt(std)}. Prioritario: antes ${fmt(h.tarifa_prioritario)}, ahora ${fmt(prio)}. Rige ${cuando === 'un_dia' ? 'solo el ' + fF(fecha) : 'desde el ' + fF(fecha)}. ${b.querySelector('#prevTxt').textContent}`,
        confirmText: 'Sí, guardar' });
      if (!ok) return;
      try {
        const r = await api('POST', `/api/admin/liq/zonas/${z.id}/vigencias`, { ...cuerpoZ, cuando, fecha, motivo });
        closeModal(); toast(`Guardado. ${r.recalculadas} liquidación${r.recalculadas === 1 ? '' : 'es'} abierta${r.recalculadas === 1 ? '' : 's'} recalculada${r.recalculadas === 1 ? '' : 's'}`, 4000); after && after();
      } catch (er) { toast(er.message, 4500); }
    };
  }
  /** Cambio rápido del mínimo (botones − y +): mismo flujo, siempre desde hoy. */
  async function cambioRapido(c, z, sedeNombre, min, after) {
    const h = vigenteHoy(c, z.id) || {};
    const pv = await api('POST', `/api/admin/liq/zonas/${z.id}/vigencias/preview`, { paqueteo_minimo: min, tarifa_estandar: h.tarifa_estandar ?? null, tarifa_prioritario: h.tarifa_prioritario ?? null, cuando: 'desde_hoy' });
    const ok = await ask({ tone: 'warn', title: `¿Cambiar el mínimo de ${z.nombre} a ${min}?`, message: `Sede: ${sedeNombre}. Desde hoy. ${textoPrevia(pv)}`, confirmText: 'Sí, cambiar' });
    if (!ok) return false;
    const r = await api('POST', `/api/admin/liq/zonas/${z.id}/vigencias`, { paqueteo_minimo: min, tarifa_estandar: h.tarifa_estandar ?? null, tarifa_prioritario: h.tarifa_prioritario ?? null, cuando: 'desde_hoy' });
    after && after(); return r;
  }

  // ---------- Tarifas (de la sede) ----------
  function cfgTarifas(c, sd, box) {
    const TK = Object.keys(c.tarifa_txt), hoy = A.meta().hoy.date;
    const ICON = { EXTRA_ESTANDAR: 'package', EXTRA_PRIORITARIO: 'clock', VEREDA: 'map-pin', EXTERNO_RUTA: 'motorbike', EXTERNO_PRIORITARIO: 'banknote' };
    const vig = (c.tarifas_vigentes || {})[sd.id] || {};
    box.innerHTML = `<div class="cfgh"><h2>Tarifas de ${esc(sd.nombre)}</h2><p>Lo que se paga por cada paquete extra, vereda o apoyo externo. Cada sede tiene sus propias tarifas. Un cambio rige desde la fecha que elijas: las liquidaciones aprobadas nunca cambian.</p></div>
      <div class="tgrid">${TK.map(k => { const hist = c.tarifas.filter(t => t.codigo === k && t.sede_id === sd.id); const desde = (hist.find(t => t.vigente_desde <= hoy) || {}).vigente_desde; const futura = hist.find(t => t.vigente_desde > hoy); return `
        <article class="tcard"><span class="ti">${I(ICON[k], 'ic-lg')}</span><h3>${esc(c.tarifa_txt[k])}</h3><div class="tv">${pesos(vig[c.tarifa_key[k]])}</div>
          <small class="muted">${desde ? 'Desde el ' + fF(desde) : 'Sin tarifa en esta sede'}</small>${futura ? `<div class="pill p-warn" style="margin-top:var(--s2)">${pesos(futura.valor)} desde el ${fF(futura.vigente_desde)}</div>` : ''}
          <button class="btn sm sec" data-tk="${k}">Cambiar</button>
          ${hist.length > 1 ? `<details><summary class="small">Historial (${hist.length})</summary><ul class="list small">${hist.map(t => `<li><span>${pesos(t.valor)}</span><span class="muted">${fF(t.vigente_desde)}${t.autor ? ', ' + esc(t.autor.split(' ')[0]) : ''}</span></li>`).join('')}</ul></details>` : ''}
        </article>`; }).join('')}</div>`;
    const itemsBox = document.createElement('div'); box.appendChild(itemsBox); cfgItems(c, sd, itemsBox);
    box.querySelectorAll('[data-tk]').forEach(bt => bt.onclick = () => {
      const k = bt.dataset.tk, actual = vig[c.tarifa_key[k]];
      const b = modal(`<h2>${I(ICON[k], 'ic-lg')} ${esc(c.tarifa_txt[k])}</h2><p class="muted small" style="margin-top:calc(-1 * var(--s2))">Sede: <b>${esc(sd.nombre)}</b></p><form id="tfm"><div class="fgrid">
        <label class="f"><span>Valor actual</span><input type="text" value="${pesos(actual)}" disabled></label>
        <label class="f"><span>Nuevo valor</span><input type="text" inputmode="numeric" name="valor" required autofocus></label>
        <label class="f"><span>Rige desde</span><input type="date" name="vigente_desde" value="${hoy}" required></label></div>
        <p class="small muted">Las liquidaciones abiertas de esta sede desde esa fecha se recalculan con el nuevo valor. Las aprobadas no cambian.</p>
        <div class="actions"><button type="button" class="btn sec" id="tc">Cancelar</button><button class="btn">Revisar cambio</button></div></form>`);
      const v = b.querySelector('[name=valor]'); v.oninput = () => { const n = parseNum(v.value); if (!isNaN(n) && n >= 1000) v.value = miles(n); };
      b.querySelector('#tc').onclick = closeModal;
      b.querySelector('#tfm').onsubmit = async e => {
        e.preventDefault(); const val = parseNum(v.value), desde = e.target.vigente_desde.value;
        if (isNaN(val)) return toast('Escribe un valor válido');
        // Antes de guardar: sede, valor anterior, valor nuevo y fecha
        const ok = await ask({ tone: 'warn', title: `¿Cambiar ${c.tarifa_txt[k]} en ${sd.nombre}?`,
          message: `Sede: ${sd.nombre}. Valor anterior: ${pesos(actual)}. Valor nuevo: ${pesos(val)}. Rige desde: ${fF(desde)}.`, confirmText: 'Sí, guardar tarifa' });
        if (!ok) return;
        try { const r = await api('POST', '/api/admin/liq/tarifas', { sede_id: sd.id, codigo: k, valor: val, vigente_desde: desde }); closeModal(); toast(`Tarifa guardada${r.recalculadas ? `, ${r.recalculadas} recalculadas` : ''}`, 3500); S.cfgTab = 'tarifas'; config(); } catch (er) { toast(er.message); }
      };
    });
  }

  // ---------- Ítems de servicio: los crea la sede con su nombre y precio; el mensajero los escoge ----------
  const FORMA_TXT = { EXTRA_SOBRE_TOPE: 'Por paquete extra sobre el tope', TODOS_PAQUETES: 'Por todos los paquetes', FIJA_JORNADA: 'Valor fijo por jornada' };
  const formaSelect = (val, disabled) => `<select name="forma" ${disabled ? 'disabled' : ''}>${Object.entries(FORMA_TXT).map(([k, t]) => `<option value="${k}" ${k === val ? 'selected' : ''}>${t}</option>`).join('')}</select>`;
  const recargaItems = async () => { await loadCfg(true); S.cfgTab = 'tarifas'; config(); };
  function cfgItems(c, sd, box) {
    const items = (c.conceptos || []).filter(x => x.sede_id === sd.id);
    box.innerHTML = `<div class="cfgh" style="margin-top:var(--s5)"><h2>Ítems de servicio de ${esc(sd.nombre)}</h2>
      <p>Tarifas que crea la sede con su nombre y su precio. El mensajero las escoge a mano y escribe cuántos hizo. Ningún ítem se aplica solo por el día. Un ítem usado no se borra: se desactiva.</p></div>
      <div class="actions"><button class="btn" id="itNew">Nuevo ítem</button></div>
      ${items.length ? `<div class="tgrid">${items.map(x => `<article class="tcard ${x.active ? '' : 'off'}"><h3>${esc(x.nombre)}</h3>
        <div class="tv">${x.precio != null ? pesos(x.precio) : 'Sin precio'}</div>
        <small class="muted">${FORMA_TXT[x.forma]} · ${x.usos} uso(s)${x.active ? '' : ' · Desactivado'}</small>
        <div class="actions"><button class="btn sm sec" data-itp="${x.id}">Cambiar precio</button><button class="btn sm sec" data-ite="${x.id}">Editar</button><button class="btn sm sec" data-itv="${x.id}">${x.active ? 'Desactivar' : 'Activar'}</button></div>
        ${(x.historial || []).length > 1 ? `<details><summary class="small">Historial de precios (${x.historial.length})</summary><ul class="list small">${x.historial.map(h => `<li><span>${pesos(h.valor)}</span><span class="muted">${fF(h.vigente_desde)}${h.autor ? ' · ' + esc(h.autor) : ''}${h.motivo ? ' · ' + esc(h.motivo) : ''}</span></li>`).join('')}</ul></details>` : ''}
      </article>`).join('')}</div>` : '<p class="muted small">Esta sede aún no tiene ítems de servicio.</p>'}`;

    box.querySelector('#itNew').onclick = () => {
      const hoy = A.meta().hoy.date;
      const b = modal(`<h2>Nuevo ítem de servicio</h2><p class="muted small" style="margin-top:calc(-1 * var(--s2))">Sede: <b>${esc(sd.nombre)}</b></p><form id="itf"><div class="fgrid">
        <label class="f"><span>Nombre</span><input type="text" name="nombre" maxlength="60" required autofocus></label>
        <label class="f"><span>Forma de pago</span>${formaSelect('TODOS_PAQUETES', false)}</label>
        <label class="f"><span>Precio</span><input type="text" inputmode="numeric" name="precio" required></label>
        <label class="f"><span>Rige desde</span><input type="date" name="vigente_desde" value="${hoy}" required></label></div>
        <div class="actions"><button type="button" class="btn sec" id="itc">Cancelar</button><button class="btn">Revisar</button></div></form>`);
      const pr = b.querySelector('[name=precio]'); pr.oninput = () => { const n = parseNum(pr.value); if (!isNaN(n) && n >= 1000) pr.value = miles(n); };
      b.querySelector('#itc').onclick = closeModal;
      b.querySelector('#itf').onsubmit = async e => {
        e.preventDefault();
        const f = e.target, nombre = f.nombre.value.trim(), precio = parseNum(f.precio.value), forma = f.forma.value, desde = f.vigente_desde.value;
        if (!nombre) return toast('Escribe el nombre del ítem');
        if (isNaN(precio) || precio < 1) return toast('Escribe un precio mayor que 0');
        const ok = await ask({ tone: 'warn', title: `¿Crear el ítem "${nombre}"?`,
          message: `Sede: ${sd.nombre}. Forma: ${FORMA_TXT[forma]}. Precio: ${pesos(precio)}. Rige desde: ${fF(desde)}.`, confirmText: 'Sí, crear' });
        if (!ok) return;
        try { await api('POST', '/api/admin/liq/conceptos', { sede_id: sd.id, nombre, forma, precio, vigente_desde: desde }); closeModal(); toast('Ítem creado'); await recargaItems(); }
        catch (er) { toast(er.message); }
      };
    };

    box.querySelectorAll('[data-itp]').forEach(bt => bt.onclick = () => {
      const x = items.find(i => i.id === Number(bt.dataset.itp)), hoy = A.meta().hoy.date;
      const b = modal(`<h2>Cambiar precio: ${esc(x.nombre)}</h2><p class="muted small" style="margin-top:calc(-1 * var(--s2))">Sede: <b>${esc(sd.nombre)}</b>. Precio actual: <b>${x.precio != null ? pesos(x.precio) : 'sin precio'}</b></p>
        <form id="itpf"><div class="fgrid">
        <label class="f"><span>Nuevo precio</span><input type="text" inputmode="numeric" name="valor" required autofocus></label>
        <label class="f"><span>Rige</span><select name="cuando"><option value="desde_hoy">Desde hoy en adelante</option><option value="desde_fecha">Desde una fecha futura</option></select></label>
        <label class="f"><span>Fecha (solo si es futura)</span><input type="date" name="fecha" value="${sumaDias(hoy, 1)}"></label>
        <label class="f"><span>Motivo (opcional)</span><input type="text" name="motivo" maxlength="200"></label></div>
        <p class="small muted">Las liquidaciones abiertas que usan este ítem desde esa fecha toman el precio nuevo. Las aprobadas no cambian.</p>
        <div class="actions"><button type="button" class="btn sec" id="itpc">Cancelar</button><button class="btn">Revisar cambio</button></div></form>`);
      const v = b.querySelector('[name=valor]'); v.oninput = () => { const n = parseNum(v.value); if (!isNaN(n) && n >= 1000) v.value = miles(n); };
      b.querySelector('#itpc').onclick = closeModal;
      b.querySelector('#itpf').onsubmit = async e => {
        e.preventDefault();
        const f = e.target, val = parseNum(f.valor.value), cuando = f.cuando.value, fecha = f.fecha.value, motivo = f.motivo.value.trim();
        if (isNaN(val) || val < 1) return toast('Escribe un precio mayor que 0');
        if (cuando === 'desde_fecha' && fecha <= hoy) return toast('La fecha futura debe ser posterior a hoy');
        const rige = cuando === 'desde_hoy' ? 'desde hoy' : 'desde ' + fF(fecha);
        const ok = await ask({ tone: 'warn', title: `¿Cambiar el precio de "${x.nombre}"?`,
          message: `Sede: ${sd.nombre}. Precio anterior: ${x.precio != null ? pesos(x.precio) : 'sin precio'}. Precio nuevo: ${pesos(val)}. Rige ${rige}.`, confirmText: 'Sí, cambiar precio' });
        if (!ok) return;
        try {
          const r = await api('POST', `/api/admin/liq/conceptos/${x.id}/precio`, { valor: val, cuando, fecha: cuando === 'desde_fecha' ? fecha : undefined, motivo });
          closeModal(); toast(`Precio guardado${r.recalculadas ? `, ${r.recalculadas} liquidaciones recalculadas` : ''}`); await recargaItems();
        } catch (er) { toast(er.message); }
      };
    });

    box.querySelectorAll('[data-ite]').forEach(bt => bt.onclick = () => {
      const x = items.find(i => i.id === Number(bt.dataset.ite));
      const b = modal(`<h2>Editar ítem</h2><form id="iteF"><div class="fgrid">
        <label class="f"><span>Nombre</span><input type="text" name="nombre" maxlength="60" required value="${esc(x.nombre)}"></label>
        <label class="f"><span>Forma de pago</span>${formaSelect(x.forma, x.usos > 0)}</label></div>
        ${x.usos > 0 ? '<p class="small muted">Este ítem ya se usó: su forma de pago no se cambia. Si necesitas otra, desactívalo y crea uno nuevo.</p>' : ''}
        <div class="actions"><button type="button" class="btn sec" id="itec">Cancelar</button><button class="btn">Guardar</button></div></form>`);
      b.querySelector('#itec').onclick = closeModal;
      b.querySelector('#iteF').onsubmit = async e => {
        e.preventDefault();
        const f = e.target, nombre = f.nombre.value.trim(), forma = f.forma.value, body = { nombre };
        if (!nombre) return toast('Escribe el nombre del ítem');
        if (forma !== x.forma && x.usos === 0) body.forma = forma;
        try { await api('PUT', `/api/admin/liq/conceptos/${x.id}`, body); closeModal(); toast('Ítem guardado'); await recargaItems(); }
        catch (er) { toast(er.message); }
      };
    });

    box.querySelectorAll('[data-itv]').forEach(bt => bt.onclick = async () => {
      const x = items.find(i => i.id === Number(bt.dataset.itv));
      const activar = !x.active;
      const ok = await ask({ tone: activar ? 'info' : 'warn', title: `¿${activar ? 'Activar' : 'Desactivar'} "${x.nombre}"?`,
        message: activar ? 'Volverá a aparecer para los mensajeros de esta sede.' : 'Los mensajeros ya no lo podrán escoger. Las liquidaciones que lo tienen guardado no cambian.', confirmText: activar ? 'Sí, activar' : 'Sí, desactivar' });
      if (!ok) return;
      try { await api('PUT', `/api/admin/liq/conceptos/${x.id}`, { active: activar }); toast(activar ? 'Ítem activado' : 'Ítem desactivado'); await recargaItems(); }
      catch (er) { toast(er.message); }
    });
  }

  // ---------- Operadores (nombre común; qué usa y cobra cada sede) ----------
  function cfgOps(c, sd, box) {
    const sup = A.meta().usuario.super_admin, ops = (c.operadores_sede || {})[sd.id] || [];
    const sw = (o, k, t) => `<label class="tog"><input type="checkbox" data-sop="${o.id}" data-k="${k}" ${o[k] ? 'checked' : ''}><span>${t}</span></label>`;
    box.innerHTML = `<div class="cfgh"><h2>Operadores de ${esc(sd.nombre)}</h2><p>Las empresas para las que se entregan paquetes. El nombre y el código son los mismos en todas las sedes, así cuadran los Excel. Cada sede escoge los suyos y decide si cobra dinero, si lleva devueltos/dobles/dejados y si tiene veredas.</p></div>
      <div class="ogrid">${ops.map(o => `<article class="ocard ${o.active && o.activo ? '' : 'off'}"><header><h3>${esc(o.nombre)}</h3><code>${esc(o.codigo)}</code></header>
        <div class="optog">${sw(o, 'activo', 'Usa este operador')}${sw(o, 'maneja_recaudo', 'Cobra dinero')}${sw(o, 'maneja_desglose', 'Devueltos / dobles / oficina')}${sw(o, 'maneja_veredas', 'Veredas')}</div>
        ${o.active ? '' : '<span class="pill p-na">Inactivo en toda la empresa</span>'}${sup ? `<button class="btn sm sec" data-opx="${o.id}">Editar nombre y código</button>` : ''}</article>`).join('')}
        ${sup ? '<button class="ocard add" id="opNew">Nuevo operador</button>' : ''}</div>`;
    box.querySelectorAll('[data-sop]').forEach(cb => cb.onchange = async () => {
      const oid = Number(cb.dataset.sop), k = cb.dataset.k, cur = ops.find(o => o.id === oid), body = { [k]: cb.checked };
      try { await api('PUT', `/api/admin/liq/sedes/${sd.id}/operadores/${oid}`, body); cur[k] = cb.checked; cur.activo = cur.activo || false; toast('Guardado para ' + sd.nombre); config(); } catch (e) { cb.checked = !cb.checked; toast(e.message); }
    });
    box.querySelectorAll('[data-opx]').forEach(bt => bt.onclick = () => editOp(c.operadores.find(o => String(o.id) === bt.dataset.opx)));
    if ($('opNew')) $('opNew').onclick = () => editOp(null);
  }
  function editOp(o) {
    const isNew = !o; o = o || { maneja_recaudo: true, maneja_desglose: true, maneja_veredas: false, active: true, orden: 9 };
    const ck = (k, t, h) => `<label class="frow" style="border:var(--bw) solid var(--line);border-radius:var(--r-field);padding:var(--s2) var(--s3);margin-bottom:var(--s2)"><span><b>${t}</b><small>${h}</small></span><span class="sw"><input type="checkbox" name="${k}" ${o[k] ? 'checked' : ''}><i></i></span></label>`;
    const b = modal(`<h2>${isNew ? 'Nuevo operador' : esc(o.nombre)}</h2><form id="of"><div class="fgrid">
      <label class="f"><span>Nombre</span><input type="text" name="nombre" required maxlength="60" value="${esc(o.nombre || '')}"></label>
      <label class="f"><span>Código (para el Excel)</span><input type="text" name="codigo" required maxlength="30" value="${esc(o.codigo || '')}" style="text-transform:uppercase"></label>
      <label class="f"><span>Orden</span><input type="number" name="orden" value="${o.orden}"></label></div>
      ${isNew ? '' : ck('active', 'Activo', 'Si se apaga, deja de pedirse en todas las sedes')}
      <div class="actions"><button type="button" class="btn sec" id="oc">Cancelar</button><button class="btn">Guardar</button></div></form>`);
    b.querySelector('#oc').onclick = closeModal;
    b.querySelector('#of').onsubmit = async e => {
      e.preventDefault(); const f = e.target;
      const body = { codigo: f.codigo.value, nombre: f.nombre.value, orden: Number(f.orden.value) || 0, active: isNew ? true : f.active.checked };
      try { await api(isNew ? 'POST' : 'PUT', '/api/admin/liq/operadores' + (isNew ? '' : '/' + o.id), body); closeModal(); toast('Operador guardado'); S.cfgTab = 'ops'; config(); } catch (er) { toast(er.message); }
    };
  }

  // ---------- Horario (de la sede) ----------
  function cfgHora(c, sd, box) {
    box.innerHTML = `<div class="cfgh"><h2>Hora de corte de ${esc(sd.nombre)}</h2><p>Si un mensajero de esta sede envía la liquidación después de esta hora, queda marcada como <b>tarde</b> (sale en la hoja, en el informe y en el seguimiento). Cada sede tiene la suya.</p></div>
      <div class="card hcard"><div class="hbig"><input type="time" id="hc" value="${sd.hora_corte}"><span>Hoy: enviadas después de las <b id="hcTxt">${h12(sd.hora_corte)}</b> son tarde.</span></div></div>`;
    $('hc').onchange = async e => {
      const nueva = e.target.value, antes = sd.hora_corte;
      const ok = await ask({ tone: 'warn', title: `¿Cambiar la hora de corte de ${sd.nombre}?`, message: `Sede: ${sd.nombre}. Cambia de ${h12(antes)} a ${h12(nueva)}; solo afecta a esta sede.`, confirmText: 'Sí, cambiar' });
      if (!ok) { e.target.value = antes; return; }
      try { await api('PUT', `/api/admin/liq/sedes/${sd.id}/hora-corte`, { hora_corte: nueva }); sd.hora_corte = nueva; $('hcTxt').textContent = h12(nueva); toast('Hora de corte guardada'); } catch (er) { e.target.value = antes; toast(er.message); }
    };
  }

  // Cerrar menús al hacer clic fuera; avisar si se sale con cambios sin guardar
  document.addEventListener('click', e => { if (!e.target.closest('.menu-wrap')) document.querySelectorAll('.menu').forEach(m => m.classList.add('hidden')); });
  window.addEventListener('beforeunload', e => { if (G.pend.size || FORM.dirty) { e.preventDefault(); e.returnValue = ''; } });
  window.LIQ_ADMIN = { render };
})();
