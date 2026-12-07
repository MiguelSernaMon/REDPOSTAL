/* Formulario del mensajero. JS ES5 sin dependencias para que funcione en celulares viejos. */
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var ME = null, CHECKS = [], DRAFT_KEY = '', sending = false;
  var TIPOS = ['No Aplica', 'Menor', 'Crítico'];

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
    $('hdr').firstChild.nodeValue = j.user.nombre;
    $('sub').textContent = (j.user.sede ? j.user.sede + ' · ' : '') + fmtFecha(j.hoy.fecha) + ' · límite ' + h12(j.hoy.hora_limite);
    DRAFT_KEY = 'insp_' + j.user.id + '_' + j.hoy.fecha;
    if (j.hoy.inspeccion) return showDone(j.hoy.inspeccion, true);
    renderStatus();
    renderForm();
  }).catch(function (e) {
    $('status').innerHTML = '<div class="banner b-bad">No se pudo cargar. ' + esc(e.message === 'Failed to fetch' ? 'Revisa tu conexión.' : e.message) + ' <button class="btn sm sec" id="retry">Reintentar</button></div>';
    $('retry').addEventListener('click', function () { location.reload(); });
  });

  function renderStatus() {
    var h = ME.hoy, html = '';
    if (!h.laboral) html = '<div class="banner b-info">Hoy ' + (h.festivo ? 'es festivo (' + esc(h.festivo) + ')' : 'no es día laboral') + '. Si vas a operar, igual diligencia la inspección.</div>';
    else if (h.hora > h.hora_limite) html = '<div class="banner b-warn">⏰ Ya pasó la hora límite (' + h12(h.hora_limite) + '). Envíala ya: quedará registrada como tardía.</div>';
    else html = '<div class="banner b-info">Revisa tu moto antes de salir y envía antes de las <b>' + h12(h.hora_limite) + '</b>.</div>';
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
    html += '<section class="card"><h2><span class="n">1</span>Mi moto</h2>' +
      '<div class="row3">' +
      '<label class="f"><span>Placa *</span><input type="text" name="placa" value="' + esc(u.placa) + '" autocapitalize="characters" maxlength="10" required></label>' +
      '<label class="f"><span>Marca</span><input type="text" name="marca" value="' + esc(u.marca) + '" maxlength="40"></label>' +
      '<label class="f"><span>Modelo</span><input type="text" name="modelo" value="' + esc(u.modelo) + '" maxlength="40" inputmode="numeric"></label>' +
      '</div>' + (u.area ? '<div class="muted small">Área / Proceso: ' + esc(u.area) + '</div>' : '') + '</section>';

    for (i = 0; i < groups.length; i++) {
      var items = gmap[groups[i]];
      html += '<section class="card" data-g="' + i + '"><h2><span class="n">' + (i + 2) + '</span>' + esc(groups[i]) +
        '<button type="button" class="act" data-all="' + i + '">✓ Todo cumple</button></h2>';
      for (var k = 0; k < items.length; k++) {
        var c = items[k], n = 'c_' + c.key;
        html += '<div class="chk" id="row_' + c.key + '"><div class="lb">' + esc(c.label) + (c.critical ? ' <span class="crit">CRÍTICO</span>' : '') + '</div>' +
          '<div class="seg">' +
          '<input type="radio" name="' + n + '" id="' + n + '_c" value="Cumple"><label class="c" for="' + n + '_c">✓ Cumple</label>' +
          '<input type="radio" name="' + n + '" id="' + n + '_x" value="No Cumple"><label class="x" for="' + n + '_x">✗ No cumple</label>' +
          '<input type="radio" name="' + n + '" id="' + n + '_a" value="No Aplica"><label class="a" for="' + n + '_a">N/A</label>' +
          '</div></div>';
      }
      html += '</section>';
    }
    var nx = groups.length + 2;
    html += '<section class="card" id="hallSec"><h2><span class="n">' + nx + '</span>Hallazgos</h2>' +
      '<div id="fallas" class="muted small" style="margin-bottom:8px">Sin hallazgos por ahora.</div>' +
      '<div id="tipoBox" class="hidden"><div class="small muted" style="margin-bottom:4px">Tipo de hallazgo</div>' +
      '<div class="seg" style="grid-template-columns:1fr 1fr;margin-bottom:10px">' +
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
    return {
      placa: f.placa.value.trim().toUpperCase(), marca: f.marca.value.trim(), modelo: f.modelo.value.trim(),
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
    if (ev.fallas.length) {
      $('fallas').innerHTML = '<b style="color:var(--bad)">No cumple:</b> ' + ev.fallas.map(function (c) { return esc(c.label); }).join(', ');
      $('tipoBox').classList.remove('hidden');
    } else {
      $('fallas').textContent = 'Sin hallazgos por ahora.';
      $('tipoBox').classList.add('hidden');
    }
    saveDraft();
  }

  // ---------- Borrador local (por si se cae la señal) ----------
  function saveDraft() {
    if (!DRAFT_KEY) return;
    try { var d = collect(); delete d.answered; d.tipo_manual = manualTipo; localStorage.setItem(DRAFT_KEY, JSON.stringify(d)); } catch (e) { }
  }
  function restoreDraft() {
    var raw; try { raw = localStorage.getItem(DRAFT_KEY); } catch (e) { }
    if (!raw) return;
    try {
      var d = JSON.parse(raw), f = $('form');
      ['placa', 'marca', 'modelo', 'hallazgo', 'observaciones', 'responsable'].forEach(function (k) { if (d[k]) f[k].value = d[k]; });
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
    if (!d.placa) { toast('Escribe la placa'); $('form').placa.focus(); return; }
    if (d.answered < CHECKS.length) {
      var first = null;
      for (var i = 0; i < CHECKS.length; i++) if (!d.checks[CHECKS[i].key]) { $('row_' + CHECKS[i].key).classList.add('miss'); if (!first) first = $('row_' + CHECKS[i].key); }
      toast('Faltan ' + (CHECKS.length - d.answered) + ' ítems por responder');
      first.scrollIntoView({ block: 'center' });
      return;
    }
    var ev = evaluate(d);
    if (ev.resultado === 'No Apto') {
      return uiDialog({
        tone: 'danger', icon: '⛔', title: 'La moto queda NO APTA',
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
    api('POST', '/api/inspecciones', d).then(function (j) {
      clearDrafts(); showDone(j.inspeccion, false, j.fallas);
    }).catch(function (e) {
      if (e.status === 409 && e.data && e.data.inspeccion) { clearDrafts(); return showDone(e.data.inspeccion, true); }
      var offline = e.message === 'Failed to fetch' || !navigator.onLine;
      if (!offline) return uiDialog({ tone: 'warn', title: 'No se pudo enviar', message: e.message, cancelText: null, confirmText: 'Entendido' });
      uiDialog({ tone: 'warn', icon: '📶', title: 'Sin señal', message: 'Tu inspección quedó guardada en el teléfono. Se enviará sola cuando vuelva la conexión, o toca Enviar de nuevo.', cancelText: null, confirmText: 'Entendido' });
      window.addEventListener('online', function once() { window.removeEventListener('online', once); if (!sending) { toast('Conexión recuperada. Enviando…'); send(d); } });
    }).then(function () { sending = false; $('send').disabled = false; $('send').textContent = 'Enviar'; });
  }

  function showDone(insp, ya, fallas) {
    $('form').classList.add('hidden'); $('foot').classList.add('hidden'); $('status').innerHTML = '';
    var res = insp.resultado, ico = res === 'Apto' ? '✅' : res === 'No Apto' ? '⛔' : '⚠️';
    var msg = res === 'Apto' ? '¡Buen viaje! Maneja con precaución.'
      : res === 'No Apto' ? '<b>No salgas a ruta.</b> Informa de inmediato a tu responsable para corregir la moto.'
      : 'Puedes operar, pero programa la corrección de los hallazgos.';
    $('done').innerHTML = '<div class="ico">' + ico + '</div><h2>' + (ya ? 'Inspección de hoy registrada' : 'Inspección enviada') + '</h2>' +
      '<p><span class="pill ' + pillFor(res) + '" style="font-size:1rem;padding:6px 14px">' + esc(res.toUpperCase()) + '</span></p>' +
      '<p>' + msg + '</p>' +
      (fallas && fallas.length ? '<p class="small" style="color:var(--bad)">No cumple: ' + esc(fallas.join(', ')) + '</p>' : '') +
      '<p class="muted small">Registrada a las ' + h12(insp.hora_local) + (insp.tarde ? ' · <b style="color:var(--warn)">fuera de la hora límite</b>' : ' · a tiempo') + '</p>';
    $('done').classList.remove('hidden');
    window.scrollTo(0, 0);
  }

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
        return '<li><span>' + fmtFecha(r.fecha) + ' <span class="muted small">' + h12(r.hora_local) + (r.tarde ? ' · tarde' : '') + '</span></span><span class="pill ' + pillFor(r.resultado) + '">' + esc(r.resultado) + '</span></li>';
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
