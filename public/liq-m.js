/* Liquidación diaria del mensajero. ES5, sin dependencias: pensado para celulares de gama baja.
 * Se carga solo cuando el mensajero abre la pestaña "Liquidación". Usa utilidades de m.js (window.MAPP). */
(function () {
  var A = window.MAPP, api = A.api, esc = A.esc, toast = A.toast;
  var $ = function (id) { return document.getElementById(id); };
  var root = $('liq');
  var D = null, L = null, ZONAS = [], CANALES = [], LINEAS = [], SERV = [];
  var saving = null, dirty = false, saveTimer = null;
  var ESTADO = { EN_DILIGENCIAMIENTO: 'Sin enviar', ENVIADA: 'Enviada', OBSERVADA: 'Devuelta para corregir', APROBADA: 'Aprobada', ANULADA: 'Anulada' };

  function ic(n, cls) { return window.RP_ICONS ? window.RP_ICONS.svg(n, cls) : ''; }
  function pesos(n) { n = Math.round(n || 0); var s = String(Math.abs(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.'); return (n < 0 ? '-$' : '$') + s; }
  function num(v) { var n = parseInt(String(v == null ? '' : v).replace(/\D/g, ''), 10); return isNaN(n) ? 0 : n; }
  function editable() { return L && (L.estado === 'EN_DILIGENCIAMIENTO' || L.estado === 'OBSERVADA'); }
  function draftKey() { return 'liq_' + L.id; }
  function on(el, ev, fn) { if (el) el.addEventListener(ev, fn); }
  function each(sel, fn) { var n = root.querySelectorAll(sel); for (var i = 0; i < n.length; i++) fn(n[i]); }

  // ---------- Motor (copia exacta del servidor, para ver el resumen al instante) ----------
  function calcular() {
    var t = L.tarifas || {}, gest = 0, rec = 0, ver = 0;
    L.operadores.forEach(function (o) {
      var c = o.campos || {}, tr = 0;
      if (c.transferencias) o.transferencias.forEach(function (x) { tr += x.monto; });
      gest += o.planilla.total - (c.dobles ? o.planilla.dobles : 0) - (c.dejados ? o.planilla.dejados : 0);
      rec += (c.domicilios ? o.recaudo.domicilios : 0) + (c.cuotas ? o.recaudo.cuotas : 0) - tr;
      if (c.veredas) ver += o.veredas.length;
    });
    var extras = Math.max(0, gest - L.paqueteo_minimo), pag = 0, tarifa = 0;
    if (L.esquema === 'RUTA_ESTANDAR') { pag = extras; tarifa = t.extraEstandar; }
    else if (L.esquema === 'PRIORITARIO') { pag = extras; tarifa = t.extraPrioritario; }
    else if (L.esquema === 'APOYO_EXTERNO_RUTA') { pag = gest; tarifa = t.externoRuta; }
    else if (L.esquema === 'APOYO_EXTERNO_PRIORITARIO') { pag = gest; tarifa = t.externoPrioritario; }
    var ajuste = 0;
    (L.extras || []).forEach(function (x) { if (x.tipo === 'dinero' && x.efecto !== 'informativo' && x.valor) ajuste += (x.efecto === 'suma_pago' ? 1 : -1) * (parseInt(x.valor, 10) || 0); });
    var pagoPaq = pag * (tarifa || 0), pagoVer = ver * (t.vereda || 0), total = pagoPaq + pagoVer + (L.otros_pagos || 0) + ajuste;
    return { gest: gest, extras: extras, pag: pag, tarifa: tarifa || 0, ver: ver, pagoPaq: pagoPaq, pagoVer: pagoVer, total: total, rec: rec, neto: rec - total };
  }

  // ---------- Carga ----------
  function load(id) {
    return api('GET', '/api/liq/hoy' + (id ? '?id=' + id : '')).then(function (j) {
      D = j;
      if (!j.activa) { root.innerHTML = '<div class="banner b-info">La liquidación todavía no está activa en tu sede.</div>'; return; }
      L = j.liquidacion; ZONAS = j.zonas || []; CANALES = j.canales || []; LINEAS = j.lineas || []; SERV = j.servicios || [];
      restoreDraft();
      render();
    }).catch(function (e) {
      root.innerHTML = '<div class="banner b-bad">No se pudo cargar la liquidación. ' + esc(e.message === 'Failed to fetch' ? 'Revisa tu conexión.' : e.message) +
        ' <button type="button" class="btn sm sec" id="lqRetry">Reintentar</button></div>';
      on($('lqRetry'), 'click', function () { load(); });
    });
  }

  // Lo digitado sin conexión se guarda en el celular y se recupera al volver
  function saveDraft() {
    try { localStorage.setItem(draftKey(), JSON.stringify({ t: Date.now(), lineas: lineasPayload(), extras: extrasPayload() })); } catch (e) { }
  }
  function restoreDraft() {
    if (!editable()) { try { localStorage.removeItem(draftKey()); } catch (e) { } return; }
    var d; try { d = JSON.parse(localStorage.getItem(draftKey()) || 'null'); } catch (e) { d = null; }
    if (!d || !d.lineas) return;
    d.lineas.forEach(function (x) {
      var o = opById(x.operador_id); if (!o) return;
      o.planilla = { total: x.total, devoluciones: x.devoluciones, dobles: x.dobles, dejados: x.dejados };
      o.recaudo = { domicilios: x.domicilios, cuotas: x.cuotas };
    });
    if (d.extras) (L.extras || []).forEach(function (x) { if (d.extras.hasOwnProperty(x.id)) x.valor = d.extras[x.id]; });
    dirty = true; scheduleSave(200);
  }
  function opById(id) { for (var i = 0; i < L.operadores.length; i++) if (L.operadores[i].id === Number(id)) return L.operadores[i]; return null; }
  function extrasPayload() { var o = {}; (L.extras || []).forEach(function (x) { o[x.id] = x.valor == null ? '' : x.valor; }); return o; }
  function lineasPayload() {
    return L.operadores.map(function (o) {
      return { operador_id: o.id, total: o.planilla.total, devoluciones: o.planilla.devoluciones, dobles: o.planilla.dobles, dejados: o.planilla.dejados, domicilios: o.recaudo.domicilios, cuotas: o.recaudo.cuotas };
    });
  }

  // ---------- Pintar ----------
  function render() {
    var ed = editable(), h = '';
    // Varias líneas el mismo día (las crea el liquidador)
    if (LINEAS.length > 1) {
      h += '<div class="lqchips">' + LINEAS.map(function (x) {
        return '<button type="button" class="lqchip' + (x.id === L.id ? ' on' : '') + '" data-linea="' + x.id + '">Línea ' + x.linea + ', ' + esc(x.esquema) + '</button>';
      }).join('') + '</div>';
    }
    h += estadoBanner();
    // Cabecera: tipo de jornada y zona
    h += '<div class="card lqhead"><div class="lqh1">' +
      '<div><div class="muted small">' + esc(A.fmtFecha(D.fecha)) + '</div><b>' + esc(L.esquema_txt) + '</b>' +
      (L.lleva_zona ? (L.zona_nombre ? ', ' + esc(L.zona_nombre) : '') : '') + '</div>' +
      '<span class="pill ' + pillEstado() + '">' + esc(ESTADO[L.estado]) + '</span></div>' +
      (L.lleva_zona && L.zona_id ? '<p class="small muted" style="margin:var(--s2) 0 0">Mínimo del día: <b>' + L.paqueteo_minimo + ' paquetes</b>. Desde el paquete ' + (L.paqueteo_minimo + 1) + ' te pagamos extra.</p>' : '') +
      (L.lleva_zona && !L.zona_id ? (L.zona_mensajero ? zonaPicker() : '<p class="small" style="color:var(--warn);margin:var(--s2) 0 0">El liquidador te asignará la zona. Puedes ir llenando lo demás.</p>') : '') + '</div>';

    if (L.esquema === 'NO_LABORO') {
      h += '<div class="card done ok"><h2>Hoy estás marcado como “no laboró”</h2><p class="muted">No tienes que registrar nada. Si sí trabajaste, avísale al liquidador.</p></div>';
      root.innerHTML = h; bindCommon(); return;
    }
    if (L.lleva_zona && !L.zona_id && L.zona_mensajero) { root.innerHTML = h; bindCommon(); return; }

    var cp = function (o, k) { return !!(o.campos && o.campos[k]); };
    var recOps = L.operadores.filter(function (o) { return cp(o, 'domicilios') || cp(o, 'cuotas'); });
    var trOps = L.operadores.filter(function (o) { return cp(o, 'transferencias'); });
    var verOps = L.operadores.filter(function (o) { return cp(o, 'veredas'); });
    var n = 1;
    // 1. Paquetes
    h += '<div class="card"><h2><span class="n">' + (n++) + '</span> Paquetes de la planilla</h2>' +
      L.operadores.map(function (o) {
        var g = o.planilla.total - (cp(o, 'dobles') ? o.planilla.dobles : 0) - (cp(o, 'dejados') ? o.planilla.dejados : 0);
        var mini = [['devoluciones', 'Devueltos'], ['dobles', 'Dobles'], ['dejados', 'En oficina']].filter(function (x) { return cp(o, x[0]); });
        return '<div class="lqop"><div class="lqopn">' + esc(o.nombre) + '<span class="lqg" id="g_' + o.id + '">' + (o.planilla.total ? g + ' gestionados' : '') + '</span></div>' +
          '<label class="f"><span>Total de paquetes en la planilla</span>' + numIn('total', o, o.planilla.total, ed, true) + '</label>' +
          (mini.length ? '<div class="row3 lqmini" style="grid-template-columns:repeat(' + mini.length + ',1fr)">' + mini.map(function (x) {
            return '<label class="f"><span>' + x[1] + '</span>' + numIn(x[0], o, o.planilla[x[0]], ed) + '</label>';
          }).join('') + '</div>' : '') +
          '</div>';
      }).join('') + '</div>';
    // 2. Dinero
    if (recOps.length) {
      h += '<div class="card"><h2><span class="n">' + (n++) + '</span> Dinero que cobraste</h2>' +
        (trOps.length ? '<p class="small muted" style="margin:calc(-1 * var(--s1)) 0 var(--s3)">Escribe <b>todo</b> lo que cobraste, también lo que te pagaron por transferencia.</p>' : '') +
        recOps.map(function (o) {
          return '<div class="lqop"><div class="lqopn">' + esc(o.nombre) + '</div><div class="row2"' + (cp(o, 'domicilios') && cp(o, 'cuotas') ? '' : ' style="grid-template-columns:1fr"') + '>' +
            (cp(o, 'domicilios') ? '<label class="f"><span>Cobrado en domicilios</span>' + moneyIn('domicilios', o, o.recaudo.domicilios, ed) + '</label>' : '') +
            (cp(o, 'cuotas') ? '<label class="f"><span>Cuotas moderadoras</span>' + moneyIn('cuotas', o, o.recaudo.cuotas, ed) + '</label>' : '') + '</div></div>';
        }).join('') + '</div>';
    }
    if (trOps.length) {
      // 3. Transferencias
      var trs = [];
      trOps.forEach(function (o) { o.transferencias.forEach(function (t) { trs.push({ o: o, t: t }); }); });
      h += '<div class="card"><h2><span class="n">' + (n++) + '</span> Transferencias recibidas</h2>' +
        (trs.length ? '<div class="lqlist">' + trs.map(function (x) { return trItem(x.o, x.t, ed, trOps.length > 1); }).join('') + '</div>' : '<p class="muted small" style="margin:0 0 var(--s3)">Si nadie te pagó por transferencia, no tienes que hacer nada aquí.</p>') +
        (ed ? '<button type="button" class="btn sec block" id="lqAddTr">Agregar transferencia</button>' : '') + '</div>';
    }
    // 4. Veredas
    if (verOps.length) {
      var vs = [];
      verOps.forEach(function (o) { o.veredas.forEach(function (v) { vs.push({ o: o, v: v }); }); });
      h += '<div class="card"><h2><span class="n">' + (n++) + '</span> Entregas en vereda</h2>' +
        (vs.length ? '<div class="lqlist">' + vs.map(function (x) {
          return '<div class="lqit">' + (x.v.foto_id ? '<img src="/api/fotos/' + x.v.foto_id + '?t=1" alt="">' : '<span class="lqic">' + ic('map-pin') + '</span>') +
            '<div class="lqtx"><b>' + esc(x.v.municipio) + '</b><span>' + esc([x.v.direccion, x.v.paciente, verOps.length > 1 ? x.o.nombre : ''].filter(Boolean).join(', ')) + '</span></div>' +
            (ed ? '<button type="button" class="phx lqdel" data-vdel="' + x.v.id + '" aria-label="Borrar">' + ic('x') + '</button>' : '') + '</div>';
        }).join('') + '</div>' : '<p class="muted small" style="margin:0 0 var(--s3)">Cada entrega en vereda te suma ' + pesos(L.tarifas.vereda) + '.</p>') +
        (ed ? '<button type="button" class="btn sec block" id="lqAddVe">Agregar vereda</button>' : '') + '</div>';
    }
    // 5. Servicios especiales (solo si la sede tiene ítems activos o ya escogiste alguno)
    var sv = servicioCard(n); if (sv) { h += sv; n++; }
    // 6. Otros datos (campos propios de la sede o la zona)
    if ((L.extras || []).length) {
      h += '<div class="card"><h2><span class="n">' + (n++) + '</span> Otros datos</h2>' + L.extras.map(function (x) {
        var lab = '<span>' + esc(x.nombre) + (x.obligatorio ? ' <b style="color:var(--bad)">*</b>' : '') + '</span>';
        var hint = (x.ayuda ? '<small class="muted">' + esc(x.ayuda) + '</small>' : '') + (x.tipo === 'dinero' && x.efecto !== 'informativo' ? '<small class="' + (x.efecto === 'suma_pago' ? 'xok' : 'xbad') + '">' + (x.efecto === 'suma_pago' ? 'Se suma a lo que te pagamos' : 'Se descuenta de lo que te pagamos') + '</small>' : '');
        var inp;
        if (x.tipo === 'sino') inp = '<div class="lqyn" data-x="' + x.id + '"><button type="button" data-v="SI" class="' + (x.valor === 'SI' ? 'on' : '') + '"' + (ed ? '' : ' disabled') + '>Sí</button><button type="button" data-v="NO" class="' + (x.valor === 'NO' ? 'on' : '') + '"' + (ed ? '' : ' disabled') + '>No</button></div>';
        else if (x.tipo === 'dinero') inp = '<div class="lqmoney"><i>$</i><input type="text" inputmode="numeric" class="lqx" data-x="' + x.id + '" data-t="dinero" value="' + (x.valor ? pesos(+x.valor).slice(1) : '') + '" placeholder="0"' + (ed ? '' : ' disabled') + '></div>';
        else if (x.tipo === 'numero') inp = '<input type="number" inputmode="numeric" pattern="[0-9]*" class="lqx" data-x="' + x.id + '" data-t="numero" value="' + (x.valor || '') + '" placeholder="0"' + (ed ? '' : ' disabled') + '>';
        else inp = '<input type="text" class="lqx" data-x="' + x.id + '" data-t="texto" maxlength="200" value="' + esc(x.valor || '') + '"' + (ed ? '' : ' disabled') + '>';
        return '<label class="f lqxf">' + lab + inp + hint + '</label>';
      }).join('') + '</div>';
    }
    // Resumen
    h += '<div class="card lqres" id="lqRes"></div><div id="lqBloq"></div>';
    if (L.estado === 'APROBADA' || L.estado === 'ENVIADA') h += '<p class="small muted" style="text-align:center">' + (L.estado === 'ENVIADA' ? 'Si necesitas corregir algo, pídele al liquidador que te la devuelva.' : '') + '</p>';
    root.innerHTML = h + footHtml();
    bindCommon(); bindForm();
    paintSummary(); paintBloq(L.bloqueantes);
  }

  function pillEstado() { return L.estado === 'APROBADA' ? 'p-ok' : L.estado === 'OBSERVADA' ? 'p-bad' : L.estado === 'ENVIADA' ? 'p-warn' : 'p-na'; }
  function estadoBanner() {
    if (L.estado === 'OBSERVADA') return '<div class="banner b-bad">' + ic('circle-alert') + '<span><b>El liquidador te la devolvió para corregir:</b><br>' + esc(L.nota || '') + '<br><span class="small">Corrige y vuelve a enviar.</span></span></div>';
    if (L.estado === 'ENVIADA') return '<div class="banner b-warn">' + ic('clock') + '<span>Enviada. El liquidador la está revisando.</span></div>';
    if (L.estado === 'APROBADA') return '<div class="banner b-ok">' + ic('circle-check') + '<span>Aprobada. ¡Gracias!</span></div>';
    return '';
  }
  function zonaPicker() {
    return '<label class="f" style="margin-top:var(--s3)"><span><b>¿En qué zona trabajaste hoy?</b></span><select id="lqZona"><option value="">Elige tu zona…</option>' +
      ZONAS.map(function (z) { return '<option value="' + z.id + '">' + esc(z.nombre) + ' (mínimo ' + z.paqueteo_minimo + ')</option>'; }).join('') +
      '</select></label><button type="button" class="btn block" id="lqZonaOk">Continuar</button>';
  }
  function numIn(k, o, v, ed, big) {
    return '<input type="number" inputmode="numeric" pattern="[0-9]*" min="0" max="5000" class="lqn' + (big ? ' big' : '') + '" data-op="' + o.id + '" data-k="' + k + '" value="' + (v || '') + '" placeholder="0"' + (ed ? '' : ' disabled') + '>';
  }
  function moneyIn(k, o, v, ed) {
    return '<div class="lqmoney"><i>$</i><input type="text" inputmode="numeric" class="lqm" data-op="' + o.id + '" data-k="' + k + '" value="' + (v ? pesos(v).slice(1) : '') + '" placeholder="0"' + (ed ? '' : ' disabled') + '></div>';
  }
  function trItem(o, t, ed, showOp) {
    var st = t.verificacion === 'VERIFICADA' ? '<span class="lqv ok">Verificada</span>' : t.verificacion === 'RECHAZADA' ? '<span class="lqv bad">Rechazada' + (t.nota ? ': ' + esc(t.nota) : '') + '</span>' : '';
    return '<div class="lqit' + (t.verificacion === 'RECHAZADA' ? ' bad' : '') + '">' +
      (t.foto_id ? '<img src="/api/fotos/' + t.foto_id + '?t=1" alt="Comprobante">' : '<span class="lqic">' + ic('banknote') + '</span>') +
      '<div class="lqtx"><b>' + pesos(t.monto) + '</b><span>' + esc(canalTxt(t.canal)) + ', Ref. ' + esc(t.referencia) + (t.hora ? ', ' + esc(A.h12(t.hora)) : '') + (showOp ? ', ' + esc(o.nombre) : '') + '</span>' + st + '</div>' +
      (ed ? '<button type="button" class="phx lqdel" data-tdel="' + t.id + '" aria-label="Borrar">' + ic('x') + '</button>' : '') + '</div>';
  }
  function canalTxt(v) { for (var i = 0; i < CANALES.length; i++) if (CANALES[i].valor === v) return CANALES[i].etiqueta; return v; }
  function footHtml() {
    if (!editable()) return '';
    return '<div class="foot" id="lqFoot"><div class="in"><div class="prog" id="lqFootTx"></div>' +
      '<button class="btn" id="lqSend" type="button">Enviar liquidación</button></div></div>';
  }

  function paintSummary() {
    var r = calcular(), el = $('lqRes'); if (!el) return;
    var deRuta = L.esquema === 'RUTA_ESTANDAR' || L.esquema === 'PRIORITARIO';
    var hayRec = L.operadores.some(function (o) { return o.campos && (o.campos.domicilios || o.campos.cuotas); });
    var rows = '<tr><td>Paquetes gestionados</td><td>' + r.gest + '</td></tr>' +
      (deRuta ? '<tr><td>Mínimo de tu zona</td><td>' + L.paqueteo_minimo + '</td></tr>' +
        '<tr><td>Extras: ' + r.extras + ' × ' + pesos(r.tarifa) + '</td><td>' + pesos(r.pagoPaq) + '</td></tr>'
        : '<tr><td>' + r.pag + ' paquetes × ' + pesos(r.tarifa) + '</td><td>' + pesos(r.pagoPaq) + '</td></tr>') +
      (r.ver ? '<tr><td>Veredas: ' + r.ver + ' × ' + pesos(L.tarifas.vereda) + '</td><td>' + pesos(r.pagoVer) + '</td></tr>' : '') +
      (L.otros_pagos ? '<tr><td>Otros pagos</td><td>' + pesos(L.otros_pagos) + '</td></tr>' : '') +
      '<tr class="t"><td>Te pagamos hoy</td><td>' + pesos(r.total) + '</td></tr>' +
      (hayRec ? '<tr><td>Efectivo que tienes (sin transferencias)</td><td>' + pesos(r.rec) + '</td></tr>' : '');
    var falta = deRuta && r.gest < L.paqueteo_minimo && r.gest > 0 ? '<p class="small" style="color:var(--warn);margin:var(--s2) 0 0">Te faltan ' + (L.paqueteo_minimo - r.gest) + ' paquetes para el mínimo: hoy no hay pago extra.</p>' : '';
    var big = hayRec ? (r.neto >= 0
      ? '<div class="lqbig"><span>Debes entregar en efectivo</span><b>' + pesos(r.neto) + '</b></div>'
      : '<div class="lqbig neg"><span>La empresa te debe</span><b>' + pesos(-r.neto) + '</b></div>')
      : '<div class="lqbig"><span>Te pagamos hoy</span><b>' + pesos(r.total) + '</b></div>';
    el.innerHTML = '<h2>Resumen</h2>' + big + '<table class="lqt">' + rows + '</table>' + falta;
    if ($('lqFootTx')) $('lqFootTx').innerHTML = hayRec ? (r.neto >= 0 ? 'Entregas<br><b>' + pesos(r.neto) + '</b>' : 'Te deben<br><b>' + pesos(-r.neto) + '</b>') : 'Te pagamos<br><b>' + pesos(r.total) + '</b>';
  }
  function paintBloq(b) {
    var el = $('lqBloq'); if (!el) return;
    el.innerHTML = b && b.length && editable() ? '<div class="banner b-bad"><b>Corrige esto para poder enviar:</b><ul class="lqul">' + b.map(function (x) { return '<li>' + esc(x.mensaje) + '</li>'; }).join('') + '</ul></div>' : '';
  }

  // ---------- Eventos ----------
  // El mensajero marca sus servicios y escribe cuántos hizo. El precio lo pone el servidor, según la fecha.
  function servicioCard(n) {
    var escog = L.servicios_escogidos || [];
    if (!SERV.length && !escog.length) return '';
    var ed = editable(), cant = {}, total = 0;
    escog.forEach(function (x) { cant[x.concepto_id] = x.cantidad; total += x.forma === 'FIJA_JORNADA' ? (x.cantidad > 0 ? x.precio : 0) : x.cantidad * x.precio; });
    var filas = SERV.map(function (s) {
      var v = cant[s.id] || 0, cuenta = '';
      if (v && s.forma !== 'FIJA_JORNADA') cuenta = ' · ' + v + ' × ' + pesos(s.precio) + ' = ' + pesos(v * s.precio);
      var control = s.forma === 'FIJA_JORNADA'
        ? '<label class="small"><input type="checkbox" class="lqsv" data-sv="' + s.id + '"' + (v ? ' checked' : '') + (ed ? '' : ' disabled') + '> Hecho hoy</label>'
        : '<input type="number" inputmode="numeric" pattern="[0-9]*" min="0" max="10000" class="lqn lqsv" data-sv="' + s.id + '" value="' + v + '"' + (ed ? '' : ' disabled') + '>';
      return '<div style="display:flex;justify-content:space-between;align-items:center;gap:var(--s2);margin:var(--s2) 0">' +
        '<span><b>' + esc(s.nombre) + '</b><br><span class="small muted">' + esc(s.forma_txt) + ' · ' + pesos(s.precio) + cuenta + '</span></span>' + control + '</div>';
    }).join('');
    return '<div class="card"><h2><span class="n">' + n + '</span> ¿Hiciste servicios especiales hoy?</h2>' +
      '<p class="small muted">Marca solo lo que hiciste. Puedes escoger varios.</p>' + filas +
      '<p class="small"><b>Total servicios: ' + pesos(total) + '</b></p>' +
      (ed ? '<button type="button" class="btn sm" id="lqSvOk">Guardar servicios</button>' : '') + '</div>';
  }
  function bindCommon() {
    on($('lqSvOk'), 'click', function () {
      var items = SERV.map(function (s) {
        var el = root.querySelector('[data-sv="' + s.id + '"]');
        return { concepto_id: s.id, cantidad: !el ? 0 : (el.type === 'checkbox' ? (el.checked ? 1 : 0) : num(el.value)) };
      });
      api('PUT', '/api/liq/' + L.id + '/servicios', { items: items }).then(function (j) { mergeVista(j); render(); toast('Servicios guardados'); })
        .catch(function (e) { toast(e.message); });
    });
    each('[data-linea]', function (b) { on(b, 'click', function () { flush().then(function () { load(Number(b.getAttribute('data-linea'))); }); }); });
    on($('lqZonaOk'), 'click', function () {
      var z = $('lqZona').value;
      if (!z) { toast('Elige tu zona'); return; }
      this.disabled = true;
      api('PUT', '/api/liq/' + L.id + '/zona', { zona_id: Number(z) }).then(function () { load(L.id); }).catch(function (e) { toast(e.message); load(L.id); });
    });
  }
  function extraById(id) { for (var i = 0; i < (L.extras || []).length; i++) if (L.extras[i].id === Number(id)) return L.extras[i]; return null; }
  function bindForm() {
    each('input.lqx', function (inp) {
      on(inp, 'input', function () {
        var x = extraById(inp.getAttribute('data-x')), t = inp.getAttribute('data-t');
        if (t === 'dinero') { var v = num(inp.value); inp.value = v ? pesos(v).slice(1) : ''; x.valor = v ? String(v) : null; }
        else if (t === 'numero') { x.valor = inp.value === '' ? null : String(num(inp.value)); }
        else x.valor = inp.value;
        changed();
      });
    });
    each('.lqyn button', function (b) {
      on(b, 'click', function () {
        var box = b.parentNode, x = extraById(box.getAttribute('data-x')), v = b.getAttribute('data-v');
        x.valor = x.valor === v ? null : v;
        var bs = box.getElementsByTagName('button'); for (var i = 0; i < bs.length; i++) bs[i].className = bs[i].getAttribute('data-v') === x.valor ? 'on' : '';
        changed();
      });
    });
    each('input.lqn', function (inp) {
      on(inp, 'input', function () {
        var o = opById(inp.getAttribute('data-op')), v = Math.min(num(inp.value), 5000);
        o.planilla[inp.getAttribute('data-k')] = v;
        var g = $('g_' + o.id); if (g) g.textContent = o.planilla.total ? (o.planilla.total - o.planilla.dobles - o.planilla.dejados) + ' gestionados' : '';
        changed();
      });
      on(inp, 'focus', function () { try { inp.select(); } catch (e) { } });
    });
    each('input.lqm', function (inp) {
      on(inp, 'input', function () {
        var o = opById(inp.getAttribute('data-op')), v = Math.min(num(inp.value), 500000000);
        o.recaudo[inp.getAttribute('data-k')] = v;
        inp.value = v ? pesos(v).slice(1) : '';
        changed();
      });
    });
    each('[data-tdel]', function (b) { on(b, 'click', function () { delItem('transferencias', b.getAttribute('data-tdel'), '¿Borrar esta transferencia?'); }); });
    each('[data-vdel]', function (b) { on(b, 'click', function () { delItem('veredas', b.getAttribute('data-vdel'), '¿Borrar esta vereda?'); }); });
    on($('lqAddTr'), 'click', function () { flush(); addTransfer(); });
    on($('lqAddVe'), 'click', function () { flush(); addVereda(); });
    on($('lqSend'), 'click', enviar);
  }
  function changed() { dirty = true; saveDraft(); paintSummary(); scheduleSave(900); }
  function scheduleSave(ms) { clearTimeout(saveTimer); saveTimer = setTimeout(flush, ms); }
  // Guarda lo digitado (autoguardado). Si falla, se reintenta al volver la conexión.
  function flush() {
    clearTimeout(saveTimer);
    if (!dirty || !editable()) return saving || Promise.resolve();
    if (saving) return saving.then(flush);
    dirty = false;
    saving = api('PUT', '/api/liq/' + L.id, { lineas: lineasPayload(), extras: extrasPayload() }).then(function (j) {
      saving = null; L.bloqueantes = j.bloqueantes; paintBloq(j.bloqueantes);
      try { localStorage.removeItem(draftKey()); } catch (e) { }
    }, function (e) {
      saving = null; dirty = true;
      if (e.status === 409) { toast(e.message); load(L.id); return; }
      if (!navigator.onLine || e.message === 'Failed to fetch') window.addEventListener('online', function once() { window.removeEventListener('online', once); flush(); });
    });
    return saving;
  }
  function delItem(kind, id, q) {
    uiDialog({ tone: 'danger', title: q, confirmText: 'Sí, borrar' }, function (ok) {
      if (!ok) return;
      api('DELETE', '/api/liq/' + L.id + '/' + kind + '/' + id).then(function (j) { mergeVista(j); render(); }).catch(function (e) { toast(e.message); });
    });
  }
  function mergeVista(j) { // conserva lo digitado localmente, toma transferencias/veredas del servidor
    var local = lineasPayload();
    L = j;
    local.forEach(function (x) { var o = opById(x.operador_id); if (o) { o.planilla = { total: x.total, devoluciones: x.devoluciones, dobles: x.dobles, dejados: x.dejados }; o.recaudo = { domicilios: x.domicilios, cuotas: x.cuotas }; } });
  }

  // ---------- Hoja inferior para agregar transferencias y veredas ----------
  function sheet(title, body, okText, onOk, onMount) {
    var ov = document.createElement('div');
    ov.className = 'dlg-ov';
    ov.innerHTML = '<div class="dlg lqsheet" role="dialog" aria-modal="true"><h3>' + esc(title) + '</h3><div class="lqsb">' + body + '</div>' +
      '<div class="dlg-err" id="shErr" role="alert"></div><div class="dlg-btns"><button type="button" class="btn sec" id="shNo">Cancelar</button><button type="button" class="btn" id="shOk">' + esc(okText) + '</button></div></div>';
    document.body.appendChild(ov); document.body.classList.add('dlg-open');
    function close() { document.body.classList.remove('dlg-open'); if (ov.parentNode) ov.parentNode.removeChild(ov); }
    ov.querySelector('#shNo').onclick = close;
    ov.addEventListener('click', function (e) { if (e.target === ov) close(); });
    var okB = ov.querySelector('#shOk'), err = ov.querySelector('#shErr');
    okB.onclick = function () {
      err.textContent = '';
      var p = onOk(ov, function (m) { err.textContent = m; });
      if (!p) return;
      okB.disabled = true; okB.textContent = 'Guardando…';
      p.then(close, function (e) { okB.disabled = false; okB.textContent = okText; err.textContent = e.message === 'Failed to fetch' ? 'Sin conexión. Intenta otra vez.' : e.message; });
    };
    if (onMount) onMount(ov);
    return ov;
  }
  function opChips(ops, name) {
    if (ops.length < 2) return '<input type="hidden" name="' + name + '" value="' + ops[0].id + '">';
    return '<div class="f"><span class="lql">¿De qué operador?</span><div class="lqchips">' + ops.map(function (o, i) {
      return '<label class="lqchip r"><input type="radio" name="' + name + '" value="' + o.id + '"' + (i === 0 ? ' checked' : '') + '><span>' + esc(o.nombre) + '</span></label>';
    }).join('') + '</div></div>';
  }
  function radio(ov, name) { var r = ov.querySelectorAll('[name="' + name + '"]'); for (var i = 0; i < r.length; i++) if (r[i].type === 'hidden' || r[i].checked) return r[i].value; return ''; }
  function photoBox(id, txt) {
    return '<input type="file" accept="image/*" id="' + id + 'In" class="hfile"><label for="' + id + 'In" class="phbtn lqph" id="' + id + '"><span class="phi">' + ic('camera', 'ic-lg') + '</span><b>' + txt + '</b></label>';
  }
  // Prepara la foto al elegirla (reducida en el celular) y la sube al guardar
  function bindPhoto(ov, id, holder) {
    var inp = ov.querySelector('#' + id + 'In'), box = ov.querySelector('#' + id);
    inp.addEventListener('change', function () {
      var f = inp.files && inp.files[0]; inp.value = ''; if (!f) return;
      box.innerHTML = '<span class="phst">Procesando…</span>';
      A.compress(f, function (err, data) {
        holder.blob = err ? f : A.toBlob(data); holder.id = null;
        var url = err ? (window.URL || window.webkitURL).createObjectURL(f) : data;
        var er = ov.querySelector('#shErr'); if (er) er.textContent = '';
        box.className = 'phimg lqph'; box.innerHTML = '<img src="' + url + '" alt=""><span class="phcap">Toca para cambiar</span>';
      });
    });
  }
  function uploadPhoto(holder, tipo) {
    if (!holder.blob) return Promise.resolve(null);
    if (holder.id) return Promise.resolve(holder.id);
    return fetch('/api/fotos?tipo=' + tipo, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': holder.blob.type || 'image/jpeg' }, body: holder.blob })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'No se pudo subir la foto'); holder.id = j.id; return j.id; }); });
  }
  function nowHHMM() { var d = new Date(); return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2); }

  function addTransfer() {
    var ops = L.operadores.filter(function (o) { return o.campos && o.campos.transferencias; }), ph = {};
    var body = opChips(ops, 'op') +
      '<label class="f"><span>Valor de la transferencia</span><div class="lqmoney"><i>$</i><input type="text" inputmode="numeric" id="tMonto" placeholder="0"></div></label>' +
      '<div class="f"><span class="lql">¿Por dónde llegó?</span><div class="lqchips">' + CANALES.map(function (c, i) {
        return '<label class="lqchip r"><input type="radio" name="canal" value="' + c.valor + '"' + (i === 0 ? ' checked' : '') + '><span>' + esc(c.etiqueta) + '</span></label>';
      }).join('') + '</div></div>' +
      '<label class="f"><span>Número de referencia o aprobación</span><input type="text" id="tRef" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="60" placeholder="Ej: M1234567"></label>' +
      '<div class="row2"><label class="f"><span>Hora</span><input type="time" id="tHora" value="' + nowHHMM() + '"></label>' +
      '<label class="f"><span>Quién pagó (opcional)</span><input type="text" id="tTit" maxlength="80"></label></div>' +
      photoBox('tFoto', L.foto_obligatoria ? 'Foto o pantallazo del comprobante' : 'Foto del comprobante (opcional)');
    sheet('Agregar transferencia', body, 'Guardar', function (ov, fail) {
      var monto = num(ov.querySelector('#tMonto').value), ref = ov.querySelector('#tRef').value.trim();
      if (!monto) return fail('Escribe el valor');
      if (!ref) return fail('Escribe el número de referencia');
      if (!ph.blob && L.foto_obligatoria) { fail('Toma la foto del comprobante'); ov.querySelector('#tFoto').classList.add('miss'); return; }
      return flush().then(function () { return uploadPhoto(ph, 'comprobante'); }).then(function (fid) {
        return api('POST', '/api/liq/' + L.id + '/transferencias', {
          operador_id: Number(radio(ov, 'op')), monto: monto, canal: radio(ov, 'canal'), referencia: ref,
          hora: ov.querySelector('#tHora').value, titular: ov.querySelector('#tTit').value, foto_id: fid,
        });
      }).then(function (j) { mergeVista(j); render(); toast('Transferencia guardada'); });
    }, function (ov) {
      var m = ov.querySelector('#tMonto');
      m.addEventListener('input', function () { var v = num(m.value); m.value = v ? pesos(v).slice(1) : ''; });
      bindPhoto(ov, 'tFoto', ph);
      setTimeout(function () { m.focus(); }, 50);
    });
  }

  function addVereda() {
    var ops = L.operadores.filter(function (o) { return o.campos && o.campos.veredas; }), ph = {};
    var body = opChips(ops, 'op') +
      '<label class="f"><span>Municipio o vereda</span><input type="text" id="vMun" maxlength="80"></label>' +
      '<label class="f"><span>Dirección (opcional)</span><input type="text" id="vDir" maxlength="120"></label>' +
      '<label class="f"><span>Paciente (opcional)</span><input type="text" id="vPac" maxlength="80"></label>' +
      photoBox('vFoto', 'Foto de la entrega (opcional)');
    sheet('Agregar vereda', body, 'Guardar', function (ov, fail) {
      var mun = ov.querySelector('#vMun').value.trim();
      if (!mun) return fail('Escribe el municipio o vereda');
      return flush().then(function () { return uploadPhoto(ph, 'vereda'); }).then(function (fid) {
        return api('POST', '/api/liq/' + L.id + '/veredas', {
          operador_id: Number(radio(ov, 'op')), municipio: mun, direccion: ov.querySelector('#vDir').value, paciente: ov.querySelector('#vPac').value, foto_id: fid,
        });
      }).then(function (j) { mergeVista(j); render(); toast('Vereda guardada'); });
    }, function (ov) { bindPhoto(ov, 'vFoto', ph); setTimeout(function () { ov.querySelector('#vMun').focus(); }, 50); });
  }

  // ---------- Enviar ----------
  function enviar() {
    var r = calcular(), b = $('lqSend');
    if (!r.gest && !L.operadores.some(function (o) { return o.transferencias.length || o.recaudo.domicilios; })) { toast('Escribe primero los paquetes de tu planilla'); return; }
    var hayRec = L.operadores.some(function (o) { return o.campos && (o.campos.domicilios || o.campos.cuotas); });
    uiDialog({
      tone: 'info', title: '¿Enviar tu liquidación?',
      message: r.gest + ' paquetes gestionados, te pagamos ' + pesos(r.total) + (hayRec ? '\n' + (r.neto >= 0 ? 'Debes entregar ' + pesos(r.neto) + ' en efectivo.' : 'La empresa te debe ' + pesos(-r.neto) + '.') : '') + '\n\nDespués de enviarla no la puedes cambiar.',
      confirmText: 'Sí, enviar', cancelText: 'Revisar',
    }, function (ok) {
      if (!ok) return;
      b.disabled = true; b.textContent = 'Enviando…';
      clearTimeout(saveTimer); dirty = false;
      (saving || Promise.resolve()).then(function () {
        return api('POST', '/api/liq/' + L.id + '/enviar', { lineas: lineasPayload(), extras: extrasPayload() });
      }).then(function (j) {
        try { localStorage.removeItem(draftKey()); } catch (e) { }
        L = j; render(); window.scrollTo(0, 0);
        uiDialog({ tone: 'ok', title: 'Liquidación enviada', message: 'El liquidador la va a revisar.', cancelText: null, confirmText: 'Listo' }, function () { });
      }).catch(function (e) {
        b.disabled = false; b.textContent = 'Enviar liquidación'; dirty = true;
        if (e.data && e.data.bloqueantes) { paintBloq(e.data.bloqueantes); $('lqBloq').scrollIntoView(); return; }
        toast(e.message === 'Failed to fetch' ? 'Sin conexión. Intenta de nuevo cuando tengas señal.' : e.message, 4000);
      });
    });
  }

  window.LIQ_M = {
    show: function () { if (L) load(L.id); },
    hide: function () { flush(); },
  };
  window.addEventListener('pagehide', function () { if (dirty) saveDraft(); });
  load();
})();
