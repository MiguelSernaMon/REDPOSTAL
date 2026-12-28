/* Diálogo modal propio (reemplaza confirm/prompt del navegador). ES5, sin dependencias.
 * uiDialog({ tone:'danger'|'warn'|'info'|'ok', icon, title, message, items:[], confirmText, cancelText,
 *            input:{ label, type, placeholder, value }, validate:function(v){ return 'error' | '' } }, cb)
 * cb(false) si cancela; cb(true) o cb(valor) si confirma.
 */
(function () {
  var ICONS = { danger: 'circle-alert', warn: 'triangle-alert', info: 'info', ok: 'circle-check' };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function iconSvg(name) { return window.RP_ICONS && window.RP_ICONS.names.indexOf(name) >= 0 ? window.RP_ICONS.svg(name, 'ic-lg') : ''; }

  window.uiDialog = function (o, cb) {
    o = o || {};
    var tone = o.tone || 'info';
    var prev = document.activeElement;
    var ov = document.createElement('div');
    ov.className = 'dlg-ov';
    ov.innerHTML =
      '<div class="dlg" role="alertdialog" aria-modal="true" aria-labelledby="dlgT" aria-describedby="dlgM">' +
      '<div class="di di-' + tone + '" aria-hidden="true">' + iconSvg(o.icon || ICONS[tone]) + '</div>' +
      '<h3 id="dlgT">' + esc(o.title || '') + '</h3>' +
      (o.message ? '<p id="dlgM">' + esc(o.message) + '</p>' : '') +
      (o.items && o.items.length ? '<ul class="dlg-items">' + o.items.map(function (i) { return '<li>' + esc(i) + '</li>'; }).join('') + '</ul>' : '') +
      (o.input ? '<label class="f dlg-in"><span>' + esc(o.input.label || '') + '</span><input id="dlgI" type="' + (o.input.type || 'text') + '" placeholder="' + esc(o.input.placeholder || '') + '" value="' + esc(o.input.value || '') + '" autocomplete="off" autocapitalize="none" spellcheck="false"></label><div class="dlg-err" id="dlgE" role="alert"></div>' : '') +
      '<div class="dlg-btns">' +
      (o.cancelText === null ? '' : '<button type="button" class="btn sec" id="dlgN">' + esc(o.cancelText || 'Cancelar') + '</button>') +
      '<button type="button" class="btn ' + (tone === 'danger' ? 'danger' : tone === 'warn' ? 'warn' : '') + '" id="dlgY">' + esc(o.confirmText || 'Aceptar') + '</button>' +
      '</div></div>';
    document.body.appendChild(ov);
    document.body.classList.add('dlg-open');

    var input = ov.querySelector('#dlgI'), err = ov.querySelector('#dlgE');
    var yes = ov.querySelector('#dlgY'), no = ov.querySelector('#dlgN');
    var done = false;
    function close(result) {
      if (done) return; done = true;
      ov.classList.add('out');
      document.body.classList.remove('dlg-open');
      setTimeout(function () { ov.parentNode && ov.parentNode.removeChild(ov); }, 140);
      if (prev && prev.focus) try { prev.focus(); } catch (e) { }
      cb && cb(result);
    }
    function confirmIt() {
      if (input) {
        var v = input.value.trim(), msg = o.validate ? o.validate(v) : '';
        if (msg) { err.textContent = msg; input.classList.add('bad'); input.focus(); return; }
        return close(v);
      }
      close(true);
    }
    yes.onclick = confirmIt;
    if (no) no.onclick = function () { close(false); };
    ov.addEventListener('click', function (e) { if (e.target === ov) close(false); });
    ov.addEventListener('keydown', function (e) {
      e.stopPropagation();
      if (e.key === 'Escape') close(false);
      else if (e.key === 'Enter' && (input ? e.target === input : true) && e.target.tagName !== 'BUTTON') { e.preventDefault(); confirmIt(); }
      else if (e.key === 'Tab') { // mantener el foco dentro del diálogo
        var f = ov.querySelectorAll('input,button'), first = f[0], last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    });
    if (input) input.addEventListener('input', function () { err.textContent = ''; input.classList.remove('bad'); });
    setTimeout(function () { (input || (tone === 'danger' && no) || yes).focus(); }, 30);
  };
})();
