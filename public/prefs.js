/* Pantalla: tema (claro / noche / según el sistema), tamaño de letra y espacio entre filas.
 * Guardado por usuario en este navegador (localStorage). ES5, sin dependencias.
 * Se carga en <head> para aplicar las preferencias antes del primer pintado (sin parpadeo). */
(function () {
  'use strict';
  var K_USER = 'rp_ui_', K_LAST = 'rp_ui_last';
  var DEF = { theme: 'system', size: 'normal', rows: 'normal' };
  var cur = null, userKey = null, ov = null, prevFocus = null;

  var OPT = {
    theme: [['light', 'Claro'], ['dark', 'Noche'], ['system', 'Según el sistema']],
    size: [['normal', 'Normal'], ['large', 'Grande'], ['xlarge', 'Muy grande']],
    rows: [['compact', 'Compacto'], ['normal', 'Normal'], ['wide', 'Amplio']]
  };
  var TXT = { theme: 'Tema', size: 'Tamaño de letra', rows: 'Espacio entre filas' };

  function read(k) { try { var raw = localStorage.getItem(k); return raw ? JSON.parse(raw) : null; } catch (e) { return null; } }
  function write(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } }
  function norm(p) {
    p = p || {};
    return {
      theme: p.theme === 'light' || p.theme === 'dark' ? p.theme : 'system',
      size: p.size === 'large' || p.size === 'xlarge' ? p.size : 'normal',
      rows: p.rows === 'compact' || p.rows === 'wide' ? p.rows : 'normal'
    };
  }
  function systemDark() {
    try { return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches); } catch (e) { return false; }
  }
  function resolved(p) { return p.theme === 'system' ? (systemDark() ? 'dark' : 'light') : p.theme; }
  function metaColor(t) {
    try { var v = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(); if (v) return v; } catch (e) { }
    return t === 'dark' ? '#1A201F' : '#E6EAE7';
  }

  function apply(p) {
    cur = norm(p);
    var r = document.documentElement, t = resolved(cur);
    r.setAttribute('data-theme', t);
    r.setAttribute('data-fs', cur.size);
    r.setAttribute('data-rows', cur.rows);
    var m = document.querySelector('meta[name="theme-color"]');
    if (m) m.setAttribute('content', metaColor(t));
    paint();
  }
  function persist() { write(K_LAST, cur); if (userKey) write(userKey, cur); }
  function ic(name) { return window.RP_ICONS ? window.RP_ICONS.svg(name) : ''; }

  /** Preferencias del usuario (o las últimas usadas si aún no hay sesión). */
  function setUser(name) {
    userKey = name ? K_USER + String(name).toLowerCase() : null;
    var p = (userKey && read(userKey)) || read(K_LAST) || DEF;
    apply(p);
    persist();
  }
  function set(patch) {
    var p = norm({ theme: cur.theme, size: cur.size, rows: cur.rows });
    if (patch.theme !== undefined) p.theme = patch.theme;
    if (patch.size !== undefined) p.size = patch.size;
    if (patch.rows !== undefined) p.rows = patch.rows;
    apply(p);
    persist();
  }

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]); }); }
  function groupHtml(key) {
    return '<div class="prefs-g" role="radiogroup" aria-labelledby="prefsL_' + key + '">' +
      '<div class="prefs-l" id="prefsL_' + key + '">' + TXT[key] + '</div>' +
      '<div class="prefs-opts">' + OPT[key].map(function (o) {
        return '<button type="button" role="radio" class="prefs-opt" data-p="' + key + '" data-v="' + o[0] + '" aria-checked="false">' + esc(o[1]) + '</button>';
      }).join('') + '</div></div>';
  }
  function paint() {
    if (!ov || !cur) return;
    var bs = ov.querySelectorAll('.prefs-opt');
    for (var i = 0; i < bs.length; i++) {
      var on = cur[bs[i].getAttribute('data-p')] === bs[i].getAttribute('data-v');
      bs[i].setAttribute('aria-checked', on ? 'true' : 'false');
    }
  }
  function close() {
    if (!ov) return;
    var o = ov; ov = null;
    if (o.parentNode) o.parentNode.removeChild(o);
    document.body.classList.remove('prefs-open');
    if (prevFocus && prevFocus.focus) { try { prevFocus.focus(); } catch (e) { } }
  }
  function open() {
    if (ov) return;
    prevFocus = document.activeElement;
    ov = document.createElement('div');
    ov.className = 'prefs-ov';
    ov.innerHTML = '<div class="prefs-box" role="dialog" aria-modal="true" aria-labelledby="prefsT">' +
      '<div class="prefs-h"><h2 id="prefsT">Pantalla</h2><button type="button" class="ib" id="prefsX" aria-label="Cerrar">' + ic('x') + '</button></div>' +
      groupHtml('theme') + groupHtml('size') + groupHtml('rows') +
      '<p class="prefs-note">Se guarda en este navegador para tu usuario.</p>' +
      '<div class="prefs-f"><button type="button" class="btn" id="prefsOk">Listo</button></div></div>';
    document.body.appendChild(ov);
    document.body.classList.add('prefs-open');
    paint();
    ov.addEventListener('click', function (e) {
      if (e.target === ov) return close();
      var b = e.target.closest ? e.target.closest('.prefs-opt') : null;
      if (b) {
        var patch = {}; patch[b.getAttribute('data-p')] = b.getAttribute('data-v');
        set(patch);
      }
    });
    ov.querySelector('#prefsX').onclick = close;
    ov.querySelector('#prefsOk').onclick = close;
    ov.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.preventDefault(); close(); return; }
      var b = e.target.closest ? e.target.closest('.prefs-opt') : null;
      if (b && (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault();
        var sib = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? b.previousElementSibling : b.nextElementSibling;
        if (sib) { sib.focus(); var patch = {}; patch[sib.getAttribute('data-p')] = sib.getAttribute('data-v'); set(patch); }
        return;
      }
      if (e.key === 'Tab') {
        var f = ov.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
        if (!f.length) return;
        var first = f[0], last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    });
    var firstOpt = ov.querySelector('.prefs-opt[aria-checked="true"]') || ov.querySelector('.prefs-opt');
    if (firstOpt) firstOpt.focus();
  }

  // Botones con [data-prefs-open] en cualquier página
  document.addEventListener('click', function (e) {
    var t = e.target && e.target.closest ? e.target.closest('[data-prefs-open]') : null;
    if (t) { e.preventDefault(); open(); }
  });

  // Aplicar lo último usado antes del primer pintado (sin parpadeo)
  apply(read(K_LAST) || DEF);
  try {
    var mq = window.matchMedia('(prefers-color-scheme: dark)');
    var onChange = function () { if (cur && cur.theme === 'system') apply(cur); };
    if (mq.addEventListener) mq.addEventListener('change', onChange);
    else if (mq.addListener) mq.addListener(onChange);
  } catch (e) { }

  window.RP_UI = { setUser: setUser, set: set, apply: apply, open: open, close: close, current: function () { return cur; }, resolved: function () { return resolved(cur); } };
})();
