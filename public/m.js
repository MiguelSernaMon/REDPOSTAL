/* Formulario del mensajero. JS ES5 sin dependencias para que funcione en celulares viejos. */
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var ME = null, CHECKS = [], DRAFT_KEY = '', sending = false;
  var TIPOS = ['No Aplica', 'Menor', 'Crítico'];
  function ic(n, cls) { return window.RP_ICONS ? window.RP_ICONS.svg(n, cls) : ''; }

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function toast(msg, ms) {
    var t = document.createElement('div'); t.className = 'toast'; t.textContent = msg; document.body.appendChild(t);
    setTimeout(function () { t.parentNode && t.parentNode.removeChild(t); }, ms || 3000);
  }
  function api(method, url, body) {
    return fetch(url, {
      method: method, credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined
    }).then(function (r) {
      if (r.status === 401) { location.replace('/login'); throw new Error('Sesión expirada'); }
      return r.json().then(function (j) { if (!r.ok) { var e = new Error(j.error || 'Error'); e.status = r.status; e.data = j; throw e; } return j; });
    });
  }
  function fmtFecha(f) {
    var d = f.split('-'), m = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
    return Number(d[2]) + ' ' + m[Number(d[1]) - 1] + ' ' + d[0];
  }
  function h12(hhmm) { var p = hhmm.split(':'), h = +p[0]; return (h % 12 || 12) + ':' + p[1] + (h < 12 ? ' a.m.' : ' p.m.'); }
  function pillFor(res) { return res === 'Apto' ? 'p-ok' : res === 'No Apto' ? 'p-bad' : res ? 'p-warn' : 'p-na'; }

  // ---------- Carga inicial ----------
  api('GET', '/api/me').then(function (j) {
    ME = j; CHECKS = j.checks;
    if (window.RP_UI) RP_UI.setUser(j.user.username);
    $('hdr').firstChild.nodeValue = j.user.nombre;
    $('sub').textContent = (j.user.sede ? j.user.sede + ', ' : '') + fmtFecha(j.hoy.fecha) + ', límite ' + h12(j.hoy.hora_limite);
    DRAFT_KEY = 'insp_' + j.user.id + '_' + j.hoy.fecha;
    if (j.hoy.inspeccion) showDone(j.hoy.inspeccion, true);
    else { renderStatus(); renderForm(); }
    if (j.liquidacion && j.liquidacion.activa) initTabs();
  }).catch(function (e) {
    $('status').innerHTML = '<div class="banner b-bad">No se pudo cargar. ' + esc(e.message === 'Failed to fetch' ? 'Revisa tu conexión.' : e.message) + ' <button class="btn sm sec" id="retry">Reintentar</button></div>';
    $('retry').addEventListener('click', function () { location.reload(); });
  });

  function renderStatus() {
    var h = ME.hoy, html = '';
    if (!h.laboral) html = '<div class="banner b-info">' + ic('info') + '<span>Hoy ' + (h.festivo ? 'es festivo (' + esc(h.festivo) + ')' : 'no es día laboral') + '. Si vas a operar, igual diligencia la inspección.</span></div>';
    else if (h.hora > h.hora_limite) html = '<div class="banner b-warn">' + ic('clock') + '<span>Ya pasó la hora límite (' + h12(h.hora_limite) + '). Envíala ya: quedará registrada como tardía.</span></div>';
    else html = '<div class="banner b-info">' + ic('info') + '<span>Revisa tu moto antes de salir y envía antes de las <b>' + h12(h.hora_limite) + '</b>.</span></div>';
    $('status').innerHTML = html;
  }

  // ---------- Formulario ----------
  function renderForm() {
    var u = ME.user, groups = [], gmap = {}, i, html = '';
    for (i = 0; i < CHECKS.length; i++) {
      var g = CHECKS[i].group;
      if (!gmap[g]) { gmap[g] = []; groups.push(g); }
      gmap[g].push(CHECKS[i]);
    }
    var motos = ME.motos || [];
    html += '<section class="card" id="motoSec"><h2><span class="n">1</span>¿Qué moto usas hoy?</h2>' +
      (motos.length ? '' : '<div class="banner b-info small" style="margin-top:0">No tienes moto asignada. Toca <b>Otra moto</b> y escribe la placa.</div>') +
      '<div class="motos">' + motos.map(function (m) {
        var tag = m.tipo === 'temporal' ? '<span class="mtag t">' + (m.propiedad === 'alquilada' ? 'Alquilada' : 'Prestada') + ' hasta ' + fmtFecha(m.hasta) + '</span>'
          : m.principal && motos.length > 1 ? '<span class="mtag">Principal</span>' : '';
        return '<input type="radio" name="moto" id="mo_' + m.id + '" value="' + m.id + '">' +
          '<label class="mcard" for="mo_' + m.id + '">' +
          (m.foto_id ? '<img class="mimg" src="/api/fotos/' + m.foto_id + '?t=1" alt="" loading="lazy">' : '<span class="mimg ph">' + ic('motorbike', 'ic-lg') + '</span>') +
          '<span class="minfo"><span class="plate-s">' + esc(m.placa) + '</span><span class="mname">' + esc([m.marca, m.modelo].filter(Boolean).join(' ') || 'Moto') + '</span>' + tag + '</span>' +
          '<span class="mchk">' + ic('check', 'ic-sm') + '</span></label>';
      }).join('') +
      '<input type="radio" name="moto" id="mo_otra" value="otra"><label class="mcard otra" for="mo_otra"><span class="mimg ph">' + ic('plus', 'ic-lg') + '</span>' +
      '<span class="minfo"><b>Otra moto</b><span class="mname">Alquilada o prestada</span></span><span class="mchk">' + ic('check', 'ic-sm') + '</span></label>' +
      '</div>' +
      '<div id="otraBox" class="hidden" style="margin-top:var(--s3)">' +
      '<label class="f"><span>Placa *</span><input type="text" name="o_placa" autocapitalize="characters" maxlength="8" placeholder="ABC12D"></label>' +
      '<div class="row2"><label class="f"><span>Marca</span><input type="text" name="o_marca" maxlength="40"></label>' +
      '<label class="f"><span>Modelo</span><input type="text" name="o_modelo" maxlength="40" inputmode="numeric"></label></div>' +
      '<div class="seg" style="grid-template-columns:1fr 1fr;margin-bottom:var(--s3)">' +
      '<input type="radio" name="o_tipo" id="ot_a" value="alquilada" checked><label class="m" for="ot_a">Alquilada</label>' +
      '<input type="radio" name="o_tipo" id="ot_p" value="prestada"><label class="a" for="ot_p">Prestada</label></div>' +
      '<label class="f"><span>¿De quién es? (opcional)</span><input type="text" name="o_prop" maxlength="120" placeholder="Nombre del dueño o empresa"></label>' +
      '</div>' + (u.area ? '<div class="muted small" style="margin-top:var(--s2)">Área / Proceso: ' + esc(u.area) + '</div>' : '') + '</section>';

    for (i = 0; i < groups.length; i++) {
      var items = gmap[groups[i]];
      html += '<section class="card" data-g="' + i + '"><h2><span class="n">' + (i + 2) + '</span>' + esc(groups[i]) +
        '<button type="button" class="act" data-all="' + i + '">Todo cumple</button></h2>';
      for (var k = 0; k < items.length; k++) {
        var c = items[k], n = 'c_' + c.key;
        html += '<div class="chk" id="row_' + c.key + '"><div class="lb">' + esc(c.label) + (c.critical ? ' <span class="crit">CRÍTICO</span>' : '') + '</div>' +
          '<div class="seg">' +
          '<input type="radio" name="' + n + '" id="' + n + '_c" value="Cumple"><label class="c" for="' + n + '_c">Cumple</label>' +
          '<input type="radio" name="' + n + '" id="' + n + '_x" value="No Cumple"><label class="x" for="' + n + '_x">No cumple</label>' +
          '<input type="radio" name="' + n + '" id="' + n + '_a" value="No Aplica"><label class="a" for="' + n + '_a">N/A</label>' +
          '</div></div>';
      }
      html += '</section>';
    }
    var nx = groups.length + 2;
    html += '<section class="card" id="fotoSec"><h2><span class="n">' + nx + '</span>Fotos</h2>' +
      '<div class="phgrid"><div class="phs" id="ph_moto"></div><div class="phs" id="ph_selfie"></div></div>' +
      '<div id="ph_dano" class="hidden"></div>' +
      '<input type="file" accept="image/*" capture="environment" id="in_moto" class="hfile">' +
      '<input type="file" accept="image/*" capture="user" id="in_selfie" class="hfile">' +
      '<input type="file" accept="image/*" capture="environment" id="in_dano" class="hfile">' +
      '</section>';
    nx++;
    html += '<section class="card" id="hallSec"><h2><span class="n">' + nx + '</span>Hallazgos</h2>' +
      '<div id="fallas" class="muted small" style="margin-bottom:var(--s2)">Sin hallazgos por ahora.</div>' +
      '<div id="tipoBox" class="hidden"><div class="small muted" style="margin-bottom:var(--s1)">Tipo de hallazgo</div>' +
      '<div class="seg" style="grid-template-columns:1fr 1fr;margin-bottom:var(--s3)">' +
      '<input type="radio" name="tipo" id="t_m" value="Menor"><label class="m" for="t_m">Menor</label>' +
      '<input type="radio" name="tipo" id="t_c" value="Crítico"><label class="x" for="t_c">Crítico</label></div></div>' +
      '<label class="f"><span>Describe el hallazgo (opcional)</span><textarea name="hallazgo" maxlength="1000" placeholder="Ej: llanta trasera con desgaste"></textarea></label>' +
      '</section>' +
      '<section class="card"><h2><span class="n">' + (nx + 1) + '</span>Cierre</h2>' +
      '<label class="f"><span>Observaciones (opcional)</span><textarea name="observaciones" maxlength="1000"></textarea></label>' +
      '<label class="f"><span>Responsable de inspección</span><input type="text" name="responsable" value="' + esc(u.responsable) + '" maxlength="120"></label>' +
      '</section>';
    var f = $('form');
    f.innerHTML = html;
    f.classList.remove('hidden');
    $('foot').classList.remove('hidden');
    restoreDraft();
    if (!f.querySelector('input[name=moto]:checked')) {
      var first = motos.length === 1 ? $('mo_' + motos[0].id) : !motos.length ? $('mo_otra') : null;
      if (!first) for (var p = 0; p < motos.length; p++) if (motos[p].principal) first = $('mo_' + motos[p].id);
      if (first) first.checked = true;
    }
    ['moto', 'selfie', 'dano'].forEach(function (k) {
      $('in_' + k).addEventListener('change', function (e) { var fl = e.target.files && e.target.files[0]; e.target.value = ''; if (fl) takePhoto(k, fl); });
    });
    f.addEventListener('change', onChange);
    f.addEventListener('input', debounce(saveDraft, 400));
    f.addEventListener('click', function (e) {
      var g = e.target.getAttribute && e.target.getAttribute('data-all');
      if (g == null) return;
      var sec = f.querySelector('section[data-g="' + g + '"]'), ins = sec.querySelectorAll('input[value="Cumple"]');
      for (var j = 0; j < ins.length; j++) ins[j].checked = true;
      onChange();
    });
    $('send').addEventListener('click', submit);
    onChange();
  }

  function debounce(fn, ms) { var t; return function () { clearTimeout(t); t = setTimeout(fn, ms); }; }

  function collect() {
    var f = $('form'), checks = {}, i, answered = 0;
    for (i = 0; i < CHECKS.length; i++) {
      var sel = f.querySelector('input[name="c_' + CHECKS[i].key + '"]:checked');
      if (sel) { checks[CHECKS[i].key] = sel.value; answered++; }
    }
    var tipo = f.querySelector('input[name="tipo"]:checked');
    var mo = f.querySelector('input[name="moto"]:checked'), ot = f.querySelector('input[name="o_tipo"]:checked');
    return {
      moto: mo ? mo.value : '',
      otra_moto: { placa: f.o_placa.value.replace(/[^A-Za-z0-9]/g, '').toUpperCase(), marca: f.o_marca.value.trim(), modelo: f.o_modelo.value.trim(),
        alquilada: !ot || ot.value === 'alquilada', propietario: f.o_prop.value.trim() },
      checks: checks, answered: answered, tipo_hallazgo: tipo ? tipo.value : 'No Aplica',
      hallazgo: f.hallazgo.value.trim(), observaciones: f.observaciones.value.trim(), responsable: f.responsable.value.trim()
    };
  }

  // Misma lógica del servidor (criterios del formato)
  function evaluate(d) {
    var fallas = [], criticas = [], i;
    for (i = 0; i < CHECKS.length; i++) if (d.checks[CHECKS[i].key] === 'No Cumple') {
      fallas.push(CHECKS[i]); if (CHECKS[i].critical) criticas.push(CHECKS[i]);
    }
    var auto = criticas.length ? 'Crítico' : fallas.length ? 'Menor' : 'No Aplica';
    var tipo = TIPOS.indexOf(d.tipo_hallazgo) > TIPOS.indexOf(auto) ? d.tipo_hallazgo : auto;
    return { fallas: fallas, criticas: criticas, tipo: tipo, auto: auto,
      resultado: tipo === 'Crítico' ? 'No Apto' : tipo === 'Menor' ? 'Apto con Observaciones' : 'Apto' };
  }

  // Tipo de hallazgo elegido por el mensajero (solo aplica cuando no hay fallas críticas)
  var manualTipo = 'Menor';

  function onChange(e) {
    if (e && e.target && e.target.name === 'tipo' && !e.target.disabled) manualTipo = e.target.value;
    var d = collect(), tc = $('t_c'), tm = $('t_m');
    // 1. Severidad automática según los ítems (sin tener en cuenta los radios)
    d.tipo_hallazgo = 'No Aplica';
    var auto = evaluate(d).auto;
    // 2. Sincroniza los radios: crítico forzado, o la elección del mensajero
    if (auto === 'Crítico') { tc.checked = true; tm.disabled = true; }
    else if (auto === 'Menor') { tm.disabled = false; (manualTipo === 'Crítico' ? tc : tm).checked = true; }
    else { tm.disabled = false; tc.checked = false; tm.checked = false; }
    // 3. Resultado final con los radios ya actualizados
    d.tipo_hallazgo = auto === 'No Aplica' ? 'No Aplica' : (tc.checked ? 'Crítico' : 'Menor');
    var ev = evaluate(d);
    $('cnt').textContent = d.answered + '/' + CHECKS.length;
    var done = d.answered === CHECKS.length;
    $('res').className = 'pill ' + (done ? pillFor(ev.resultado) : 'p-na');
    $('res').textContent = done ? ev.resultado.toUpperCase() : 'Faltan ' + (CHECKS.length - d.answered);
    for (var i = 0; i < CHECKS.length; i++) if (d.checks[CHECKS[i].key]) $('row_' + CHECKS[i].key).classList.remove('miss');
    $('otraBox').classList.toggle('hidden', d.moto !== 'otra');
    if (d.moto) $('motoSec').classList.remove('miss');
    SHOW_DANO = ev.fallas.length > 0;
    renderPhotos();
    if (ev.fallas.length) {
      $('fallas').innerHTML = '<b style="color:var(--bad)">No cumple:</b> ' + ev.fallas.map(function (c) { return esc(c.label); }).join(', ');
      $('tipoBox').classList.remove('hidden');
    } else {
      $('fallas').textContent = 'Sin hallazgos por ahora.';
      $('tipoBox').classList.add('hidden');
    }
    saveDraft();
  }

  // ---------- Fotos: se comprimen en el celular (máx. 1024 px) y se suben al tomarlas ----------
  var PH = { moto: null, selfie: null, dano: [] }, SHOW_DANO = false;
  var PH_TXT = { moto: ['camera', 'Foto de la moto', 'Que se vea la placa'], selfie: ['user', 'Tu foto', 'Una foto de tu cara'] };
  function phId(x) { return x && x.id ? x.id : null; }
  function phDraft(x) { return x ? (x.id ? { id: x.id } : x.data ? { data: x.data } : null) : null; }
  function phLoad(x, tipo) { return x && (x.id || x.data) ? { id: x.id || null, data: x.data || null, tipo: tipo } : null; }
  function phSrc(x) { return x.data || x.url || '/api/fotos/' + x.id + '?t=1'; }

  function compress(file, cb) {
    var url = (window.URL || window.webkitURL).createObjectURL(file), img = new Image();
    img.onload = function () {
      try {
        var max = 1280, w = img.naturalWidth || img.width, h = img.naturalHeight || img.height, k = Math.min(1, max / Math.max(w, h));
        var c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(h * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        (window.URL || window.webkitURL).revokeObjectURL(url);
        cb(null, c.toDataURL('image/jpeg', 0.72)); // el servidor la optimiza (WebP) con sharp
      } catch (e) { cb(e); }
    };
    img.onerror = function () { cb(new Error('No se pudo leer la foto')); };
    img.src = url;
  }
  function toBlob(dataUrl) {
    var b = atob(dataUrl.split(',')[1]), a = new Uint8Array(b.length);
    for (var i = 0; i < b.length; i++) a[i] = b.charCodeAt(i);
    return new Blob([a], { type: 'image/jpeg' });
  }
  function upload(x) {
    if (x.id) return Promise.resolve(x);
    if (x.p) return x.p;
    x.err = false; x.p = fetch('/api/fotos?tipo=' + x.tipo, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': x.blob ? (x.blob.type || 'application/octet-stream') : 'image/jpeg' }, body: x.blob || toBlob(x.data) })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'No se pudo subir la foto'); return j; }); })
      .then(function (j) { x.id = j.id; x.p = null; x.blob = null; renderPhotos(); saveDraft(); return x; },
        function (e) { x.p = null; x.err = true; renderPhotos(); throw e; });
    renderPhotos();
    return x.p;
  }
  function uploadPending() {
    var list = [PH.moto, PH.selfie].concat(SHOW_DANO ? PH.dano : []).filter(function (x) { return x && !x.id; });
    return list.reduce(function (p, x) { return p.then(function () { return upload(x); }); }, Promise.resolve());
  }
  function takePhoto(kind, file) {
    toast('Procesando foto…', 1200);
    compress(file, function (err, data) {
      // Si el celular no puede reducirla, se envía el original y el servidor la optimiza
      var x = err ? { blob: file, url: (window.URL || window.webkitURL).createObjectURL(file), id: null, tipo: kind } : { data: data, id: null, tipo: kind };
      if (kind === 'dano') { if (PH.dano.length >= 3) return toast('Máximo 3 fotos del daño'); PH.dano.push(x); }
      else { PH[kind] = x; $('ph_' + kind).classList.remove('miss'); }
      renderPhotos(); saveDraft();
      upload(x).catch(function () { /* se reintenta al enviar */ });
    });
  }
  function slotHtml(kind, x, req) {
    var t = PH_TXT[kind];
    if (!x) return '<label for="in_' + kind + '" class="phbtn"><span class="phi">' + ic(t[0], 'ic-lg') + '</span><b>' + t[1] + (req ? ' *' : '') + '</b><span class="small muted">' + t[2] + '</span></label>';
    var st = x.id ? '<span class="phst ok">Guardada</span>' : x.err ? '<span class="phst bad">Sin señal, se sube al enviar</span>' : '<span class="phst">Subiendo…</span>';
    return '<label for="in_' + kind + '" class="phimg"><img src="' + phSrc(x) + '" alt=""><span class="phcap">' + t[1] + '</span></label>' + st +
      '<label for="in_' + kind + '" class="phchg">Cambiar</label>';
  }
  function renderPhotos() {
    if (!$('ph_moto')) return;
    $('ph_moto').innerHTML = slotHtml('moto', PH.moto, ME.fotos.moto);
    $('ph_selfie').innerHTML = slotHtml('selfie', PH.selfie, ME.fotos.selfie);
    var dz = $('ph_dano');
    dz.classList.toggle('hidden', !SHOW_DANO);
    dz.innerHTML = '<div class="small" style="margin:var(--s3) 0 var(--s2)"><b>Fotos de lo que está malo</b> <span class="muted">(opcional, hasta 3)</span></div><div class="phrow">' +
      PH.dano.map(function (x, i) {
        return '<span class="phmini"><img src="' + phSrc(x) + '" alt=""><button type="button" class="phx" data-rm="' + i + '" aria-label="Quitar">' + ic('x') + '</button>' +
          (x.id ? '' : '<i>' + (x.err ? '!' : '…') + '</i>') + '</span>';
      }).join('') + (PH.dano.length < 3 ? '<label for="in_dano" class="phadd">' + ic('plus') + '<span>Agregar</span></label>' : '') + '</div>';
    var rms = dz.querySelectorAll('[data-rm]');
    for (var i = 0; i < rms.length; i++) rms[i].onclick = function () { PH.dano.splice(Number(this.getAttribute('data-rm')), 1); renderPhotos(); saveDraft(); };
  }
  function needPhoto(kind, msg) {
    toast(msg); $('ph_' + kind).classList.add('miss'); $('fotoSec').scrollIntoView({ block: 'center' });
  }

  // ---------- Borrador local (por si se cae la señal) ----------
  function saveDraft() {
    if (!DRAFT_KEY) return;
    var d = collect(); delete d.answered; d.tipo_manual = manualTipo;
    d.fotos = { moto: phDraft(PH.moto), selfie: phDraft(PH.selfie), dano: PH.dano.map(phDraft) };
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify(d)); }
    catch (e) { // sin espacio: guarda sin las imágenes pendientes
      try { d.fotos = { moto: phId(PH.moto), selfie: phId(PH.selfie), dano: PH.dano.map(phId) }; localStorage.setItem(DRAFT_KEY, JSON.stringify(d)); } catch (e2) { }
    }
  }
  function restoreDraft() {
    var raw; try { raw = localStorage.getItem(DRAFT_KEY); } catch (e) { }
    if (!raw) return;
    try {
      var d = JSON.parse(raw), f = $('form');
      ['hallazgo', 'observaciones', 'responsable'].forEach(function (k) { if (d[k]) f[k].value = d[k]; });
      if (d.moto && $(d.moto === 'otra' ? 'mo_otra' : 'mo_' + d.moto)) $(d.moto === 'otra' ? 'mo_otra' : 'mo_' + d.moto).checked = true;
      if (d.otra_moto) {
        f.o_placa.value = d.otra_moto.placa || ''; f.o_marca.value = d.otra_moto.marca || ''; f.o_modelo.value = d.otra_moto.modelo || '';
        f.o_prop.value = d.otra_moto.propietario || ''; $(d.otra_moto.alquilada === false ? 'ot_p' : 'ot_a').checked = true;
      }
      if (d.fotos) {
        PH.moto = phLoad(d.fotos.moto, 'moto'); PH.selfie = phLoad(d.fotos.selfie, 'selfie');
        PH.dano = (d.fotos.dano || []).map(function (x) { return phLoad(x, 'dano'); }).filter(Boolean);
        [PH.moto, PH.selfie].concat(PH.dano).forEach(function (x) { if (x && !x.id) upload(x).catch(function () { }); });
      }
      for (var k in d.checks) { var el = $('c_' + k + '_' + ({ 'Cumple': 'c', 'No Cumple': 'x', 'No Aplica': 'a' })[d.checks[k]]); if (el) el.checked = true; }
      if (d.tipo_manual === 'Crítico' || d.tipo_manual === 'Menor') manualTipo = d.tipo_manual;
    } catch (e) { }
  }
  function clearDrafts() {
    try { for (var i = localStorage.length - 1; i >= 0; i--) { var k = localStorage.key(i); if (k && k.indexOf('insp_') === 0) localStorage.removeItem(k); } } catch (e) { }
  }

  // ---------- Envío ----------
  function submit() {
    if (sending) return;
    var d = collect();
    if (!d.moto) { toast('Elige la moto que usas hoy'); $('motoSec').classList.add('miss'); $('motoSec').scrollIntoView({ block: 'start' }); return; }
    if (d.moto === 'otra' && d.otra_moto.placa.length < 5) { toast('Escribe la placa de la moto'); $('form').o_placa.focus(); return; }
    if (d.answered < CHECKS.length) {
      var first = null;
      for (var i = 0; i < CHECKS.length; i++) if (!d.checks[CHECKS[i].key]) { $('row_' + CHECKS[i].key).classList.add('miss'); if (!first) first = $('row_' + CHECKS[i].key); }
      toast('Faltan ' + (CHECKS.length - d.answered) + ' ítems por responder');
      first.scrollIntoView({ block: 'center' });
      return;
    }
    if (ME.fotos.moto && !PH.moto) return needPhoto('moto', 'Falta la foto de la moto');
    if (ME.fotos.selfie && !PH.selfie) return needPhoto('selfie', 'Falta tu foto');
    var ev = evaluate(d);
    if (ev.resultado === 'No Apto') {
      return uiDialog({
        tone: 'danger', icon: 'octagon-alert', title: 'La moto queda NO APTA',
        message: ev.criticas.length ? 'Estas fallas no te permiten salir a ruta:' : 'Marcaste un hallazgo crítico. No debes salir a ruta hasta corregirlo.',
        items: ev.criticas.map(function (c) { return c.label; }),
        cancelText: 'Revisar de nuevo', confirmText: 'Enviar inspección'
      }, function (ok) { if (ok) send(d); });
    }
    send(d);
  }

  function send(d) {
    sending = true; $('send').disabled = true; $('send').textContent = 'Enviando…';
    delete d.answered;
    uploadPending().then(function () {
      var body = {
        checks: d.checks, tipo_hallazgo: d.tipo_hallazgo, hallazgo: d.hallazgo, observaciones: d.observaciones, responsable: d.responsable,
        moto_id: d.moto !== 'otra' ? Number(d.moto) : null, otra_moto: d.moto === 'otra' ? d.otra_moto : null,
        foto_moto_id: phId(PH.moto), foto_selfie_id: phId(PH.selfie), fotos_dano: SHOW_DANO ? PH.dano.map(phId).filter(Boolean) : []
      };
      return api('POST', '/api/inspecciones', body);
    }).then(function (j) {
      clearDrafts(); showDone(j.inspeccion, false, j.fallas);
    }).catch(function (e) {
      if (e.status === 409 && e.data && e.data.inspeccion) { clearDrafts(); return showDone(e.data.inspeccion, true); }
      var offline = e.message === 'Failed to fetch' || !navigator.onLine;
      if (!offline) return uiDialog({ tone: 'warn', title: 'No se pudo enviar', message: e.message, cancelText: null, confirmText: 'Entendido' });
      uiDialog({ tone: 'warn', icon: 'info', title: 'Sin señal', message: 'Tu inspección quedó guardada en el teléfono. Se enviará sola cuando vuelva la conexión, o toca Enviar de nuevo.', cancelText: null, confirmText: 'Entendido' });
      window.addEventListener('online', function once() { window.removeEventListener('online', once); if (!sending) { toast('Conexión recuperada. Enviando…'); send(d); } });
    }).then(function () { sending = false; $('send').disabled = false; $('send').textContent = 'Enviar'; });
  }

  function showDone(insp, ya, fallas) {
    $('form').classList.add('hidden'); $('foot').classList.add('hidden'); $('status').innerHTML = '';
    var res = insp.resultado, ico = res === 'Apto' ? 'circle-check' : res === 'No Apto' ? 'octagon-alert' : 'info';
    var msg = res === 'Apto' ? '¡Buen viaje! Maneja con precaución.'
      : res === 'No Apto' ? '<b>No salgas a ruta.</b> Informa de inmediato a tu responsable para corregir la moto.'
      : 'Puedes operar, pero programa la corrección de los hallazgos.';
    $('done').classList.remove('ok', 'warn', 'bad'); $('done').classList.add(res === 'Apto' ? 'ok' : res === 'No Apto' ? 'bad' : 'warn');
    $('done').innerHTML = '<div class="ico">' + ic(ico, 'ic-lg') + '</div><h2>' + (ya ? 'Inspección de hoy registrada' : 'Inspección enviada') + '</h2>' +
      '<p><span class="pill ' + pillFor(res) + '" style="font-size:var(--fs-3);padding:var(--s2) var(--s3)">' + esc(res.toUpperCase()) + '</span></p>' +
      '<p>' + msg + '</p>' +
      (fallas && fallas.length ? '<p class="small" style="color:var(--bad)">No cumple: ' + esc(fallas.join(', ')) + '</p>' : '') +
      '<p class="muted small">Registrada a las ' + h12(insp.hora_local) + (insp.tarde ? ', <b style="color:var(--warn)">fuera de la hora límite</b>' : ', a tiempo') + '</p>' +
      (ME && ME.liquidacion && ME.liquidacion.activa ? '<p style="margin-top:var(--s4)"><button type="button" class="btn sec" id="goLiq">Al final del día: hacer mi liquidación</button></p>' : '');
    $('done').classList.remove('hidden');
    if ($('goLiq')) $('goLiq').addEventListener('click', function () { showTab('liq'); });
    window.scrollTo(0, 0);
  }

  // ---------- Pestañas: inspección / liquidación (solo si la sede tiene liquidación) ----------
  var TAB = 'insp', liqLoaded = false, footWas = false;
  function initTabs() {
    $('mtabs').classList.remove('hidden');
    var bs = $('mtabs').getElementsByTagName('button');
    for (var i = 0; i < bs.length; i++) bs[i].addEventListener('click', function () { showTab(this.getAttribute('data-tab')); });
    if (location.hash === '#liq') showTab('liq');
  }
  function showTab(t) {
    if (t === TAB) return;
    TAB = t;
    var bs = $('mtabs').getElementsByTagName('button');
    for (var i = 0; i < bs.length; i++) { var on = bs[i].getAttribute('data-tab') === t; bs[i].className = on ? 'on' : ''; bs[i].setAttribute('aria-selected', on); }
    var insp = ['status', 'form', 'done'];
    if (t === 'liq') {
      footWas = !$('foot').classList.contains('hidden');
      insp.forEach(function (id) { $(id).setAttribute('data-was', $(id).classList.contains('hidden') ? '0' : '1'); $(id).classList.add('hidden'); });
      $('foot').classList.add('hidden');
      $('liq').classList.remove('hidden');
      if (!liqLoaded) {
        liqLoaded = true;
        $('liq').innerHTML = '<div class="card"><p class="muted">Cargando liquidación…</p></div>';
        var sc = document.createElement('script'); sc.src = '/liq-m.js?v=10';
        sc.onerror = function () { liqLoaded = false; $('liq').innerHTML = '<div class="banner b-bad">No se pudo cargar. Revisa tu conexión.</div>'; };
        document.body.appendChild(sc);
      } else if (window.LIQ_M) window.LIQ_M.show();
      try { history.replaceState(null, '', '#liq'); } catch (e) { }
    } else {
      $('liq').classList.add('hidden');
      if (window.LIQ_M) window.LIQ_M.hide();
      insp.forEach(function (id) { if ($(id).getAttribute('data-was') === '1') $(id).classList.remove('hidden'); });
      if (footWas) $('foot').classList.remove('hidden');
      try { history.replaceState(null, '', location.pathname); } catch (e) { }
    }
    window.scrollTo(0, 0);
  }
  // Utilidades compartidas con liq-m.js
  window.MAPP = { api: api, esc: esc, toast: toast, compress: compress, toBlob: toBlob, fmtFecha: fmtFecha, h12: h12, me: function () { return ME; }, tab: function () { return TAB; } };

  // ---------- Menú ----------
  $('menuBtn').addEventListener('click', function () { $('menu').classList.toggle('hidden'); });
  $('outBtn').addEventListener('click', function () { api('POST', '/api/logout', {}).then(function () { location.replace('/login'); }); });
  $('pwBtn').addEventListener('click', function () { $('pwForm').classList.toggle('hidden'); });
  $('histBtn').addEventListener('click', function () {
    var h = $('hist');
    if (!h.classList.contains('hidden')) return h.classList.add('hidden');
    h.innerHTML = '<p class="muted small">Cargando…</p>'; h.classList.remove('hidden');
    api('GET', '/api/mis-inspecciones').then(function (rows) {
      h.innerHTML = rows.length ? '<ul class="list">' + rows.map(function (r) {
        return '<li><span>' + fmtFecha(r.fecha) + ' <span class="muted small">' + h12(r.hora_local) + (r.tarde ? ', tarde' : '') + '</span></span><span class="pill ' + pillFor(r.resultado) + '">' + esc(r.resultado) + '</span></li>';
      }).join('') + '</ul>' : '<p class="muted small">Aún no tienes inspecciones.</p>';
    });
  });
  $('pwForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var f = e.target;
    api('POST', '/api/password', { actual: f.actual.value, nueva: f.nueva.value }).then(function () {
      toast('Contraseña actualizada'); f.reset(); f.classList.add('hidden');
    }).catch(function (er) { toast(er.message); });
  });
})();
