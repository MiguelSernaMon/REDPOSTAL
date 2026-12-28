(function () {
  var f = document.getElementById('f'), err = document.getElementById('err'), b = document.getElementById('b');
  var pwt = document.getElementById('pwt'), pw = document.getElementById('pw');
  if (pwt) pwt.addEventListener('click', function () { var show = pw.type === 'password'; pw.type = show ? 'text' : 'password'; pwt.textContent = show ? 'Ocultar' : 'Mostrar'; pwt.setAttribute('aria-pressed', show ? 'true' : 'false'); });
  f.addEventListener('submit', function (e) {
    e.preventDefault();
    err.textContent = ''; b.disabled = true; b.textContent = 'Ingresando…';
    fetch('/api/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
      body: JSON.stringify({ username: f.username.value.trim(), password: f.password.value })
    }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (x) {
        if (!x.ok) throw new Error(x.j.error || 'No fue posible ingresar');
        location.replace(x.j.redirect);
      })
      .catch(function (e) {
        err.textContent = e.message === 'Failed to fetch' ? 'Sin conexión. Revisa tu internet.' : e.message;
        b.disabled = false; b.textContent = 'Ingresar';
      });
  });
})();
