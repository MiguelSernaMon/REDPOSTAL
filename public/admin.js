/* Panel administrativo (JS sin dependencias). */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const main = $('main');
  let META = null, TAB = 'resumen', refreshTimer = null, SEDE = '';
  const LIQ_TABS = ['liq-hoja', 'liq-historial', 'liq-informe', 'liq-seguimiento', 'liq-config'];
  const TABS = ['resumen', 'alertas', 'inspecciones', 'hallazgos', ...LIQ_TABS, 'mensajeros', 'motos', 'sedes', 'admins', 'ajustes'];
  // Las consultas de datos llevan la sede elegida en el selector
  const SIN_SEDE = /\/api\/admin\/(meta|sedes|admins|ajustes|liq)/;
  const withSede = url => (!SEDE || SIN_SEDE.test(url) ? url : url + (url.includes('?') ? '&' : '?') + 'sede_id=' + SEDE);
  const sedeName = id => (META.sedes.find(x => String(x.id) === String(id)) || {}).nombre || '';
  const multiSede = () => !SEDE && META.sedes.length > 1;
  const RANGE = { from: '', to: '' };
  const DIAS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
  const I = (n, cls) => (window.RP_ICONS ? window.RP_ICONS.svg(n, cls) : '');

  // ---------- utilidades ----------
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const h12 = t => { if (!t) return ''; const [h, m] = t.split(':'); return `${(+h % 12) || 12}:${m} ${+h < 12 ? 'a.m.' : 'p.m.'}`; };
  const MES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  const fF = f => { if (!f) return '—'; const [y, m, d] = String(f).slice(0, 10).split('-'); return `${+d} ${MES[m - 1]} ${y}`; };
  const fShort = f => { const [, m, d] = f.split('-'); return `${+d}/${+m}`; };
  const addDays = (s, n) => { const d = new Date(s + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const pill = r => `<span class="pill ${r === 'Apto' ? 'p-ok' : r === 'No Apto' ? 'p-bad' : r ? 'p-warn' : 'p-na'}">${esc(r || '—')}</span>`;
  const pct = v => v == null ? '—' : `${v}%`;
  const wa = tel => { const d = String(tel || '').replace(/\D/g, ''); return d.length === 10 ? `https://wa.me/57${d}` : d.length > 10 ? `https://wa.me/${d}` : null; };
  function toast(msg, ms = 3000) {
    const prev = [...document.querySelectorAll('.toast')];
    if (prev.length > 2) prev[0].remove();
    const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg;
    t.style.bottom = (90 + document.querySelectorAll('.toast').length * 52) + 'px';
    document.body.appendChild(t);
    setTimeout(() => t.remove(), ms);
  }
  async function api(method, url, body) {
    if (method === 'GET') url = withSede(url);
    const r = await fetch(url, { method, credentials: 'same-origin', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    if (r.status === 401) { location.replace('/login'); throw new Error('Sesión expirada'); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `Error ${r.status}`);
    return j;
  }
  const qs = o => Object.entries(o).filter(([, v]) => v !== '' && v != null).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
  function modal(html, wide) {
    $('mbody').innerHTML = html; $('modal').classList.remove('hidden');
    document.querySelector('.mbox').classList.toggle('wide', !!wide);
    $('modal').scrollTop = 0;
    return $('mbody');
  }
  const printDoc = params => window.open('/imprimir?' + qs({ ...params, sede_id: SEDE }), '_blank', 'noopener');
  const initials = n => String(n || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase();
  // Fotos: se comprimen en el navegador y se suben a /api/fotos
  const fotoUrl = id => '/api/fotos/' + id;
  const thumbUrl = id => '/api/fotos/' + id + '?t=1'; // miniatura WebP de 360 px
  const avatar = (u, cls = '') => u && u.foto_id
    ? `<img class="av ${cls}" src="${thumbUrl(u.foto_id)}" alt="" loading="lazy">`
    : `<span class="av ${cls}">${esc(initials((u && (u.full_name || u.nombre)) || '?'))}</span>`;
  function compressImg(file, max = 1280, quality = 0.7) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file), img = new Image();
      img.onload = () => {
        const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
        const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
        c.toBlob(b => b ? resolve(b) : reject(new Error('No se pudo procesar la foto')), 'image/jpeg', quality);
      };
      img.onerror = () => reject(new Error('El archivo no es una imagen válida'));
      img.src = url;
    });
  }
  async function uploadPhoto(file, tipo) {
    const blob = await compressImg(file);
    const r = await fetch('/api/fotos?tipo=' + tipo, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'image/jpeg' }, body: blob });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'No se pudo subir la foto');
    return j.id;
  }
  /** Campo de foto dentro de un formulario: <input hidden name> + vista previa. */
  const photoField = (name, current, label, icon = 'camera') => `<div class="pfield" data-pfield="${name}">
      <input type="hidden" name="${name}" value="${current || ''}">
      <label class="pprev">${current ? `<img src="${thumbUrl(current)}" alt="">` : `<span>${icon}</span>`}<input type="file" accept="image/*" class="hfile"></label>
      <div><b>${label}</b><div class="small muted">Toca la imagen para tomar o elegir una foto</div>
      <button type="button" class="btn sm sec pclear" ${current ? '' : 'hidden'}>Quitar foto</button></div></div>`;
  function bindPhotoFields(root, tipo) {
    root.querySelectorAll('[data-pfield]').forEach(box => {
      const hidden = box.querySelector('input[type=hidden]'), prev = box.querySelector('.pprev'), clear = box.querySelector('.pclear');
      box.querySelector('input[type=file]').onchange = async e => {
        const file = e.target.files && e.target.files[0]; e.target.value = '';
        if (!file) return;
        prev.classList.add('busy');
        try {
          const fid = await uploadPhoto(file, tipo);
          hidden.value = fid; prev.querySelector('img, span').outerHTML = `<img src="${thumbUrl(fid)}" alt="">`; clear.hidden = false;
        } catch (er) { toast(er.message, 4000); }
        prev.classList.remove('busy');
      };
      clear.onclick = () => { hidden.value = ''; prev.querySelector('img, span').outerHTML = '<span>' + I('camera', 'ic-lg') + '</span>'; clear.hidden = true; };
    });
  }
  const fotoVal = v => (v ? Number(v) : null);
  const thumbs = ids => ids.filter(Boolean).map(([fid, cap]) => `<a class="thumb" href="${fotoUrl(fid)}" target="_blank" rel="noopener"><img src="${thumbUrl(fid)}" alt="" loading="lazy"><span>${esc(cap)}</span></a>`).join('');
  const plate = p => { const v = String(p || '').toUpperCase(); return v ? `<div class="plate" title="Placa ${esc(v)}"><b>${esc(v.slice(0, 3))}</b><b>${esc(v.slice(3))}</b><small>COLOMBIA</small></div>` : '<div class="plate none">SIN<br>PLACA</div>'; };
  function closeModal() { $('modal').classList.add('hidden'); $('mbody').innerHTML = ''; }
  $('mx').onclick = closeModal;
  $('modal').addEventListener('click', e => { if (e.target.id === 'modal') closeModal(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(); });
  const ask = o => new Promise(res => uiDialog(o, res));
  const formData = f => Object.fromEntries(new FormData(f).entries());

  function rangeBar(extra = '') {
    return `<div class="bar">
      <label class="f"><span>Desde</span><input type="date" id="rFrom" value="${RANGE.from}"></label>
      <label class="f"><span>Hasta</span><input type="date" id="rTo" value="${RANGE.to}"></label>
      <div class="chips" style="align-self:center">
        <button class="chip" data-p="0">Hoy</button><button class="chip" data-p="6">7 días</button>
        <button class="chip" data-p="29">30 días</button><button class="chip" data-p="m">Este mes</button>
      </div>${extra}<span class="grow"></span></div>`;
  }
  function bindRange(reload) {
    const apply = () => { RANGE.from = $('rFrom').value; RANGE.to = $('rTo').value; reload(); };
    $('rFrom').onchange = apply; $('rTo').onchange = apply;
    main.querySelectorAll('[data-p]').forEach(b => b.onclick = () => {
      const t = META.hoy.date, p = b.dataset.p;
      RANGE.to = t; RANGE.from = p === 'm' ? t.slice(0, 8) + '01' : addDays(t, -Number(p));
      $('rFrom').value = RANGE.from; $('rTo').value = RANGE.to; reload();
    });
  }

  // ---------- navegación ----------
  ['tabs', 'tabsLiq'].forEach(nav => $(nav).addEventListener('click', e => {
    const b = e.target.closest('button[data-t]'); if (!b) return;
    go(b.dataset.t);
  }));
  // Interruptor de módulo: Inspección / Liquidación son dos mundos aparte, cada uno con su menú
  const LAST = { insp: 'resumen', liq: 'liq-hoja' };
  try { LAST.liq = LIQ_TABS.includes(localStorage.getItem('liq_tab')) ? localStorage.getItem('liq_tab') : 'liq-hoja'; } catch (e) { }
  $('modsw').addEventListener('click', e => {
    const b = e.target.closest('button[data-mod]'); if (!b) return;
    go(LAST[b.dataset.mod]);
  });
  function setModule(mod) {
    document.body.classList.toggle('mod-liq', mod === 'liq');
    $('modsw').querySelectorAll('button').forEach(b => { const on = b.dataset.mod === mod; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); });
    $('tabs').classList.toggle('hidden', mod === 'liq'); $('tabsLiq').classList.toggle('hidden', mod !== 'liq');
    $('appTitle').textContent = mod === 'liq' ? 'Liquidación diaria' : 'Inspección Preoperacional';
    const list = META ? META.sedes.filter(x => x.active) : [];
    $('sedeSel').classList.toggle('hidden', mod === 'liq' || (list.length < 2 && !(META && META.usuario.super_admin)));
    document.title = (mod === 'liq' ? 'Liquidación' : 'Inspección') + ', Administración';
  }
  function go(t) {
    const mod = t.startsWith('liq-') ? 'liq' : 'insp';
    TAB = t; location.hash = t; LAST[mod] = t;
    if (mod === 'liq') { try { localStorage.setItem('liq_tab', t); } catch (e) { } }
    setModule(mod);
    document.querySelectorAll('#tabs button, #tabsLiq button').forEach(b => b.classList.toggle('on', b.dataset.t === t));
    clearInterval(refreshTimer);
    main.classList.toggle('wide', mod === 'liq');
    main.innerHTML = '<p class="muted">Cargando…</p>';
    const fn = mod === 'liq' ? () => liquidacion(t.slice(4)) : ({ resumen, alertas, inspecciones, hallazgos, mensajeros, motos, sedes, admins, ajustes })[t];
    fn().catch(err => { main.innerHTML = `<div class="banner b-bad">${esc(err.message)}</div>`; });
  }
  // ---------- Liquidación: módulo aparte, se carga al abrir la pestaña ----------
  let liqScript = null;
  function liquidacion(view) {
    if (!liqScript) liqScript = new Promise((res, rej) => {
      const sc = document.createElement('script'); sc.src = '/liq-admin.js?v=13';
      sc.onload = res; sc.onerror = () => { liqScript = null; rej(new Error('No se pudo cargar el módulo de liquidación')); };
      document.body.appendChild(sc);
    });
    return liqScript.then(() => window.LIQ_ADMIN.render(view));
  }
  window.ADM = {
    api, esc, h12, fF, addDays, qs, toast, modal, closeModal, ask, formData, avatar, thumbUrl, fotoUrl, thumbs, printDoc, sedeName, multiSede, uploadPhoto,
    main: () => main, meta: () => META, sede: () => SEDE, tab: () => TAB, go: t => go(t), compressImg,
    setTimer: (fn, ms) => { clearInterval(refreshTimer); refreshTimer = setInterval(fn, ms); },
  };
  $('outBtn').onclick = async () => { await api('POST', '/api/logout', {}); location.replace('/login'); };

  // =====================================================================
  // RESUMEN
  // =====================================================================
  let DASH_RELOAD = null;
  const cop = n => { const v = Math.round(Number(n) || 0); return (v < 0 ? '−$' : '$') + Math.abs(v).toLocaleString('es-CO'); };
  const plural = (n, uno, muchos) => n === 1 ? uno : muchos;
  async function resumen() {
    main.innerHTML = '<div id="dash"><p class="muted">Cargando…</p></div>';
    const load = async () => {
      try {
        const d = await api('GET', '/api/admin/dashboard?' + qs(RANGE));
        renderDash(d);
      } catch (e) {
        const box = document.getElementById('dash'); if (!box) return;
        // Un error nunca se presenta como "Todo al día"
        box.innerHTML = `<div class="banner b-bad">${I('circle-alert')}<span>No se pudo cargar el resumen. Revisa la conexión e intenta de nuevo.</span><button class="btn sm sec" id="reint" type="button">Reintentar</button></div>`;
        $('reint').onclick = load;
      }
    };
    DASH_RELOAD = load;
    await load();
    refreshTimer = setInterval(() => { if (!document.hidden && TAB === 'resumen' && $('modal').classList.contains('hidden')) load().catch(() => {}); }, 120000);
  }

  async function printDayDialog() {
    const f = await ask({ tone: 'info', icon: 'printer', title: 'Reporte general del día',
      message: 'Elige el día que quieres imprimir.', input: { label: 'Fecha', type: 'date', value: META.hoy.date },
      validate: v => !/^\d{4}-\d{2}-\d{2}$/.test(v) ? 'Elige una fecha' : v > META.hoy.date ? 'No puede ser una fecha futura' : '',
      confirmText: 'Imprimir' });
    if (f) printDoc({ tipo: 'dia', fecha: f });
  }

  function renderDash(d) {
    const h = d.hoy, A = h.acciones || { tardias: [], no_aptas: [], liq_por_revisar: 0 }, C = d.comparativos, k = d.kpis;
    const vencidos = h.pendientes.filter(p => p.vencido), plazo = h.pendientes.filter(p => !p.vencido);

    // ---- Bloque 1: ¿qué necesito hacer hoy? Solo lo que tiene 1 o más, del más urgente al menos urgente
    const acc = [];
    if (vencidos.length) acc.push({ key: 'pend', tone: 'bad', n: vencidos.length, txt: plural(vencidos.length, 'mensajero sin diligenciar', 'mensajeros sin diligenciar'),
      lista: vencidos.map(p => `<li><span><button class="linkbtn" type="button" data-pend="${p.id}">${esc(p.nombre)}</button> <span class="muted small">${esc(p.placa || '')}${multiSede() && p.sede ? ', ' + esc(p.sede) : ''}</span></span>
        <span class="acc-acts">${p.telefono ? `<a class="btn sm sec" href="tel:${esc(p.telefono)}" aria-label="Llamar a ${esc(p.nombre)}">${I('phone')} Llamar</a>` : '<span class="muted small">Sin teléfono</span>'}
        ${p.telefono && wa(p.telefono) ? `<a class="btn sm sec" target="_blank" rel="noopener" href="${wa(p.telefono)}" aria-label="WhatsApp a ${esc(p.nombre)}">WhatsApp</a>` : ''}</span></li>`).join('') });
    if (A.tardias.length) acc.push({ key: 'tard', tone: 'warn', n: A.tardias.length, txt: plural(A.tardias.length, 'inspección tardía sin revisar', 'inspecciones tardías sin revisar'),
      lista: A.tardias.map(t => `<li><span><button class="linkbtn" type="button" data-ins="${t.id}">${esc(t.full_name)}</button> <span class="muted small">${esc(t.placa || '')} · ${h12(t.hora_local)}</span></span>
        <span class="acc-acts"><button class="btn sm sec" type="button" data-rev="${t.id}">Marcar revisada</button></span></li>`).join('') });
    if (A.no_aptas.length) acc.push({ key: 'noapto', tone: 'bad', n: A.no_aptas.length, txt: plural(A.no_aptas.length, 'moto no apta sin cerrar', 'motos no aptas sin cerrar'),
      lista: A.no_aptas.map(x => `<li><span><b>${esc(x.full_name)}</b> <span class="muted small">${esc(x.placa || '')} · ${h12(x.hora_local)}</span></span>
        <span class="acc-acts"><button class="btn sm sec" type="button" data-ins="${x.id}">Ver inspección</button></span></li>`).join('') });
    if (A.liq_por_revisar) acc.push({ key: 'liq', tone: 'warn', n: A.liq_por_revisar, txt: plural(A.liq_por_revisar, 'liquidación por revisar', 'liquidaciones por revisar'),
      lista: `<li><span>La más antigua es del ${fF(A.liq_desde)}.</span><span class="acc-acts"><button class="btn sm" type="button" id="irLiq">Abrir la hoja más antigua</button></span></li>` });
    if (d.hallazgos.vencidos) acc.push({ key: 'hall', tone: 'bad', n: d.hallazgos.vencidos, txt: plural(d.hallazgos.vencidos, 'hallazgo vencido', 'hallazgos vencidos'),
      lista: `<li><span>Sin cerrar y con fecha de compromiso vencida.</span><span class="acc-acts"><button class="btn sm" type="button" id="irHall">Ver hallazgos</button></span></li>` });

    const nolab = h.dia_laboral ? '' : `<p class="small muted">Hoy ${h.festivo ? 'es festivo: ' + esc(h.festivo) : 'no es día laboral'}. No se esperan inspecciones.</p>`;
    const accBar = acc.length
      ? `<div class="acc-bar" role="group" aria-label="Pendientes de hoy">${acc.map(a => `<button type="button" class="acc-btn tone-${a.tone}" data-acc="${a.key}" aria-expanded="false" aria-controls="accLista"><b>${a.n}</b> ${esc(a.txt)}</button>`).join('')}</div><div id="accLista" class="acc-lista hidden"></div>`
      : `<p class="acc-ok">${I('circle-check')}<b>Todo al día</b></p>`;
    const plazoTxt = plazo.length ? `<p class="small muted">${plazo.length} ${plural(plazo.length, 'mensajero tiene', 'mensajeros tienen')} plazo hasta las ${[...new Set(plazo.map(p => h12(p.hora_limite)))].join(' / ')}.</p>` : '';

    // ---- Bloque 2: ¿cómo va la operación?
    const cmp = (c, f) => {
      if (c.sin_dato) return 'Sin dato comparable';
      if (c.parcial) return `El ${c.dia_ref} pasado cerró en ${f(c.ref)}`;
      const diff = c.hoy - c.ref;
      return diff === 0 ? `Igual que el ${c.dia_ref} pasado` : diff > 0 ? `${f(diff)} más que el ${c.dia_ref} pasado` : `${f(-diff)} menos que el ${c.dia_ref} pasado`;
    };
    const P = C.paquetes, E = C.efectivo, CU = C.cumplimiento;
    const cuDiff = CU.sin_dato ? null : Math.round((CU.hoy - CU.ref) * 10) / 10;
    const cuTxt = CU.sin_dato ? 'Sin dato comparable'
      : cuDiff === 0 ? 'Igual que la semana pasada'
      : `${Math.abs(cuDiff)} ${Math.abs(cuDiff) === 1 ? 'punto' : 'puntos'} ${cuDiff > 0 ? 'más' : 'menos'} que la semana pasada`;
    const cuEstado = CU.sin_dato || CU.hoy == null ? '' : CU.hoy >= 95 ? 'ok' : CU.hoy >= 80 ? 'warn' : 'bad';
    const cuEtiq = { ok: 'En meta (95 % o más)', warn: 'Bajo la meta', bad: 'Muy por debajo de la meta' }[cuEstado] || '';
    const fig = (label, valor, nota, tone) => `<div class="fig"><div class="fig-l">${label}</div><div class="fig-v ${tone || ''}">${valor}</div><div class="fig-s small">${nota}</div></div>`;
    const figs = [fig('Paquetes del día', P.hoy, cmp(P, n => String(n)), '')];
    if (C.hay_liquidacion) figs.push(fig('Efectivo a entregar', cop(E.hoy), `Aprobado ${cop(E.aprobado)} · sin aprobar ${cop(E.sin_aprobar)}<br>${cmp(E, cop)}`, ''));
    figs.push(fig('Cumplimiento de diligenciamiento', pct(CU.hoy), `${cuTxt}${cuEtiq ? '. ' + cuEtiq : ''}<br>${CU.parcial ? 'De lunes a ayer, porque hoy sigue abierto.' : 'De lunes a hoy.'}`, cuEstado));

    // ---- Bloque 3: ¿cómo viene la tendencia?
    const ind = (v, l, tone) => `<div class="ind-i ${tone || ''}"><dt>${l}</dt><dd>${v}</dd></div>`;
    const indicadores = [
      ind(`${k.hechos}/${k.esperados}`, 'Diligenciadas sobre esperadas'),
      ind(pct(k.a_tiempo), 'Diligenciadas a tiempo', k.a_tiempo >= 95 ? 'ok' : 'warn'),
      ind(k.faltantes, 'Días-mensajero sin inspección', k.faltantes ? 'bad' : 'ok'),
      ind(k.tardios, 'Inspecciones tardías', k.tardios ? 'warn' : ''),
      ind(`${k.no_aptos} (${pct(k.tasa_no_apto)})`, 'Resultados NO apto', k.no_aptos ? 'bad' : 'ok'),
      ind(d.hallazgos.abiertos + d.hallazgos.en_proceso, `Hallazgos abiertos, ${d.hallazgos.vencidos} vencidos`, d.hallazgos.vencidos ? 'bad' : ''),
      ind(d.documentos.vencidos, `Documentos vencidos, ${d.documentos.por_vencer} por vencer`, d.documentos.vencidos ? 'bad' : d.documentos.por_vencer ? 'warn' : 'ok'),
      ind(d.hallazgos.dias_cierre ?? '—', 'Días promedio de cierre de hallazgos'),
    ].join('');
    const R = d.resultados, tot = k.total_inspecciones || 1;
    const maxF = Math.max(1, ...d.top_fallas.map(f => f.n));

    document.getElementById('dash').innerHTML = `
      <section class="hoy" aria-labelledby="hoyT">
        <h2 id="hoyT" class="sec-t">¿Qué necesito hacer hoy? <span class="muted small">${fF(h.fecha)}, hora ${h12(h.hora)}</span></h2>
        ${nolab}${accBar}${plazoTxt}
      </section>

      <section class="op" aria-labelledby="opT">
        <h2 id="opT" class="sec-t">¿Cómo va la operación?</h2>
        <div class="fig3">${figs.join('')}</div>
      </section>

      <section class="card tend-card" aria-labelledby="tendT">
        <div class="tend-head">
          <h2 id="tendT" class="sec-t">¿Cómo viene la tendencia?</h2>
          ${rangeBar(`<button class="btn sm sec" id="rf" type="button">Actualizar</button><button class="btn sm sec" id="prDay" type="button">Reporte del día</button><button class="btn sm sec" id="prPer" type="button">Reporte del periodo</button>`)}
        </div>
        ${d.serie.length ? window.RP_TEND.grafico(d.serie, { modo: 'pantalla' }) : '<div class="empty">Sin días en el rango.</div>'}
        <h3 class="sec-t">Indicadores del periodo</h3>
        <dl class="ind">${indicadores}</dl>
      </section>

      <div class="grid2">
        <section class="card"><h3>Resultados de inspección (${d.kpis.total_inspecciones})</h3>
          <div class="stack"><div style="width:${R['Apto'] / tot * 100}%;background:var(--ok)"></div><div style="width:${R['Apto con Observaciones'] / tot * 100}%;background:var(--warn)"></div><div style="width:${R['No Apto'] / tot * 100}%;background:var(--bad)"></div></div>
          <div class="legend"><span><i style="background:var(--ok)"></i>Apto ${R['Apto']}</span><span><i style="background:var(--warn)"></i>Con observaciones ${R['Apto con Observaciones']}</span><span><i style="background:var(--bad)"></i>No apto ${R['No Apto']}</span></div>
          <h3 style="margin-top:var(--s4)">Ítems que más fallan</h3>
          ${d.top_fallas.length ? d.top_fallas.map(f => `<div class="hbar"><span>${esc(f.label)}${f.critico ? ' <span class="crit">CRÍTICO</span>' : ''}</span><div class="tr"><div class="fi ${f.critico ? 'bad' : ''}" style="width:${f.n / maxF * 100}%"></div></div><span class="num">${f.n}</span></div>`).join('') : '<p class="muted small">Sin fallas en el periodo.</p>'}
        </section>
        ${d.sedes.length > 1 ? `<section class="card"><h3>Comparativo por sede</h3><div class="tscroll"><table class="t">
          <thead><tr><th>Sede</th><th class="num">Mensajeros</th><th class="num">Esperadas</th><th class="num">Hechas</th><th class="num">Tardías</th><th class="num">No apto</th><th>Cumplimiento</th></tr></thead>
          <tbody>${d.sedes.map(x => `<tr class="click" data-sd="${x.id}"><td><b>${esc(x.nombre)}</b></td><td class="num">${x.mensajeros}</td><td class="num">${x.esperados}</td><td class="num">${x.hechos}</td>
            <td class="num">${x.tardios}</td><td class="num" style="${x.no_aptos ? 'color:var(--bad)' : ''}">${x.no_aptos}</td>
            <td><div class="hbar" style="margin:0;grid-template-columns:1fr 54px"><div class="tr"><div class="fi ${x.cumplimiento != null && x.cumplimiento < 80 ? 'bad' : ''}" style="width:${x.cumplimiento || 0}%"></div></div><b class="num">${pct(x.cumplimiento)}</b></div></td></tr>`).join('')}</tbody></table></div>
          <p class="muted small">Toca una sede para ver solo sus datos.</p></section>` : ''}
      </div>
      <section class="card"><h3>Cumplimiento por mensajero</h3><div class="tscroll"><table class="t">
        <thead><tr><th>Mensajero</th>${multiSede() ? '<th>Sede</th>' : ''}<th>Placa</th><th class="num">Esperadas</th><th class="num">Hechas</th><th class="num">Faltantes</th><th class="num">Tardías</th><th class="num">No apto</th><th class="num">Cumplimiento</th></tr></thead>
        <tbody>${d.ranking.map(r => `<tr class="click" data-pf="${r.id}"><td>${esc(r.nombre)}</td>${multiSede() ? `<td class="small">${esc(r.sede || '')}</td>` : ''}<td>${esc(r.placa || '')}</td><td class="num">${r.esperados}</td><td class="num">${r.hechos}</td>
          <td class="num" style="${r.faltantes ? 'color:var(--bad);font-weight:700' : ''}">${r.faltantes}</td><td class="num" style="${r.tardios ? 'color:var(--warn)' : ''}">${r.tardios}</td>
          <td class="num" style="${r.no_aptos ? 'color:var(--bad)' : ''}">${r.no_aptos}</td><td class="num">${pct(r.cumplimiento)}</td></tr>`).join('') || '<tr><td colspan="8" class="empty">No hay mensajeros activos.</td></tr>'}</tbody></table></div></section>`;

    // ---- Eventos
    bindRange(DASH_RELOAD); $('rf').onclick = DASH_RELOAD;
    $('prPer').onclick = () => printDoc({ tipo: 'periodo', ...RANGE });
    $('prDay').onclick = printDayDialog;
    document.querySelectorAll('#dash .dia-b').forEach(b => b.onclick = () => { RANGE.from = b.dataset.desde; RANGE.to = b.dataset.hasta; go('inspecciones'); });
    document.querySelectorAll('#dash [data-sd]').forEach(tr => tr.onclick = () => setSede(tr.dataset.sd));
    document.querySelectorAll('#dash [data-pf]').forEach(tr => tr.onclick = () => showProfile(Number(tr.dataset.pf)));
    const box = document.getElementById('accLista');
    const mostrar = key => {
      const a = acc.find(x => x.key === key);
      const abrir = box.dataset.k !== key;
      box.dataset.k = abrir ? key : '';
      document.querySelectorAll('[data-acc]').forEach(b => b.setAttribute('aria-expanded', String(abrir && b.dataset.acc === key)));
      if (!abrir) { box.classList.add('hidden'); box.innerHTML = ''; return; }
      box.classList.remove('hidden');
      box.innerHTML = `<ul class="list acc-ul">${a.lista}</ul>`;
      box.querySelectorAll('[data-pend]').forEach(el => el.onclick = () => showProfile(Number(el.dataset.pend)));
      box.querySelectorAll('[data-ins]').forEach(el => el.onclick = () => showInspection(Number(el.dataset.ins), DASH_RELOAD));
      box.querySelectorAll('[data-rev]').forEach(el => el.onclick = async () => {
        try { await api('POST', '/api/admin/inspecciones/' + el.dataset.rev + '/revisar'); toast('Inspección marcada como revisada'); DASH_RELOAD(); }
        catch (e) { toast(e.message || 'No se pudo marcar'); }
      });
      const liq = document.getElementById('irLiq'); if (liq) liq.onclick = () => { try { sessionStorage.setItem('liq_ir', A.liq_desde); } catch (e) { } go('liq-hoja'); };
      const hall = document.getElementById('irHall'); if (hall) hall.onclick = () => go('hallazgos');
    };
    document.querySelectorAll('[data-acc]').forEach(b => b.onclick = () => mostrar(b.dataset.acc));
  }

  // =====================================================================
  // ALERTAS
  // =====================================================================
  const ALERT_TYPES = {
    no_apto: 'Moto no apta', moto_por_revisar: 'Moto por revisar', documento_vencido: 'Documento vencido', documento_reportado: 'Documento reportado', reincidencia: 'Reincidencia',
    hallazgo_vencido: 'Hallazgo vencido', sin_diligenciar: 'Sin diligenciar', documento_por_vencer: 'Doc. por vencer',
    tardio: 'Tardío', documento_sin_fecha: 'Doc. sin fecha', perfil_incompleto: 'Perfil incompleto',
  };
  async function alertas() {
    let filtro = '', sev = '';
    main.innerHTML = rangeBar() + '<div id="al"></div>';
    let data;
    // Agrupa por urgencia y dice qué hacer en cada grupo
    const GRUPOS = { alta: ['Urgentes: resolver hoy', 'Abre cada caso, toma la acción y déjala anotada.'], media: ['Revisar esta semana', 'Confirma que el caso no escala y deja una nota.'], baja: ['Para seguimiento', 'No requieren acción inmediata. Revísalas al cerrar el mes.'] };
    const porGrupo = (arr, fn) => ['alta', 'media', 'baja'].map(sv => { const it = arr.filter(x => x.severidad === sv); return it.length ? `<h2 class="sec-t">${GRUPOS[sv][0]} <span class="muted small">(${it.length})</span></h2><p class="small muted grupo-que">${GRUPOS[sv][1]}</p>${it.map(fn).join('')}` : ''; }).join('');
    const draw = () => {
      const list = data.alertas.filter(a => (!filtro || a.tipo === filtro) && (!sev || a.severidad === sev));
      const counts = { alta: 0, media: 0, baja: 0 }; data.alertas.forEach(a => counts[a.severidad]++);
      $('al').innerHTML = `
        <div class="kpis">
          <div class="kpi bad"><div class="v">${counts.alta}</div><div class="l">Alertas de severidad alta</div></div>
          <div class="kpi warn"><div class="v">${counts.media}</div><div class="l">Severidad media</div></div>
          <div class="kpi"><div class="v">${counts.baja}</div><div class="l">Severidad baja</div></div>
        </div>
        <div class="chips" style="margin-bottom:var(--s2)">
          <button class="chip ${!sev ? 'on' : ''}" data-s="">Todas</button><button class="chip ${sev === 'alta' ? 'on' : ''}" data-s="alta">Alta</button>
          <button class="chip ${sev === 'media' ? 'on' : ''}" data-s="media">Media</button><button class="chip ${sev === 'baja' ? 'on' : ''}" data-s="baja">Baja</button>
        </div>
        <div class="chips">
          <button class="chip ${!filtro ? 'on' : ''}" data-f="">Todos los tipos (${data.total})</button>
          ${Object.keys(ALERT_TYPES).filter(t => data.resumen[t]).map(t => `<button class="chip ${filtro === t ? 'on' : ''}" data-f="${t}">${ALERT_TYPES[t]} (${data.resumen[t]})</button>`).join('')}
        </div>
        <div style="margin-top:var(--s3)">${porGrupo(list.slice(0, 500), a => `
          <div class="al ${a.severidad}"><div class="w"><div class="tt">${esc(a.titulo)} <span class="sev">${a.severidad === 'alta' ? 'Alta' : a.severidad === 'media' ? 'Media' : 'Baja'}</span></div>
            <div>${esc(a.nombre)}${a.placa ? `, <b>${esc(a.placa)}</b>` : ''}${multiSede() && a.sede ? `, <span class="muted">${esc(a.sede)}</span>` : ''}</div>
            <div class="meta">${esc(a.detalle)}</div></div>
            <div style="text-align:right;white-space:nowrap"><div class="small muted">${a.fecha ? fF(a.fecha) : ''}</div>
            ${a.inspection_id ? `<button class="btn sm sec" data-insp="${a.inspection_id}" style="margin-top:var(--s2)">Ver</button>` : ''}
            ${a.hallazgo_id ? `<button class="btn sm sec" data-hall="${a.hallazgo_id}" style="margin-top:var(--s2)">Gestionar</button>` : ''}
            ${a.moto_id ? `<button class="btn sm sec" data-moto="${a.moto_id}" style="margin-top:var(--s2)">${a.tipo === 'moto_por_revisar' ? 'Revisar moto' : 'Editar moto'}</button>` : ''}
            ${!a.moto_id && (a.tipo.startsWith('documento') || a.tipo === 'perfil_incompleto') ? `<button class="btn sm sec" data-user="${a.user_id}" style="margin-top:var(--s2)">Editar perfil</button>` : ''}</div></div>`) || '<div class="empty">Sin alertas para este filtro.</div>'}
          ${list.length > 500 ? `<p class="muted small">Mostrando 500 de ${list.length}. Reduzca el rango.</p>` : ''}</div>`;
      $('al').querySelectorAll('[data-f]').forEach(b => b.onclick = () => { filtro = b.dataset.f; draw(); });
      $('al').querySelectorAll('[data-s]').forEach(b => b.onclick = () => { sev = b.dataset.s; draw(); });
      $('al').querySelectorAll('[data-insp]').forEach(b => b.onclick = () => showInspection(b.dataset.insp));
      $('al').querySelectorAll('[data-hall]').forEach(b => b.onclick = async () => {
        const rows = await api('GET', '/api/admin/hallazgos?estado=pendientes');
        const h = rows.find(x => String(x.id) === b.dataset.hall); if (h) editHallazgo(h, load);
      });
      $('al').querySelectorAll('[data-moto]').forEach(b => b.onclick = () => showMoto(Number(b.dataset.moto), null, load));
      $('al').querySelectorAll('[data-user]').forEach(b => b.onclick = async () => {
        showProfile(Number(b.dataset.user));
      });
    };
    const load = async () => { data = await api('GET', '/api/admin/alertas?' + qs(RANGE)); updateBadge(data); draw(); };
    bindRange(load);
    await load();
  }
  function updateBadge(data) {
    const n = data.alertas.filter(a => a.severidad === 'alta').length, b = $('alertBadge');
    b.textContent = n; b.classList.toggle('hidden', !n);
  }

  // =====================================================================
  // INSPECCIONES
  // =====================================================================
  let USERS_CACHE = null;
  const users = async () => USERS_CACHE || (USERS_CACHE = await api('GET', '/api/admin/mensajeros'));

  async function inspecciones() {
    const us = await users();
    const F = { user_id: '', resultado: '', tarde: '', placa: '', offset: 0 };
    main.innerHTML = rangeBar(`
      <label class="f"><span>Mensajero</span><select id="fu"><option value="">Todos</option>${us.map(u => `<option value="${u.id}">${esc(u.full_name)}</option>`).join('')}</select></label>
      <label class="f"><span>Resultado</span><select id="fr"><option value="">Todos</option><option>Apto</option><option>Apto con Observaciones</option><option>No Apto</option></select></label>
      <label class="f" style="min-width:100px"><span>Placa</span><input type="search" id="fp" maxlength="10"></label>
      <label class="f" style="min-width:auto;align-self:center"><span>&nbsp;</span><input type="checkbox" id="ft"> Solo tardías</label>
      <a class="btn sm" id="xls" style="align-self:center">Excel</a>`) + '<div id="it"></div>';
    const load = async () => {
      F.user_id = $('fu').value; F.resultado = $('fr').value; F.placa = $('fp').value.trim(); F.tarde = $('ft').checked ? '1' : '';
      const params = { ...RANGE, ...F };
      $('xls').href = withSede('/api/admin/export.xlsx?' + qs({ ...RANGE, user_id: F.user_id, resultado: F.resultado, placa: F.placa, tarde: F.tarde }));
      const d = await api('GET', '/api/admin/inspecciones?' + qs(params));
      $('it').innerHTML = `<section class="card"><div class="muted small" style="margin-bottom:var(--s2)">${d.total} inspección(es), ${fF(d.rango.from)} a ${fF(d.rango.to)}</div><div class="tscroll"><table class="t">
        <thead><tr><th>Fecha</th><th>Hora</th><th>Mensajero</th>${multiSede() ? '<th>Sede</th>' : ''}<th>Placa</th><th>Resultado</th><th>Fallas</th><th></th></tr></thead>
        <tbody>${d.rows.map(r => `<tr class="click" data-id="${r.id}"><td>${fF(r.fecha)}</td><td>${h12(r.hora_local)}${r.tarde ? ' <span class="pill p-warn">Tarde</span>' : ''}</td>
          <td>${esc(r.full_name)}</td>${multiSede() ? `<td class="small">${esc(r.sede || '')}</td>` : ''}<td>${esc(r.placa)}</td><td>${pill(r.resultado)}</td><td class="small">${r.fallas.length ? r.fallas.map(k => esc(labelOf(k))).join(', ') : '<span class="muted">—</span>'}</td>
          <td><button class="btn sm sec" data-pr="${r.id}" title="Imprimir" aria-label="Imprimir">${I('printer')}</button></td></tr>`).join('') || '<tr><td colspan="7" class="empty">Sin inspecciones.</td></tr>'}</tbody></table></div>
        <div class="actions">${F.offset > 0 ? '<button class="btn sm sec" id="prev">Anteriores</button>' : ''}${F.offset + 50 < d.total ? '<button class="btn sm sec" id="next">Siguientes</button>' : ''}</div></section>`;
      $('it').querySelectorAll('tr[data-id]').forEach(tr => tr.onclick = e => { if (e.target.closest('[data-pr]')) return; showInspection(tr.dataset.id, load); });
      $('it').querySelectorAll('[data-pr]').forEach(b => b.onclick = () => printDoc({ tipo: 'inspeccion', id: b.dataset.pr }));
      if ($('prev')) $('prev').onclick = () => { F.offset -= 50; load(); };
      if ($('next')) $('next').onclick = () => { F.offset += 50; load(); };
    };
    const reset = () => { F.offset = 0; load(); };
    bindRange(reset);
    ['fu', 'fr', 'ft'].forEach(id => $(id).onchange = reset);
    let t; $('fp').oninput = () => { clearTimeout(t); t = setTimeout(reset, 400); };
    await load();
  }
  const labelOf = k => (META.checks.find(c => c.key === k) || {}).label || k;

  async function showInspection(id, after, back) {
    const i = await api('GET', '/api/admin/inspecciones/' + id);
    const ORI = { fija: 'Asignada', temporal: '<span class="pill p-warn">Alquiler / préstamo</span>', otra: '<span class="pill p-warn">Otra moto (registrada por el mensajero)</span>' };
    const fotos = thumbs([[i.foto_moto_id, 'Moto'], [i.foto_selfie_id, 'Mensajero'], ...(i.fotos_dano || []).map(f => [f, 'Daño'])].filter(x => x[0]));
    const b = modal(`${back ? '<button class="btn sm sec back" id="bkI">Volver</button>' : ''}<h2>Inspección, ${esc(i.full_name)}</h2>
      ${fotos ? `<div class="thumbs">${fotos}</div>` : '<p class="muted small">Sin fotos (inspección anterior a las fotos o no exigidas).</p>'}
      <dl class="dl"><dt>Fecha</dt><dd>${fF(i.fecha)}, ${h12(i.hora_local)} ${i.tarde ? '<span class="pill p-warn">Tardía</span>' : '<span class="pill p-ok">A tiempo</span>'}</dd>
      <dt>Sede</dt><dd>${esc(i.sede || '—')}</dd><dt>Área / Proceso</dt><dd>${esc(i.area || '—')}</dd><dt>Moto</dt><dd><b class="${i.moto_id ? 'link' : ''}" id="iMoto">${esc(i.placa)}</b> ${esc(i.marca || '')} ${esc(i.modelo || '')} ${ORI[i.moto_origen] || ''}${i.moto_propietario ? ', Dueño: ' + esc(i.moto_propietario) : ''}</dd>
      <dt>Resultado</dt><dd>${pill(i.resultado)}, ${esc(i.alerta || '')}</dd><dt>Tipo de hallazgo</dt><dd>${esc(i.tipo_hallazgo)}</dd>
      <dt>Hallazgo</dt><dd>${esc(i.hallazgo || '—')}</dd><dt>Observaciones</dt><dd>${esc(i.observaciones || '—')}</dd><dt>Responsable</dt><dd>${esc(i.responsable || '—')}</dd></dl>
      <div class="ckgrid">${META.checks.map(c => { const v = i.checks[c.key]; return `<div><span>${esc(c.label)}</span><b style="color:${v === 'No Cumple' ? 'var(--bad)' : v === 'Cumple' ? 'var(--ok)' : 'var(--na)'}">${esc(v || '—')}</b></div>`; }).join('')}</div>
      <div class="actions"><button class="btn sm danger" id="delI">Eliminar inspección</button><span style="flex:1"></span><button class="btn sm sec" id="clI">Cerrar</button><button class="btn sm" id="prI">Imprimir</button></div>`);
    b.querySelector('#clI').onclick = closeModal;
    b.querySelector('#prI').onclick = () => printDoc({ tipo: 'inspeccion', id });
    if (back) b.querySelector('#bkI').onclick = back;
    if (i.moto_id) b.querySelector('#iMoto').onclick = () => showMoto(i.moto_id, () => showInspection(id, after, back));
    b.querySelector('#delI').onclick = async () => {
      const ok = await ask({ tone: 'danger', icon: 'trash-2', title: '¿Eliminar esta inspección?',
        message: `${i.full_name}, ${fF(i.fecha)}\nSi es de hoy, el mensajero podrá diligenciarla de nuevo. Esta acción no se puede deshacer.`,
        cancelText: 'Cancelar', confirmText: 'Sí, eliminar' });
      if (!ok) return;
      await api('DELETE', '/api/admin/inspecciones/' + id); closeModal(); toast('Inspección eliminada'); after && after();
    };
  }

  // =====================================================================
  // HALLAZGOS
  // =====================================================================
  async function hallazgos() {
    let estado = 'pendientes';
    main.innerHTML = `<div class="bar"><div class="chips">
      <button class="chip on" data-e="pendientes">Pendientes</button><button class="chip" data-e="vencidos">Vencidos</button>
      <button class="chip" data-e="Abierto">Abiertos</button><button class="chip" data-e="En proceso">En proceso</button><button class="chip" data-e="Cerrado">Cerrados</button><button class="chip" data-e="">Todos</button></div></div><div id="hl"></div>`;
    const load = async () => {
      const q = estado === 'vencidos' ? 'vencidos=1' : 'estado=' + encodeURIComponent(estado);
      const rows = await api('GET', '/api/admin/hallazgos?' + q);
      const today = META.hoy.date;
      $('hl').innerHTML = `<section class="card"><div class="tscroll"><table class="t"><thead><tr><th>Fecha</th><th>Placa</th><th>Mensajero</th>${multiSede() ? '<th>Sede</th>' : ''}<th>Hallazgo</th><th>Tipo</th><th>Acción requerida</th><th>Responsable</th><th>Compromiso</th><th>Estado</th></tr></thead>
        <tbody>${rows.map(h => { const venc = h.estado !== 'Cerrado' && h.fecha_compromiso && h.fecha_compromiso < today; return `<tr class="click" data-id="${h.id}">
          <td>${fF(h.fecha)}</td><td>${esc(h.placa || '')}</td><td>${esc(h.full_name)}</td>${multiSede() ? `<td class="small">${esc(h.sede || '')}</td>` : ''}<td class="small">${esc(h.descripcion)}</td>
          <td>${h.tipo === 'Crítico' ? '<span class="pill p-bad">Crítico</span>' : '<span class="pill p-warn">Menor</span>'}</td>
          <td class="small">${esc(h.accion_requerida || '—')}</td><td>${esc(h.responsable || '—')}</td>
          <td style="${venc ? 'color:var(--bad);font-weight:700' : ''}">${fF(h.fecha_compromiso)}${venc ? ' ' + I('triangle-alert') : ''}</td>
          <td><span class="pill ${h.estado === 'Cerrado' ? 'p-ok' : h.estado === 'En proceso' ? 'p-warn' : 'p-bad'}">${h.estado}</span></td></tr>`; }).join('') || '<tr><td colspan="9" class="empty">Sin hallazgos.</td></tr>'}</tbody></table></div></section>`;
      $('hl').querySelectorAll('tr[data-id]').forEach(tr => tr.onclick = () => editHallazgo(rows.find(h => String(h.id) === tr.dataset.id), load));
    };
    main.querySelectorAll('[data-e]').forEach(b => b.onclick = () => { estado = b.dataset.e; main.querySelectorAll('[data-e]').forEach(x => x.classList.toggle('on', x === b)); load(); });
    await load();
  }
  function editHallazgo(h, after) {
    const b = modal(`<h2>Hallazgo, ${esc(h.placa || '')}</h2>
      <p><b>${esc(h.full_name)}</b>, ${fF(h.fecha)}, ${esc(h.tipo)}</p><p class="banner b-info">${esc(h.descripcion)}</p>
      ${(h.fotos_dano || []).length || h.foto_moto_id ? `<div class="thumbs">${thumbs([...(h.fotos_dano || []).map(f => [f, 'Daño']), [h.foto_moto_id, 'Moto']].filter(x => x[0]))}</div>` : ''}
      <form id="hf"><label class="f"><span>Acción requerida</span><textarea name="accion_requerida" maxlength="1000">${esc(h.accion_requerida || '')}</textarea></label>
      <div class="fgrid"><label class="f"><span>Responsable</span><input type="text" name="responsable" value="${esc(h.responsable || '')}"></label>
      <label class="f"><span>Fecha compromiso</span><input type="date" name="fecha_compromiso" value="${h.fecha_compromiso || ''}"></label>
      <label class="f"><span>Estado</span><select name="estado">${['Abierto', 'En proceso', 'Cerrado'].map(e => `<option ${e === h.estado ? 'selected' : ''}>${e}</option>`).join('')}</select></label></div>
      <div class="actions"><button type="button" class="btn sec" id="hc">Cancelar</button><button class="btn">Guardar</button></div></form>`);
    b.querySelector('#hc').onclick = closeModal;
    b.querySelector('#hf').onsubmit = async e => {
      e.preventDefault();
      try { await api('PUT', '/api/admin/hallazgos/' + h.id, formData(e.target)); closeModal(); toast('Hallazgo actualizado'); after && after(); }
      catch (er) { toast(er.message); }
    };
  }

  // =====================================================================
  // MENSAJEROS
  // =====================================================================
  const DOC_PILL = { vigente: 'p-ok', por_vencer: 'p-warn', vencido: 'p-bad', sin_fecha: 'p-na' };
  const DOC_SHORT = { 'Licencia de conducción': 'Lic.', 'SOAT': 'SOAT', 'Revisión tecnomecánica': 'Tecno' };
  const DOC_RANK = { vencido: 0, por_vencer: 1, sin_fecha: 2, vigente: 3 };
  /** Una píldora por tipo de documento, con el peor estado entre todas las motos. */
  function docPills(docs) {
    const by = {};
    for (const d of docs || []) { const k = DOC_SHORT[d.label]; if (!by[k] || DOC_RANK[d.estado] < DOC_RANK[by[k].estado]) by[k] = d; }
    return Object.entries(by).map(([k, d]) => `<span class="pill ${DOC_PILL[d.estado]}" title="${esc(d.label)}${d.placa ? ', ' + esc(d.placa) : ''}: ${d.vence ? fF(d.vence) : 'sin fecha'}">${k}</span>`).join(' ');
  }
  async function mensajeros() {
    USERS_CACHE = null;
    const rows = await users();
    let filter = '';
    main.innerHTML = `<div class="bar"><label class="f grow"><span>Buscar</span><input type="search" id="us" placeholder="Nombre, usuario o placa"></label>
      <button class="btn" id="newU" style="align-self:flex-end">+ Nuevo mensajero</button></div><div id="ul"></div>`;
    const draw = () => {
      const f = filter.toLowerCase();
      const list = rows.filter(u => !f || [u.full_name, u.username, u.placa, u.sede].join(' ').toLowerCase().includes(f));
      $('ul').innerHTML = `<section class="card"><div class="muted small">${SEDE ? esc(sedeName(SEDE)) + ', ' : ''}${rows.filter(u => u.active).length} activos, ${rows.length} en total</div><div class="tscroll"><table class="t">
        <thead><tr><th>Mensajero</th>${multiSede() ? '<th>Sede</th>' : ''}<th>Usuario</th><th>Placa</th><th>Teléfono</th><th>Documentos</th><th>Hoy</th><th>Última</th><th>Estado</th></tr></thead>
        <tbody>${list.map(u => `<tr class="click" data-id="${u.id}" style="${u.active ? '' : 'opacity:.55'}"><td><div class="who">${avatar(u, 'sm')}<div><b>${esc(u.full_name)}</b><div class="small muted">${esc(u.area || '')}</div></div></div></td>
          ${multiSede() ? `<td class="small">${esc(u.sede || '—')}</td>` : ''}<td>${esc(u.username)}</td><td>${u.placa ? `<span class="mini-plate">${esc(u.placa)}</span>${u.motos > 1 ? ` <span class="small muted">+${u.motos - 1}</span>` : ''}` : '<span class="pill p-warn">Sin moto</span>'}</td><td>${esc(u.telefono || '—')}</td>
          <td>${docPills(u.documentos)}</td>
          <td>${u.hizo_hoy ? '<span class="pill p-ok">Sí</span>' : '<span class="pill p-na">No</span>'}</td><td>${fF(u.ultima_inspeccion)}</td>
          <td>${u.active ? '<span class="pill p-ok">Activo</span>' : '<span class="pill p-na">Inactivo</span>'}</td></tr>`).join('') || '<tr><td colspan="9" class="empty">Aún no hay mensajeros. Crea el primero.</td></tr>'}</tbody></table></div></section>`;
      $('ul').querySelectorAll('tr[data-id]').forEach(tr => tr.onclick = () => showProfile(Number(tr.dataset.id)));
    };
    $('us').oninput = e => { filter = e.target.value; draw(); };
    $('newU').onclick = () => editUser(null, mensajeros);
    draw();
  }

  // ---------- Perfil del mensajero ----------
  const DOC_TXT = d => d.estado === 'sin_fecha' ? 'Sin fecha registrada' : d.estado === 'vencido' ? `Vencido hace ${-d.dias} día${d.dias === -1 ? '' : 's'}`
    : d.dias === 0 ? 'Vence hoy' : `${d.estado === 'por_vencer' ? 'Vence en' : 'Vigente ·'} ${d.dias} día${d.dias === 1 ? '' : 's'}`;
  const CAL_TXT = { ok: 'A tiempo', tarde: 'Tarde', falta: 'No diligenció', libre: 'No laboral', pendiente: 'Pendiente', futuro: '' };

  async function showProfile(uid, dias = 30) {
    const to = META.hoy.date, from = addDays(to, -(dias - 1));
    const p = await api('GET', `/api/admin/mensajeros/${uid}/perfil?from=${from}&to=${to}`);
    const u = p.usuario, s = p.stats;
    const tone = v => v == null ? '' : v >= 95 ? 'ok' : v >= 80 ? 'warn' : 'bad';
    const pad = (p.dias[0].dow + 6) % 7;
    const cal = `<div class="cal">${['L', 'M', 'M', 'J', 'V', 'S', 'D'].map(x => `<span class="ch">${x}</span>`).join('')}${'<span></span>'.repeat(pad)}${p.dias.map(d =>
      `<span class="cd ${d.estado}${d.resultado === 'No Apto' ? ' na' : d.resultado === 'Apto con Observaciones' ? ' obs' : ''}${d.inspection_id ? ' click' : ''}" ${d.inspection_id ? `data-i="${d.inspection_id}"` : ''}
        title="${fF(d.fecha)}${d.festivo ? ', ' + esc(d.festivo) : ''}${CAL_TXT[d.estado] ? ', ' + CAL_TXT[d.estado] : ''}${d.resultado ? ', ' + d.resultado : ''}">${+d.fecha.slice(8)}</span>`).join('')}</div>
      <div class="legend"><span><i style="background:var(--ok)"></i>A tiempo</span><span><i style="background:var(--warn)"></i>Tarde</span><span><i style="background:var(--bad)"></i>No diligenció</span><span><i style="background:var(--surface-2);border:1px solid var(--line-strong)"></i>No laboral</span><span><i style="background:var(--surface);outline:2px solid var(--bad);outline-offset:-2px"></i>Moto no apta</span></div>`;
    const tel = u.telefono ? `<a class="btn sm sec" href="tel:${esc(u.telefono)}">Llamar</a>${wa(u.telefono) ? `<a class="btn sm sec" target="_blank" rel="noopener" href="${wa(u.telefono)}">WhatsApp</a>` : ''}` : '';
    const b = modal(`
      <div class="pf-head">
        ${u.foto_id ? `<a href="${fotoUrl(u.foto_id)}" target="_blank" rel="noopener">${avatar(u)}</a>` : avatar(u)}
        <div class="pf-id"><h2>${esc(u.full_name)}</h2>
          <div class="muted small">@${esc(u.username)}${u.documento ? ', CC ' + esc(u.documento) : ''}${u.area ? ', ' + esc(u.area) : ''}</div>
          <div class="pf-tags">${u.active ? '<span class="pill p-ok">Activo</span>' : '<span class="pill p-na">Inactivo</span>'}
            ${u.sede ? `<span class="pill p-info">${esc(u.sede)}</span>` : ''}
            ${u.responsable ? `<span class="pill p-na">Responsable: ${esc(u.responsable)}</span>` : ''}
            <span class="pill p-na">Última inspección: ${fF(p.ultima_inspeccion)}</span></div>
        </div>
        <div class="pf-act">${tel}<button class="btn sm sec" id="pfEdit">Editar</button><button class="btn sm" id="pfPrint">Imprimir</button></div>
      </div>

      <div class="pf-bar"><h3>Motos (${p.motos.filter(m => m.vigente).length} en uso)</h3><button class="btn sm" id="pfAddMoto">+ Asignar moto</button></div>
      <div class="mgrid">
        ${p.documentos.filter(d => d.tipo === 'licencia').map(d => `<div class="pf-doc ${d.estado}"><div class="small muted">Licencia de conducción</div><b>${d.vence ? fF(d.vence) : '—'}</b><div class="small">${DOC_TXT(d)}</div></div>`).join('')}
        ${p.motos.map(m => motoCard(m, { asignacion: true })).join('') || '<div class="pf-doc sin_fecha"><b>Sin moto asignada</b><div class="small muted">Toca "+ Asignar moto".</div></div>'}
      </div>

      <div class="pf-bar"><h3>Últimos ${dias} días</h3><div class="chips">${[30, 60, 90].map(n => `<button class="chip ${n === dias ? 'on' : ''}" data-d="${n}">${n} días</button>`).join('')}</div></div>
      <div class="kpis pf-kpis">
        <div class="kpi ${tone(s.cumplimiento)}"><div class="v">${pct(s.cumplimiento)}</div><div class="l">Cumplimiento (${s.hechos}/${s.esperados})</div></div>
        <div class="kpi ${tone(s.puntualidad)}"><div class="v">${pct(s.puntualidad)}</div><div class="l">Puntualidad, ${s.tardios} tarde</div></div>
        <div class="kpi ${s.faltantes ? 'bad' : 'ok'}"><div class="v">${s.faltantes}</div><div class="l">Días sin diligenciar</div></div>
        <div class="kpi ${s.no_aptos ? 'bad' : 'ok'}"><div class="v">${s.no_aptos}</div><div class="l">No apto, ${s.observaciones} con obs.</div></div>
      </div>

      <div class="grid2">
        <section><h3>Calendario</h3>${cal}
          ${p.top_fallas.length ? `<h3 style="margin-top:var(--s4)">Ítems que más le fallan</h3><div class="chips">${p.top_fallas.map(f => `<span class="pill p-bad">${esc(f.label)}, ${f.n}</span>`).join('')}</div>` : ''}</section>
        <section><h3>Inspecciones recientes</h3>
          ${p.inspecciones.length ? `<ul class="list pf-list">${p.inspecciones.slice(0, 8).map(i => `<li class="click" data-i="${i.id}"><span>${fF(i.fecha)} <span class="muted small">${h12(i.hora_local)}${i.tarde ? ', tarde' : ''}</span>${i.fallas.length ? `<div class="small" style="color:var(--bad)">${i.fallas.map(k => esc(labelOf(k))).join(', ')}</div>` : ''}</span>${pill(i.resultado)}</li>`).join('')}</ul>` : '<p class="muted small">Sin inspecciones en el periodo.</p>'}
          <h3 style="margin-top:var(--s4)">Hallazgos</h3>
          ${p.hallazgos.length ? `<ul class="list pf-list">${p.hallazgos.slice(0, 6).map(h => `<li class="click" data-h="${h.id}"><span>${esc(h.descripcion)}<div class="small muted">${fF(h.fecha)}, compromiso ${fF(h.fecha_compromiso)}</div></span><span class="pill ${h.estado === 'Cerrado' ? 'p-ok' : h.estado === 'En proceso' ? 'p-warn' : 'p-bad'}">${h.estado}</span></li>`).join('')}</ul>` : '<p class="muted small">Sin hallazgos.</p>'}
        </section>
      </div>`, true);
    const again = () => showProfile(uid, dias).catch(() => closeModal());
    b.querySelectorAll('[data-d]').forEach(x => x.onclick = () => showProfile(uid, Number(x.dataset.d)));
    b.querySelectorAll('[data-i]').forEach(x => x.onclick = () => showInspection(x.dataset.i, null, again));
    b.querySelectorAll('[data-h]').forEach(x => x.onclick = () => editHallazgo(p.hallazgos.find(h => String(h.id) === x.dataset.h), again));
    b.querySelector('#pfPrint').onclick = () => printDoc({ tipo: 'mensajero', id: uid, from, to });
    b.querySelector('#pfAddMoto').onclick = () => asignarDialog({ userId: uid, userName: u.full_name, after: again });
    bindMotoCards(b, again);
    b.querySelector('#pfEdit').onclick = () => editUser(u, () => { if (TAB === 'mensajeros') mensajeros(); again(); });
  }

  /** Zona y tipo de jornada por defecto para la liquidación (solo si alguna sede la tiene activa). */
  async function liqDefaults(box, u) {
    try {
      const cfg = await api('GET', '/api/admin/liq/config');
      if (!cfg.sedes.some(x => x.liquidacion_activa)) return;
      const esq = cfg.esquemas.filter(e => e.valor !== 'NO_LABORO');
      box.innerHTML = `<h3 style="margin:var(--s2) 0">Liquidación <span class="muted small">(valores por defecto)</span></h3><div class="fgrid">
        <label class="f"><span>Tipo de jornada</span><select name="liq_esquema">${esq.map(e => `<option value="${e.valor}" ${(u.liq_esquema || 'RUTA_ESTANDAR') === e.valor ? 'selected' : ''}>${esc(e.etiqueta)}</option>`).join('')}</select></label>
        <label class="f"><span>Zona habitual</span><select name="liq_zona_id"><option value="">La elige el mensajero</option>${cfg.zonas.filter(z => z.active).map(z => `<option value="${z.id}" ${String(u.liq_zona_id) === String(z.id) ? 'selected' : ''}>${esc(z.nombre)} (mín. ${z.paqueteo_minimo})</option>`).join('')}</select></label>
      </div>`;
    } catch (e) { /* sin módulo de liquidación */ }
  }

  function editUser(u, after) {
    const isNew = !u; u = u || { active: true };
    const v = k => esc(u[k] || '');
    const sedeOpts = META.sedes.filter(x => x.active || String(x.id) === String(u.sede_id));
    const sedeDef = u.sede_id || SEDE || (sedeOpts.length === 1 ? sedeOpts[0].id : '');
    const b = modal(`<h2>${isNew ? 'Nuevo mensajero' : 'Editar, ' + esc(u.full_name)}</h2>
      <form id="uf" autocomplete="off">
      ${photoField('foto_id', u.foto_id, 'Foto del mensajero', 'user')}
      <div class="fgrid">
        <label class="f"><span>Nombre completo *</span><input type="text" name="full_name" value="${v('full_name')}" required maxlength="120"></label>
        <label class="f"><span>Sede *</span><select name="sede_id" required>${sedeOpts.length > 1 ? '<option value="">Elige la sede…</option>' : ''}${sedeOpts.map(x => `<option value="${x.id}" ${String(x.id) === String(sedeDef) ? 'selected' : ''}>${esc(x.nombre)}${x.ciudad ? ', ' + esc(x.ciudad) : ''}</option>`).join('')}</select></label>
        <label class="f"><span>Usuario de ingreso *</span><input type="text" name="username" value="${v('username')}" required pattern="[A-Za-z0-9._\\-]{3,40}" autocapitalize="none"></label>
        ${isNew ? `<label class="f"><span>Contraseña inicial * (mín. 6)</span><input type="text" name="password" required minlength="6"></label>` : ''}
        <label class="f"><span>Documento</span><input type="text" name="documento" value="${v('documento')}"></label>
        <label class="f"><span>Teléfono / WhatsApp</span><input type="text" name="telefono" value="${v('telefono')}" inputmode="tel"></label>
        <label class="f"><span>Área / Proceso</span><input type="text" name="area" value="${v('area')}"></label>
        <label class="f"><span>Responsable de inspección</span><input type="text" name="responsable" value="${v('responsable')}"></label>
      </div>
      <div class="fgrid">
        <label class="f"><span>Vencimiento de la licencia de conducción</span><input type="date" name="licencia_vence" value="${v('licencia_vence')}"></label>
      </div>
      <div id="liqDef"></div>
      ${isNew ? `<h3 style="margin:var(--s2) 0">Moto principal <span class="muted small">(opcional, puedes agregar más después)</span></h3>
      <div class="fgrid">
        <label class="f"><span>Placa</span><input type="text" name="m_placa" maxlength="8" style="text-transform:uppercase" placeholder="ABC12D"></label>
        <label class="f"><span>Marca</span><input type="text" name="m_marca"></label>
        <label class="f"><span>Modelo</span><input type="text" name="m_modelo"></label>
        <label class="f"><span>¿De quién es?</span><select name="m_propiedad"><option value="propia">Del mensajero</option><option value="empresa">De la empresa</option><option value="alquilada">Alquilada</option></select></label>
        <label class="f"><span>Vence SOAT</span><input type="date" name="m_soat"></label>
        <label class="f"><span>Vence tecnomecánica</span><input type="date" name="m_tecno"></label>
      </div><p class="small muted">Si la placa ya está registrada, se asigna esa moto y se ignoran los demás datos.</p>` : '<p class="small muted">Las motos de este mensajero se manejan en su perfil, en la sección <b>Motos</b>.</p>'}
      ${isNew ? '' : `<label style="display:flex;gap:var(--s2);align-items:center;margin:var(--s2) 0"><input type="checkbox" name="active" ${u.active ? 'checked' : ''}> Activo (si se desactiva, no puede ingresar y no genera alertas)</label>`}
      <div class="actions">
        ${isNew ? '' : '<button type="button" class="btn sm danger" id="delU">Borrar</button><button type="button" class="btn sm sec" id="pwU">Restablecer contraseña</button><span class="grow" style="flex:1"></span>'}
        <button type="button" class="btn sec" id="cU">Cancelar</button><button class="btn">${isNew ? 'Crear mensajero' : 'Guardar'}</button>
      </div></form>`);
    b.querySelector('#cU').onclick = closeModal;
    bindPhotoFields(b, 'perfil');
    liqDefaults(b.querySelector('#liqDef'), u);
    b.querySelector('#uf').onsubmit = async e => {
      e.preventDefault();
      const data = formData(e.target);
      data.foto_id = fotoVal(data.foto_id);
      if (!isNew) data.active = e.target.active.checked;
      if (isNew && data.m_placa) data.moto = { placa: data.m_placa, marca: data.m_marca, modelo: data.m_modelo, propiedad: data.m_propiedad, soat_vence: data.m_soat, tecno_vence: data.m_tecno };
      try {
        if (isNew) {
          const r = await api('POST', '/api/admin/mensajeros', data);
          if (r.moto && r.moto.error) toast(`Mensajero creado, pero la moto no: ${r.moto.error}`, 6000);
          else toast(`Mensajero creado. Usuario: ${data.username}`, 4000);
        } else { await api('PUT', '/api/admin/mensajeros/' + u.id, data); toast('Cambios guardados'); }
        USERS_CACHE = null; closeModal(); after && after();
      } catch (er) { toast(er.message); }
    };
    if (!isNew) {
      b.querySelector('#pwU').onclick = async () => {
        const p = await ask({ tone: 'info', title: 'Restablecer contraseña',
          message: `Escribe la nueva contraseña para ${u.full_name} y compártela con él. Se cerrarán sus sesiones abiertas.`,
          input: { label: 'Nueva contraseña (mín. 6 caracteres)', type: 'text', placeholder: 'Ej: moto2026' },
          validate: v => v.length < 6 ? 'Debe tener al menos 6 caracteres' : '',
          confirmText: 'Guardar contraseña' });
        if (!p) return;
        try { await api('POST', `/api/admin/mensajeros/${u.id}/password`, { password: p }); toast('Contraseña restablecida. Se cerró su sesión en otros dispositivos.', 4000); } catch (er) { toast(er.message); }
      };
      b.querySelector('#delU').onclick = async () => {
        const ok = await ask({ tone: 'danger', icon: 'trash-2', title: `¿Borrar a ${u.full_name}?`,
          message: 'Ya no podrá ingresar. Si tiene inspecciones registradas, su historial se conserva como soporte legal.',
          cancelText: 'Cancelar', confirmText: 'Sí, borrar' });
        if (!ok) return;
        try {
          const r = await api('DELETE', '/api/admin/mensajeros/' + u.id);
          USERS_CACHE = null; closeModal();
          toast(r.modo === 'definitivo' ? 'Mensajero borrado' : `Mensajero borrado. Se conservaron sus ${r.inspecciones} inspecciones.`, 4000);
          after && after();
        } catch (er) { toast(er.message); }
      };
    }
  }

  // =====================================================================
  // AJUSTES
  // =====================================================================
  async function ajustes() {
    const { settings: s, festivos } = await api('GET', '/api/admin/ajustes');
    const sup = META.usuario.super_admin;
    main.innerHTML = `<div class="grid2">
      <section class="card"><h3>Reglas generales (hora Colombia)</h3>
        ${sup ? '' : '<div class="banner b-info small">Solo el administrador general puede cambiar estas reglas. La hora límite de tu sede se cambia en la pestaña Sedes.</div>'}
        <form id="sf"><fieldset ${sup ? '' : 'disabled'} style="border:0;padding:0;margin:0">
          <label class="f"><span>Nombre de la empresa (aparece en las impresiones)</span><input type="text" name="empresa" value="${esc(s.empresa || '')}" maxlength="120"></label>
          <label class="f"><span>Hora límite general (cada sede puede definir la suya)</span><input type="time" name="hora_limite" value="${s.hora_limite}" required></label>
          <div class="small muted" style="margin-bottom:var(--s1)">Días en que se espera inspección</div>
          <div class="daypick">${[1, 2, 3, 4, 5, 6, 0].map(d => `<label><input type="checkbox" name="dia" value="${d}" ${s.dias_laborales.includes(d) ? 'checked' : ''}>${DIAS[d]}</label>`).join('')}</div>
          <label style="display:flex;gap:var(--s2);align-items:center;margin:var(--s3) 0"><input type="checkbox" name="usar_festivos" ${s.usar_festivos ? 'checked' : ''}> No exigir inspección en festivos de Colombia</label>
          <label class="f"><span>Otras fechas sin operación (una por línea, AAAA-MM-DD)</span><textarea name="dias_no_laborales" rows="3">${s.dias_no_laborales.join('\n')}</textarea></label>
          <div class="fgrid">
            <label class="f"><span>Avisar documentos con (días) de anticipación</span><input type="number" name="dias_aviso_docs" min="1" max="180" value="${s.dias_aviso_docs}"></label>
            <label class="f"><span>Plazo por defecto hallazgo menor (días)</span><input type="number" name="dias_compromiso_menor" min="0" max="60" value="${s.dias_compromiso_menor}"></label>
          </div>
          <h3 style="margin:var(--s4) 0 var(--s2)">Fotos en la inspección</h3>
          <label style="display:flex;gap:var(--s2);align-items:center;margin:var(--s2) 0"><input type="checkbox" name="foto_moto_obligatoria" ${s.foto_moto_obligatoria ? 'checked' : ''}> Exigir foto de la moto</label>
          <label style="display:flex;gap:var(--s2);align-items:center;margin:var(--s2) 0"><input type="checkbox" name="selfie_obligatoria" ${s.selfie_obligatoria ? 'checked' : ''}> Exigir foto del mensajero (selfie)</label>
          <label class="f" style="margin-top:var(--s2)"><span>Las fotos de las inspecciones se borran solas a los … meses (por defecto 4; 0 = nunca)</span><input type="number" name="meses_fotos" min="0" max="120" value="${s.meses_fotos || 0}"></label>
          ${sup ? '<button class="btn">Guardar ajustes</button>' : ''}
        </fieldset></form>
      </section>
      <div>
        <section class="card"><h3>Mi contraseña de administrador</h3>
          ${META.usuario.username.toUpperCase() === 'ADMIN' ? '<div class="banner b-warn small">Recomendación: cambia la contraseña inicial del administrador.</div>' : ''}
          <form id="pf"><label class="f"><span>Contraseña actual</span><input type="password" name="actual" required autocomplete="current-password"></label>
          <label class="f"><span>Nueva contraseña (mín. 6)</span><input type="password" name="nueva" required minlength="6" autocomplete="new-password"></label>
          <button class="btn">Cambiar contraseña</button></form>
        </section>
        <section class="card"><h3>Festivos de Colombia (calculados)</h3>
          <ul class="list small">${festivos.filter(f => f.fecha >= META.hoy.date).slice(0, 18).map(f => `<li><span>${fF(f.fecha)}</span><span class="muted">${esc(f.nombre)}</span></li>`).join('')}</ul>
        </section>
      </div></div>`;
    $('sf').onsubmit = async e => {
      e.preventDefault();
      const f = e.target;
      const body = {
        empresa: f.empresa.value,
        hora_limite: f.hora_limite.value,
        dias_laborales: [...f.querySelectorAll('input[name=dia]:checked')].map(x => Number(x.value)),
        usar_festivos: f.usar_festivos.checked,
        dias_no_laborales: f.dias_no_laborales.value.split(/\s+/).filter(Boolean),
        dias_aviso_docs: Number(f.dias_aviso_docs.value),
        dias_compromiso_menor: Number(f.dias_compromiso_menor.value),
        foto_moto_obligatoria: f.foto_moto_obligatoria.checked,
        selfie_obligatoria: f.selfie_obligatoria.checked,
        meses_fotos: Number(f.meses_fotos.value),
      };
      try { META.settings = await api('PUT', '/api/admin/ajustes', body); toast('Ajustes guardados'); } catch (er) { toast(er.message); }
    };
    $('pf').onsubmit = async e => {
      e.preventDefault();
      try { await api('POST', '/api/admin/password', formData(e.target)); e.target.reset(); toast('Contraseña actualizada'); } catch (er) { toast(er.message); }
    };
  }

  // =====================================================================
  // MOTOS
  // =====================================================================
  const PROP = { propia: 'Del mensajero', empresa: 'De la empresa', alquilada: 'Alquilada' };
  const fCorta = f => { const [, m, d] = f.split('-'); return `${+d} ${MES[m - 1]}`; };
  /** Texto del tipo de asignación: fija, o alquiler/préstamo con fechas. */
  function asigTag(a) {
    if (a.tipo !== 'temporal') return a.principal ? '<span class="pill p-info">Principal</span>' : '<span class="pill p-na">Fija</span>';
    const hoy = META.hoy.date, rango = `${fCorta(a.desde)} – ${fCorta(a.hasta)}`;
    if (a.hasta < hoy) return `<span class="pill p-na">Terminó ${rango}</span>`;
    if (a.desde > hoy) return `<span class="pill p-info">Desde ${rango}</span>`;
    return `<span class="pill p-warn">Por días, ${rango}</span>`;
  }
  const motoDocs = m => {
    const docs = m.documentos || [{ label: 'SOAT', vence: m.soat_vence, estado: estadoDoc(m.soat_vence) }, { label: 'Revisión tecnomecánica', vence: m.tecno_vence, estado: estadoDoc(m.tecno_vence) }];
    return docs.map(d => `<span class="pill ${DOC_PILL[d.estado]}" title="${esc(d.label)}: ${d.vence ? fF(d.vence) : 'sin fecha'}">${DOC_SHORT[d.label]} ${d.vence ? fCorta(d.vence) : '—'}</span>`).join(' ');
  };
  function estadoDoc(v) {
    if (!v) return 'sin_fecha';
    const hoy = META.hoy.date;
    return v < hoy ? 'vencido' : v <= addDays(hoy, META.settings.dias_aviso_docs || 30) ? 'por_vencer' : 'vigente';
  }
  /** Tarjeta de moto. Con opts.asignacion muestra el tipo de asignación y botones para quitarla o hacerla principal. */
  function motoCard(m, opts = {}) {
    const old = opts.asignacion && m.hasta && m.hasta < META.hoy.date;
    return `<div class="mcard2 ${old ? 'old' : ''}" data-moto="${m.id}">
      ${m.foto_id ? `<img class="mph" src="${thumbUrl(m.foto_id)}" alt="" loading="lazy">` : '<span class="mph none">' + I('motorbike') + '</span>'}
      <div class="mbody">
        <div class="mtop"><span class="mini-plate">${esc(m.placa)}</span>${opts.asignacion ? asigTag(m) : ''}${m.por_revisar ? '<span class="pill p-bad">Por revisar</span>' : ''}${m.active === false ? '<span class="pill p-na">Inactiva</span>' : ''}</div>
        <div class="small"><b>${esc([m.marca, m.modelo].filter(Boolean).join(' ') || 'Sin marca')}</b> <span class="muted">· ${PROP[m.propiedad] || ''}${m.propietario ? ' (' + esc(m.propietario) + ')' : ''}</span></div>
        <div class="mdocs">${motoDocs(m)}</div>
        ${opts.asignacion ? `<div class="mact">${m.tipo === 'fija' && !m.principal ? `<button class="btn sm sec" data-princ="${m.asignacion_id}">Hacer principal</button>` : ''}
          <button class="btn sm sec" data-quitar="${m.asignacion_id}" data-placa="${esc(m.placa)}">Quitar</button></div>` : ''}
      </div></div>`;
  }
  function bindMotoCards(root, after) {
    root.querySelectorAll('.mcard2[data-moto]').forEach(c => c.onclick = e => { if (!e.target.closest('button')) showMoto(Number(c.dataset.moto), after); });
    root.querySelectorAll('[data-quitar]').forEach(b => b.onclick = async () => {
      const ok = await ask({ tone: 'warn', icon: 'motorbike', title: `¿Quitar la moto ${b.dataset.placa}?`, message: 'El mensajero ya no la verá al hacer la inspección. La moto y su historial no se borran.', confirmText: 'Sí, quitar' });
      if (!ok) return;
      try { await api('DELETE', '/api/admin/asignaciones/' + b.dataset.quitar); toast('Moto quitada'); after && after(); } catch (er) { toast(er.message); }
    });
    root.querySelectorAll('[data-princ]').forEach(b => b.onclick = async () => {
      try { await api('PUT', '/api/admin/asignaciones/' + b.dataset.princ, { principal: true }); toast('Ahora es su moto principal'); after && after(); } catch (er) { toast(er.message); }
    });
  }

  /** Asignar una moto a un mensajero: fija o por días (alquiler/préstamo). opts: { userId, userName } o { motoId, placa } */
  async function asignarDialog(opts) {
    const [motoList, us] = await Promise.all([api('GET', '/api/admin/motos'), opts.userId ? null : users()]);
    const activas = motoList.filter(m => m.active);
    const hoy = META.hoy.date;
    const b = modal(`<h2>${opts.userId ? 'Asignar moto a ' + esc(opts.userName) : 'Asignar la moto ' + esc(opts.placa)}</h2>
      <form id="asf" autocomplete="off">
        ${opts.userId ? `<label class="f"><span>Placa de la moto *</span><input type="text" name="placa" required maxlength="8" list="dlMotos" placeholder="Escribe o elige: ABC12D" style="text-transform:uppercase"></label>
          <datalist id="dlMotos">${activas.map(m => `<option value="${esc(m.placa)}">${esc([m.marca, m.modelo].filter(Boolean).join(' '))}</option>`).join('')}</datalist>
          <div id="asInfo" class="small" style="margin:calc(-1 * var(--s1)) 0 var(--s3)"></div>`
        : `<label class="f"><span>Mensajero *</span><select name="user_id" required><option value="">Elige el mensajero…</option>${us.filter(u => u.active).map(u => `<option value="${u.id}">${esc(u.full_name)}${multiSede() && u.sede ? ', ' + esc(u.sede) : ''}</option>`).join('')}</select></label>`}
        <div class="small muted" style="margin-bottom:var(--s1)">¿Cómo la usa?</div>
        <div class="seg2">
          <label><input type="radio" name="tipo" value="fija" checked><span><b>Siempre</b><small>Su moto de todos los días</small></span></label>
          <label><input type="radio" name="tipo" value="temporal"><span><b>Por días</b><small>Alquiler o préstamo</small></span></label>
        </div>
        <div id="asFechas" class="fgrid hidden" style="margin-top:var(--s2)">
          <label class="f"><span>Desde *</span><input type="date" name="desde" value="${hoy}"></label>
          <label class="f"><span>Hasta *</span><input type="date" name="hasta" value="${addDays(hoy, 1)}"></label>
        </div>
        <label id="asPrinc" style="display:flex;gap:var(--s2);align-items:center;margin:var(--s3) 0"><input type="checkbox" name="principal"> Que sea su moto principal (sale seleccionada primero)</label>
        <div id="asNueva" class="hidden"><div class="banner b-info small">Esta placa no está registrada: se creará la moto con estos datos.</div>
          ${photoField('foto_id', null, 'Foto de la moto', 'motorbike')}
          <div class="fgrid">
            <label class="f"><span>Marca</span><input type="text" name="marca"></label>
            <label class="f"><span>Modelo</span><input type="text" name="modelo"></label>
            <label class="f"><span>¿De quién es?</span><select name="propiedad"><option value="propia">Del mensajero</option><option value="empresa">De la empresa</option><option value="alquilada">Alquilada</option></select></label>
            <label class="f"><span>Dueño / arrendador</span><input type="text" name="propietario"></label>
            <label class="f"><span>Vence SOAT</span><input type="date" name="soat_vence"></label>
            <label class="f"><span>Vence tecnomecánica</span><input type="date" name="tecno_vence"></label>
          </div></div>
        <div class="actions"><button type="button" class="btn sec" id="asC">Cancelar</button><button class="btn">Asignar</button></div>
      </form>`);
    const f = b.querySelector('#asf');
    bindPhotoFields(b, 'moto_registro');
    const sync = () => {
      const temp = f.tipo.value === 'temporal';
      b.querySelector('#asFechas').classList.toggle('hidden', !temp);
      b.querySelector('#asPrinc').classList.toggle('hidden', temp);
      if (temp && f.propiedad && !f.propiedad.dataset.touched) f.propiedad.value = 'alquilada';
      if (!opts.userId) return;
      const pl = f.placa.value.replace(/[^A-Za-z0-9]/g, '').toUpperCase(), m = motoList.find(x => x.placa === pl);
      b.querySelector('#asNueva').classList.toggle('hidden', !!m || pl.length < 5);
      b.querySelector('#asInfo').innerHTML = m ? `${esc([m.marca, m.modelo].filter(Boolean).join(' ') || 'Moto registrada')}, ${PROP[m.propiedad]}${m.asignados.length ? ', la usa: ' + m.asignados.map(a => esc(a.nombre)).join(', ') : ''}` : '';
    };
    f.addEventListener('change', e => { if (e.target.name === 'propiedad') e.target.dataset.touched = 1; sync(); });
    if (opts.userId) f.placa.addEventListener('input', sync);
    sync();
    b.querySelector('#asC').onclick = () => (opts.back ? opts.back() : closeModal());
    f.onsubmit = async e => {
      e.preventDefault();
      const data = formData(f);
      data.principal = f.principal.checked; data.foto_id = fotoVal(data.foto_id);
      const uid = opts.userId || Number(data.user_id);
      if (opts.motoId) data.moto_id = opts.motoId;
      try {
        await api('POST', `/api/admin/mensajeros/${uid}/motos`, data);
        toast('Moto asignada'); USERS_CACHE = null;
        if (opts.after) opts.after(); else closeModal();
        if (TAB === 'motos') motos();
      } catch (er) { toast(er.message, 4500); }
    };
  }

  async function showMoto(mid, back, after) {
    const m = await api('GET', '/api/admin/motos/' + mid);
    const again = () => showMoto(mid, back, after);
    const changed = () => { USERS_CACHE = null; if (TAB === 'motos') motos(); after && after(); again(); };
    const b = modal(`${back ? '<button class="btn sm sec back" id="bkM">Volver</button>' : ''}
      <div class="mhead">
        ${m.foto_id ? `<a href="${fotoUrl(m.foto_id)}" target="_blank" rel="noopener"><img class="mbig" src="${thumbUrl(m.foto_id)}" alt=""></a>` : '<span class="mbig none">' + I('motorbike', 'ic-lg') + '</span>'}
        <div style="flex:1;min-width:200px">${plate(m.placa)}
          <h2 style="margin:var(--s2) 0 var(--s1)">${esc([m.marca, m.modelo].filter(Boolean).join(' ') || 'Moto sin marca')}</h2>
          <div class="muted small">${PROP[m.propiedad]}${m.propietario ? ', Dueño: ' + esc(m.propietario) : ''}${m.color ? ', ' + esc(m.color) : ''}${m.sede ? ', ' + esc(m.sede) : ''}</div>
          ${m.notas ? `<div class="small" style="margin-top:var(--s1)">${esc(m.notas)}</div>` : ''}
        </div>
        <div class="pf-act"><button class="btn sm sec" id="mEdit">Editar</button></div>
      </div>
      ${m.por_revisar ? '<div class="banner b-warn">Un mensajero registró esta moto al hacer la inspección. Revisa y completa sus datos (SOAT, tecnomecánica, foto) y toca <b>Guardar</b>.</div>' : ''}
      ${!m.active ? '<div class="banner b-info">Moto inactiva: no se puede asignar.</div>' : ''}
      <div class="mgrid">${m.documentos.map(d => `<div class="pf-doc ${d.estado}"><div class="small muted">${esc(d.label)}</div><b>${d.vence ? fF(d.vence) : '—'}</b><div class="small">${DOC_TXT(d)}</div></div>`).join('')}</div>
      <div class="grid2">
        <section><div class="pf-bar"><h3>Quién la usa</h3>${m.active ? '<button class="btn sm" id="mAsig">+ Asignar</button>' : ''}</div>
          ${m.asignaciones.length ? `<ul class="list pf-list">${m.asignaciones.map(a => `<li><span class="link" data-u="${a.user_id}">${esc(a.nombre)}</span><span>${asigTag(a)}
            <button class="btn sm sec" data-quitar="${a.id}" data-placa="${esc(m.placa)}">Quitar</button></span></li>`).join('')}</ul>` : '<p class="muted small">Nadie la tiene asignada.</p>'}</section>
        <section><h3>Últimas inspecciones con esta moto</h3>
          ${m.inspecciones.length ? `<ul class="list pf-list">${m.inspecciones.map(i => `<li class="click" data-i="${i.id}"><span>${fF(i.fecha)}, ${esc(i.full_name)}${i.moto_origen === 'temporal' ? ' <span class="small muted">(por días)</span>' : i.moto_origen === 'otra' ? ' <span class="small muted">(otra moto)</span>' : ''}</span>${pill(i.resultado)}</li>`).join('')}</ul>` : '<p class="muted small">Todavía no hay inspecciones.</p>'}</section>
      </div>`, true);
    if (back) b.querySelector('#bkM').onclick = back;
    b.querySelector('#mEdit').onclick = () => editMoto(m, changed);
    if (m.active) b.querySelector('#mAsig').onclick = () => asignarDialog({ motoId: m.id, placa: m.placa, after: changed, back: again });
    bindMotoCards(b, changed);
    b.querySelectorAll('[data-u]').forEach(x => x.onclick = () => showProfile(Number(x.dataset.u)));
    b.querySelectorAll('li[data-i]').forEach(x => x.onclick = () => showInspection(x.dataset.i, null, again));
  }

  function editMoto(m, after) {
    const isNew = !m; m = m || { active: true, propiedad: 'propia' };
    const v = k => esc(m[k] || '');
    const sedeOpts = META.sedes.filter(x => x.active || String(x.id) === String(m.sede_id));
    const sedeDef = m.sede_id || SEDE || (sedeOpts.length === 1 ? sedeOpts[0].id : '');
    const b = modal(`<h2>${isNew ? 'Nueva moto' : 'Editar moto ' + esc(m.placa)}</h2>
      <form id="mf" autocomplete="off">
        ${photoField('foto_id', m.foto_id, 'Foto de la moto', 'motorbike')}
        <div class="fgrid">
          <label class="f"><span>Placa *</span><input type="text" name="placa" value="${v('placa')}" required maxlength="8" style="text-transform:uppercase" placeholder="ABC12D"></label>
          <label class="f"><span>Marca</span><input type="text" name="marca" value="${v('marca')}"></label>
          <label class="f"><span>Modelo</span><input type="text" name="modelo" value="${v('modelo')}"></label>
          <label class="f"><span>Color</span><input type="text" name="color" value="${v('color')}"></label>
          <label class="f"><span>¿De quién es?</span><select name="propiedad">${Object.entries(PROP).map(([k, t]) => `<option value="${k}" ${m.propiedad === k ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
          <label class="f"><span>Dueño / arrendador</span><input type="text" name="propietario" value="${v('propietario')}"></label>
          <label class="f"><span>Vence SOAT</span><input type="date" name="soat_vence" value="${v('soat_vence')}"></label>
          <label class="f"><span>Vence tecnomecánica</span><input type="date" name="tecno_vence" value="${v('tecno_vence')}"></label>
          <label class="f"><span>Sede *</span><select name="sede_id" required>${sedeOpts.length > 1 ? '<option value="">Elige la sede…</option>' : ''}${sedeOpts.map(x => `<option value="${x.id}" ${String(x.id) === String(sedeDef) ? 'selected' : ''}>${esc(x.nombre)}</option>`).join('')}</select></label>
        </div>
        <label class="f"><span>Notas</span><textarea name="notas" maxlength="500" rows="2">${v('notas')}</textarea></label>
        ${isNew ? '' : `<label style="display:flex;gap:var(--s2);align-items:center;margin:var(--s2) 0"><input type="checkbox" name="active" ${m.active ? 'checked' : ''}> Moto activa</label>`}
        <div class="actions">${isNew ? '' : '<button type="button" class="btn sm danger" id="delM">Borrar</button><span style="flex:1"></span>'}
          <button type="button" class="btn sec" id="cM">Cancelar</button><button class="btn">${isNew ? 'Crear moto' : 'Guardar'}</button></div>
      </form>`);
    bindPhotoFields(b, 'moto_registro');
    b.querySelector('#cM').onclick = () => (isNew ? closeModal() : showMoto(m.id));
    b.querySelector('#mf').onsubmit = async e => {
      e.preventDefault();
      const data = formData(e.target);
      data.foto_id = fotoVal(data.foto_id);
      if (!isNew) data.active = e.target.active.checked;
      try {
        if (isNew) await api('POST', '/api/admin/motos', data); else await api('PUT', '/api/admin/motos/' + m.id, data);
        toast(isNew ? 'Moto creada' : 'Moto guardada'); USERS_CACHE = null;
        if (isNew) { closeModal(); after && after(); } else after && after();
      } catch (er) { toast(er.message, 4500); }
    };
    if (!isNew) b.querySelector('#delM').onclick = async () => {
      const ok = await ask({ tone: 'danger', icon: 'trash-2', title: `¿Borrar la moto ${m.placa}?`, message: 'Se quita a todos los mensajeros. Si tiene inspecciones, queda inactiva y su historial se conserva.', confirmText: 'Sí, borrar' });
      if (!ok) return;
      try {
        const r = await api('DELETE', '/api/admin/motos/' + m.id);
        closeModal(); toast(r.modo === 'definitivo' ? 'Moto borrada' : 'La moto tenía historial: quedó inactiva', 4000); if (TAB === 'motos') motos();
      } catch (er) { toast(er.message); }
    };
  }

  async function motos() {
    const list = await api('GET', '/api/admin/motos');
    let filtro = '', q = '';
    main.innerHTML = `<div class="bar"><label class="f grow"><span>Buscar</span><input type="search" id="ms" placeholder="Placa, marca o mensajero"></label>
      <button class="btn" id="newM" style="align-self:flex-end">+ Nueva moto</button></div>
      <div class="chips" id="mfil" style="margin-bottom:var(--s3)"></div><div id="ml"></div>`;
    const tests = {
      '': () => true,
      revisar: m => m.por_revisar,
      sinasignar: m => m.active && !m.asignados.length,
      dias: m => m.asignados.some(a => a.tipo === 'temporal'),
      alquiladas: m => m.propiedad === 'alquilada',
      docs: m => m.documentos.some(d => d.estado === 'vencido' || d.estado === 'por_vencer'),
      inactivas: m => !m.active,
    };
    const names = { '': 'Todas', revisar: 'Por revisar', sinasignar: 'Sin asignar', dias: 'Por días', alquiladas: 'Alquiladas', docs: 'Documentos por vencer o vencidos', inactivas: 'Inactivas' };
    const draw = () => {
      $('mfil').innerHTML = Object.keys(names).map(k => { const n = list.filter(tests[k]).length; return k && !n ? '' : `<button class="chip ${filtro === k ? 'on' : ''}" data-f="${k}">${names[k]} (${n})</button>`; }).join('');
      $('mfil').querySelectorAll('[data-f]').forEach(b => b.onclick = () => { filtro = b.dataset.f; draw(); });
      const f = q.toLowerCase();
      const rows = list.filter(tests[filtro]).filter(m => !f || [m.placa, m.marca, m.modelo, m.propietario, ...m.asignados.map(a => a.nombre)].join(' ').toLowerCase().includes(f));
      $('ml').innerHTML = rows.length ? `<div class="mlist">${rows.map(m => `<article class="mcard3 ${m.active ? '' : 'off'}" data-moto="${m.id}">
          ${m.foto_id ? `<img class="mph" src="${thumbUrl(m.foto_id)}" alt="" loading="lazy">` : '<span class="mph none">' + I('motorbike') + '</span>'}
          <div class="mbody"><div class="mtop"><span class="mini-plate">${esc(m.placa)}</span>${m.por_revisar ? '<span class="pill p-bad">Por revisar</span>' : ''}${m.active ? '' : '<span class="pill p-na">Inactiva</span>'}</div>
            <div class="small"><b>${esc([m.marca, m.modelo].filter(Boolean).join(' ') || 'Sin marca')}</b> <span class="muted">· ${PROP[m.propiedad]}</span></div>
            <div class="small muted">${m.asignados.length ? m.asignados.map(a => esc(a.nombre) + (a.tipo === 'temporal' ? ` (${fCorta(a.desde)}–${fCorta(a.hasta)})` : '')).join(', ') : 'Sin asignar'}${multiSede() && m.sede ? ', ' + esc(m.sede) : ''}</div>
            <div class="mdocs">${motoDocs(m)}</div>
            <div class="small muted">Última inspección: ${fF(m.ultima_inspeccion)} ${m.ultimo_resultado ? pill(m.ultimo_resultado) : ''}</div></div>
        </article>`).join('')}</div>` : '<div class="empty">No hay motos con este filtro.</div>';
      $('ml').querySelectorAll('[data-moto]').forEach(c => c.onclick = () => showMoto(Number(c.dataset.moto)));
    };
    $('ms').oninput = e => { q = e.target.value; draw(); };
    $('newM').onclick = () => editMoto(null, motos);
    draw();
  }

  // =====================================================================
  // SELECTOR DE SEDE
  // =====================================================================
  function buildSedeSel() {
    const sel = $('sedeSel'), list = META.sedes.filter(x => x.active);
    try { SEDE = localStorage.getItem('sede_sel') || ''; } catch (e) { SEDE = ''; }
    if (!list.some(x => String(x.id) === SEDE)) SEDE = '';
    if (list.length === 1 && !META.usuario.super_admin) SEDE = String(list[0].id);
    sel.innerHTML = (list.length > 1 || META.usuario.super_admin ? `<option value="">${META.usuario.super_admin ? 'Todas las sedes' : 'Todas mis sedes'}</option>` : '') +
      list.map(x => `<option value="${x.id}">${esc(x.nombre)}</option>`).join('');
    sel.value = SEDE;
    sel.classList.toggle('hidden', list.length < 2 && !META.usuario.super_admin);
    sel.onchange = () => setSede(sel.value);
  }
  function setSede(id) {
    SEDE = id ? String(id) : '';
    try { localStorage.setItem('sede_sel', SEDE); } catch (e) { }
    $('sedeSel').value = SEDE; USERS_CACHE = null;
    toast(SEDE ? `Viendo: ${sedeName(SEDE)}` : 'Viendo todas las sedes', 1800);
    refreshBadge();
    go(TAB === 'sedes' || TAB === 'admins' || TAB === 'ajustes' ? 'resumen' : TAB);
  }
  const refreshBadge = () => api('GET', '/api/admin/alertas?' + qs(RANGE)).then(updateBadge).catch(() => {});
  async function reloadMeta() { META = { ...META, ...(await api('GET', '/api/admin/meta')) }; buildSedeSel(); }

  // =====================================================================
  // SEDES
  // =====================================================================
  async function sedes() {
    const list = await api('GET', '/api/admin/sedes');
    const sup = META.usuario.super_admin;
    main.innerHTML = `<div class="bar"><div><h2 style="margin:0;font-size:var(--fs-4)">Sedes</h2><div class="muted small">${list.filter(x => x.active).length} activa(s)${sup ? '' : ', solo ves las sedes que tienes asignadas'}</div></div>
      <span class="grow"></span>${sup ? '<button class="btn" id="newS">+ Nueva sede</button>' : ''}</div>
      <div class="sedes">${list.map(x => `
        <article class="sede ${x.active ? '' : 'off'}">
          <div class="sede-h"><span class="sede-ic">${I('building-2', 'ic-lg')}</span><div style="flex:1;min-width:0"><h3>${esc(x.nombre)}${x.codigo ? ` <span class="muted small">· ${esc(x.codigo)}</span>` : ''}</h3>
            <div class="muted small">${esc([x.ciudad, x.direccion].filter(Boolean).join(', ') || 'Sin dirección registrada')}</div></div>
            ${x.active ? '' : '<span class="pill p-na">Inactiva</span>'}</div>
          <div class="sede-stats">
            <div><b>${x.mensajeros}</b><span>Mensajeros</span></div>
            <div><b>${h12(x.hora_limite || META.settings.hora_limite)}</b><span>Hora límite${x.hora_limite ? '' : ' (general)'}</span></div>
            <div><b>${x.admins}</b><span>Admins</span></div>
          </div>
          <div class="small sede-info">${x.responsable ? `<div>${esc(x.responsable)}</div>` : ''}${x.telefono ? `<div>${esc(x.telefono)}</div>` : ''}${x.email ? `<div>${esc(x.email)}</div>` : ''}</div>
          <div class="actions" style="justify-content:flex-start">
            ${x.active ? `<button class="btn sm" data-ver="${x.id}">Ver datos</button><button class="btn sm sec" data-pd="${x.id}">Reporte del día</button>` : ''}
            <button class="btn sm sec" data-ed="${x.id}">Editar</button>
          </div>
        </article>`).join('') || '<div class="empty">No hay sedes.</div>'}</div>`;
    if (sup) $('newS').onclick = () => editSede(null, sedes);
    main.querySelectorAll('[data-ver]').forEach(b => b.onclick = () => { TAB = 'resumen'; setSede(b.dataset.ver); });
    main.querySelectorAll('[data-pd]').forEach(b => b.onclick = () => window.open('/imprimir?' + qs({ tipo: 'dia', sede_id: b.dataset.pd }), '_blank', 'noopener'));
    main.querySelectorAll('[data-ed]').forEach(b => b.onclick = () => editSede(list.find(x => String(x.id) === b.dataset.ed), sedes));
  }

  function editSede(x, after) {
    const isNew = !x; x = x || { active: true };
    const sup = META.usuario.super_admin;
    const v = k => esc(x[k] || '');
    const b = modal(`<h2>${isNew ? 'Nueva sede' : 'Editar, ' + esc(x.nombre)}</h2>
      <form id="sdf" autocomplete="off"><div class="fgrid">
        <label class="f"><span>Nombre *</span><input type="text" name="nombre" value="${v('nombre')}" required maxlength="80" placeholder="Ej: Sede Norte"></label>
        <label class="f"><span>Código</span><input type="text" name="codigo" value="${v('codigo')}" maxlength="20" placeholder="Ej: MED-01"></label>
        <label class="f"><span>Ciudad</span><input type="text" name="ciudad" value="${v('ciudad')}" maxlength="80"></label>
        <label class="f"><span>Dirección</span><input type="text" name="direccion" value="${v('direccion')}" maxlength="160"></label>
        <label class="f"><span>Teléfono</span><input type="text" name="telefono" value="${v('telefono')}" maxlength="30" inputmode="tel"></label>
        <label class="f"><span>Correo</span><input type="text" name="email" value="${v('email')}" maxlength="120" inputmode="email"></label>
        <label class="f"><span>Responsable / jefe de sede</span><input type="text" name="responsable" value="${v('responsable')}" maxlength="120"></label>
        <label class="f"><span>Hora límite propia (vacío = general ${h12(META.settings.hora_limite)})</span><input type="time" name="hora_limite" value="${v('hora_limite')}"></label>
      </div>
      ${!isNew && sup ? `<label style="display:flex;gap:var(--s2);align-items:center;margin:var(--s2) 0"><input type="checkbox" name="active" ${x.active ? 'checked' : ''}> Sede activa</label>` : ''}
      ${isNew && sup ? `<fieldset style="border:var(--bw) solid var(--line);border-radius:var(--r-field);padding:var(--s3);margin:var(--s2) 0"><legend>Configuración de liquidación</legend>
        <label class="exo"><input type="radio" name="modo" value="vacia" checked><span>Empezar vacía</span></label>
        <label class="exo"><input type="radio" name="modo" value="copiar"><span>Copiar configuración de otra sede</span></label>
        <div id="cpyBox" class="hidden" style="margin-top:var(--s2)"><label class="f"><span>Copiar de</span><select name="copiar_de">${META.sedes.filter(x => x.active).map(x => `<option value="${x.id}">${esc(x.nombre)}</option>`).join('')}</select></label>
        <p class="small muted">Se copian zonas con sus mínimos y campos, tarifas con su historial, operadores, campos propios y la hora de corte. No se copian mensajeros ni liquidaciones.</p></div></fieldset>` : ''}
      <div class="actions">${!isNew && sup ? '<button type="button" class="btn sm danger" id="delS">Borrar sede</button><span style="flex:1"></span>' : ''}
        <button type="button" class="btn sec" id="cS">Cancelar</button><button class="btn">${isNew ? 'Crear sede' : 'Guardar'}</button></div></form>`);
    b.querySelector('#cS').onclick = closeModal;
    if (isNew && sup) b.querySelectorAll('[name=modo]').forEach(r => r.onchange = () => b.querySelector('#cpyBox').classList.toggle('hidden', r.value !== 'copiar'));
    b.querySelector('#sdf').onsubmit = async e => {
      e.preventDefault();
      const data = formData(e.target);
      if (!isNew && sup) data.active = e.target.active.checked;
      const copiar = isNew && sup && e.target.modo && e.target.modo.value === 'copiar';
      delete data.modo;
      if (!copiar) delete data.copiar_de;
      if (copiar) {
        const de = Number(data.copiar_de), origen = META.sedes.find(x => x.id === de);
        let pv;
        try { pv = await api('GET', '/api/admin/liq/origen-preview?desde=' + de); } catch (er) { return toast(er.message, 4500); }
        const nombres = [...pv.zonas_nuevas, ...pv.zonas_existentes];
        const ok = await ask({ tone: 'info', title: `¿Copiar la configuración de ${origen ? origen.nombre : 'la sede'}?`,
          message: `Se crearán ${nombres.length} zona${nombres.length === 1 ? '' : 's'} (${nombres.slice(0, 8).join(', ')}${nombres.length > 8 ? '…' : ''}), ${pv.tarifas} tarifas con su historial, ${pv.operadores} operadores, ${pv.campos_extra} campos propios y la hora de corte ${h12(pv.hora_corte.despues)}. Después puedes cambiar cada cosa solo en la sede nueva.`,
          confirmText: 'Sí, crear y copiar' });
        if (!ok) return;
      }
      try {
        if (isNew) await api('POST', '/api/admin/sedes', data); else await api('PUT', '/api/admin/sedes/' + x.id, data);
        closeModal(); toast(isNew ? 'Sede creada' : 'Sede actualizada'); await reloadMeta(); after && after();
      } catch (er) { toast(er.message, 4500); }
    };
    if (!isNew && sup) b.querySelector('#delS').onclick = async () => {
      const ok = await ask({ tone: 'danger', icon: 'building-2', title: `¿Borrar ${x.nombre}?`,
        message: 'Solo se puede borrar una sede sin mensajeros. Si tiene inspecciones registradas, se desactiva y su historial se conserva.',
        confirmText: 'Sí, borrar' });
      if (!ok) return;
      try {
        const r = await api('DELETE', '/api/admin/sedes/' + x.id);
        closeModal(); toast(r.modo === 'definitivo' ? 'Sede borrada' : 'La sede tenía historial: quedó desactivada', 4000);
        await reloadMeta(); after && after();
      } catch (er) { toast(er.message, 5000); }
    };
  }

  // =====================================================================
  // ADMINISTRADORES (solo administrador general)
  // =====================================================================
  async function admins() {
    if (!META.usuario.super_admin) return go('resumen');
    const list = await api('GET', '/api/admin/admins');
    main.innerHTML = `<div class="bar"><div><h2 style="margin:0;font-size:var(--fs-4)">Administradores</h2><div class="muted small">Los administradores generales ven todas las sedes; los de sede solo las que tengan asignadas.</div></div>
      <span class="grow"></span><button class="btn" id="newA">+ Nuevo administrador</button></div>
      <section class="card"><div class="tscroll"><table class="t"><thead><tr><th>Administrador</th><th>Usuario</th><th>Alcance</th><th>Último ingreso</th><th>Estado</th></tr></thead>
      <tbody>${list.map(a => `<tr class="click" data-id="${a.id}" style="${a.active ? '' : 'opacity:.55'}">
        <td><div class="who"><span class="av sm">${esc(initials(a.full_name))}</span><b>${esc(a.full_name)}</b>${a.id === META.usuario.id ? ' <span class="muted small">(tú)</span>' : ''}</div></td>
        <td>${esc(a.username)}</td>
        <td>${a.super_admin ? '<span class="pill p-info">General, todas las sedes</span>' : a.sedes.map(id => `<span class="pill p-na">${esc(sedeName(id))}</span>`).join(' ') || '<span class="pill p-bad">Sin sedes</span>'}</td>
        <td class="small">${a.last_login_at ? fF(a.last_login_at) : 'Nunca'}</td>
        <td>${a.active ? '<span class="pill p-ok">Activo</span>' : '<span class="pill p-na">Inactivo</span>'}</td></tr>`).join('')}</tbody></table></div></section>`;
    $('newA').onclick = () => editAdmin(null, admins);
    main.querySelectorAll('tr[data-id]').forEach(tr => tr.onclick = () => editAdmin(list.find(a => String(a.id) === tr.dataset.id), admins));
  }

  function editAdmin(a, after) {
    const isNew = !a; a = a || { active: true, super_admin: false, sedes: SEDE ? [Number(SEDE)] : [] };
    const self = !isNew && a.id === META.usuario.id;
    const v = k => esc(a[k] || '');
    const b = modal(`<h2>${isNew ? 'Nuevo administrador' : 'Editar, ' + esc(a.full_name)}</h2>
      <form id="af" autocomplete="off"><div class="fgrid">
        <label class="f"><span>Nombre completo *</span><input type="text" name="full_name" value="${v('full_name')}" required maxlength="120"></label>
        <label class="f"><span>Usuario de ingreso *</span><input type="text" name="username" value="${v('username')}" required pattern="[A-Za-z0-9._\\-]{3,40}" autocapitalize="none"></label>
        ${isNew ? '<label class="f"><span>Contraseña inicial * (mín. 6)</span><input type="text" name="password" required minlength="6"></label>' : ''}
        <label class="f"><span>Teléfono</span><input type="text" name="telefono" value="${v('telefono')}" inputmode="tel"></label>
      </div>
      <label class="role-opt"><input type="checkbox" name="super_admin" ${a.super_admin ? 'checked' : ''} ${self ? 'disabled' : ''}>
        <span><b>Administrador general</b><br><span class="muted small">Ve y administra todas las sedes, crea sedes y administradores y cambia las reglas generales.</span></span></label>
      <div id="sedeBox" class="${a.super_admin ? 'hidden' : ''}"><div class="small muted" style="margin:var(--s2) 0 var(--s1)">Sedes que puede administrar *</div>
        <div class="daypick">${META.sedes.filter(x => x.active || a.sedes.includes(x.id)).map(x => `<label><input type="checkbox" name="sede" value="${x.id}" ${a.sedes.includes(x.id) ? 'checked' : ''}>${esc(x.nombre)}</label>`).join('')}</div></div>
      ${isNew ? '' : `<label style="display:flex;gap:var(--s2);align-items:center;margin:var(--s3) 0 var(--s2)"><input type="checkbox" name="active" ${a.active ? 'checked' : ''} ${self ? 'disabled' : ''}> Activo</label>`}
      <div class="actions">${isNew || self ? '' : '<button type="button" class="btn sm danger" id="delA">Borrar</button><button type="button" class="btn sm sec" id="pwA">Restablecer contraseña</button><span style="flex:1"></span>'}
        <button type="button" class="btn sec" id="cA">Cancelar</button><button class="btn">${isNew ? 'Crear administrador' : 'Guardar'}</button></div></form>`);
    const f = b.querySelector('#af');
    f.super_admin.onchange = () => b.querySelector('#sedeBox').classList.toggle('hidden', f.super_admin.checked);
    b.querySelector('#cA').onclick = closeModal;
    f.onsubmit = async e => {
      e.preventDefault();
      const data = {
        full_name: f.full_name.value, username: f.username.value, telefono: f.telefono.value,
        super_admin: self ? true : f.super_admin.checked, active: self ? true : (f.active ? f.active.checked : true),
        sedes: [...f.querySelectorAll('input[name=sede]:checked')].map(x => Number(x.value)),
      };
      if (isNew) data.password = f.password.value;
      if (!data.super_admin && !data.sedes.length) return toast('Elige al menos una sede');
      try {
        if (isNew) await api('POST', '/api/admin/admins', data); else await api('PUT', '/api/admin/admins/' + a.id, data);
        closeModal(); toast(isNew ? `Administrador creado. Usuario: ${data.username}` : 'Cambios guardados', 4000); after && after();
      } catch (er) { toast(er.message, 4500); }
    };
    if (!isNew && !self) {
      b.querySelector('#pwA').onclick = async () => {
        const p = await ask({ tone: 'info', title: 'Restablecer contraseña', message: `Nueva contraseña para ${a.full_name}. Se cerrarán sus sesiones abiertas.`,
          input: { label: 'Nueva contraseña (mín. 6 caracteres)', type: 'text' }, validate: v => v.length < 6 ? 'Debe tener al menos 6 caracteres' : '', confirmText: 'Guardar contraseña' });
        if (!p) return;
        try { await api('POST', `/api/admin/admins/${a.id}/password`, { password: p }); toast('Contraseña restablecida'); } catch (er) { toast(er.message); }
      };
      b.querySelector('#delA').onclick = async () => {
        const ok = await ask({ tone: 'danger', icon: 'trash-2', title: `¿Borrar a ${a.full_name}?`, message: 'Ya no podrá ingresar al panel.', confirmText: 'Sí, borrar' });
        if (!ok) return;
        try { await api('DELETE', '/api/admin/admins/' + a.id); closeModal(); toast('Administrador borrado'); after && after(); } catch (er) { toast(er.message, 4500); }
      };
    }
  }

  // ---------- inicio ----------
  (async () => {
    try {
      META = await api('GET', '/api/admin/meta');
      if (window.RP_UI) RP_UI.setUser(META.usuario.username);
      RANGE.to = META.hoy.date; RANGE.from = addDays(META.hoy.date, -29);
      const misSedes = META.sedes.filter(x => x.active).map(x => x.nombre);
      $('clock').textContent = `${META.usuario.nombre}, ${META.usuario.super_admin ? 'Administrador general' : (misSedes.length === 1 ? misSedes[0] : 'Admin de ' + misSedes.length + ' sedes')}, hora Colombia ${h12(META.hoy.hhmm)}`;
      if (META.usuario.super_admin) $('tabAdmins').classList.remove('hidden');
      buildSedeSel();
      const t = location.hash.slice(1);
      go(TABS.includes(t) && (t !== 'admins' || META.usuario.super_admin) ? t : 'resumen');
      refreshBadge();
    } catch (e) { main.innerHTML = `<div class="banner b-bad">${esc(e.message)}</div>`; }
  })();
})();
