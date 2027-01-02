/* Tendencia de diligenciamiento. Una sola función de escala y de dibujo para la pantalla
   y para el informe impreso: los dos muestran lo mismo con las mismas variables de color. */
(function () {
  'use strict';
  var MES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  var MES_LARGO = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  var DIA = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
  var DIA_CORTO = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];

  function partes(f) { return String(f).slice(0, 10).split('-'); }
  function dow(f) { return new Date(String(f).slice(0, 10) + 'T12:00:00Z').getUTCDay(); }
  function etiqueta(f) { var p = partes(f); return (+p[2]) + ' ' + MES[+p[1] - 1]; }
  function largo(f) { var p = partes(f); return DIA[dow(f)] + ' ' + (+p[2]) + ' de ' + MES_LARGO[+p[1] - 1]; }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  /* Escala: tope y marcas enteras, desde cero, con no más de cinco pasos. */
  function escala(max) {
    var pasos = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000];
    var m = Math.max(1, Math.ceil(max || 0)), paso = pasos[pasos.length - 1];
    for (var i = 0; i < pasos.length; i++) { if (Math.ceil(m / pasos[i]) <= 5) { paso = pasos[i]; break; } }
    var top = paso * Math.ceil(m / paso), ticks = [];
    for (var t = 0; t <= top; t += paso) ticks.push(t);
    return { top: top, ticks: ticks };
  }

  function rotulo(d) {
    if (d.semana) return etiqueta(d.fecha) + ' a ' + etiqueta(d.hasta);
    return largo(d.fecha);
  }

  function detalle(d) {
    if (!d.laboral) return rotulo(d) + '. ' + (d.festivo ? 'Festivo: ' + d.festivo + '.' : 'No laboral.') + ' Sin inspecciones esperadas.';
    var aT = d.hechos - d.tardios;
    return rotulo(d) + ': ' + d.hechos + ' de ' + d.esperados + ' diligenciadas, ' + aT + ' a tiempo, ' + d.tardios + ' tardías, ' + d.no_aptos + ' no aptas.';
  }

  /* Dibuja la tendencia. serie: [{fecha, hasta?, semana?, laboral, festivo?, esperados, hechos, tardios, no_aptos}] */
  function grafico(serie, opts) {
    opts = opts || {};
    var impreso = opts.modo === 'impreso';
    if (!serie || !serie.length) return '<div class="empty">Sin días en el rango.</div>';
    var max = 0;
    serie.forEach(function (d) { max = Math.max(max, d.hechos || 0, d.no_aptos || 0); });
    var E = escala(max), H = 180;
    var pc = function (v) { return (v / E.top * 100) + '%'; };
    var paso = serie.length <= 8 ? 1 : Math.ceil(serie.length / 6); // como máximo unas seis etiquetas: no se enciman en celular
    var ejeY = E.ticks.slice().reverse().map(function (t) {
      return '<span style="bottom:' + (t / E.top * 100) + '%">' + t + '</span>';
    }).join('');
    var lineas = E.ticks.map(function (t) { return '<i class="gl" style="bottom:' + (t / E.top * 100) + '%"></i>'; }).join('');
    var cols = serie.map(function (d, idx) {
      var aT = (d.hechos || 0) - (d.tardios || 0);
      var txt = detalle(d);
      var barras = d.laboral
        ? '<span class="barras"><span class="bar-d" style="height:' + pc(d.hechos || 0) + '">' +
            (aT > 0 ? '<span class="s-ok" style="flex:' + aT + ' 1 0"></span>' : '') +
            (d.tardios > 0 ? '<span class="s-late" style="flex:' + d.tardios + ' 1 0"></span>' : '') +
          '</span><span class="bar-n" style="height:' + pc(d.no_aptos || 0) + '"></span></span>'
        : '<span class="barras nl-b"></span>';
      return '<div class="dia' + (d.laboral ? '' : ' nl') + '">' +
        '<button type="button" class="dia-b" data-desde="' + esc(d.fecha) + '" data-hasta="' + esc(d.hasta || d.fecha) + '" aria-label="' + esc(txt) + '">' +
          barras +
        '</button>' +
        '<span class="tip" aria-hidden="true">' + esc(txt) + '</span>' +
      '</div>';
    }).join('');
    // Las etiquetas van en su propia fila, debajo del área de barras: así las barras se miden
    // desde el cero y con la misma altura que la escala (antes la etiqueta ocupaba parte del alto).
    var xls = serie.map(function (d, idx) {
      var mostrar = idx % paso === 0 || idx === serie.length - 1;
      return '<span class="xl">' + (mostrar ? esc(etiqueta(d.fecha)) : '&nbsp;') + '</span>';
    }).join('');
    var filas = serie.map(function (d) {
      return '<tr><th scope="row">' + esc(rotulo(d)) + '</th><td class="n">' + (d.laboral ? d.esperados : 'No laboral') + '</td>' +
        '<td class="n">' + (d.laboral ? d.hechos : '') + '</td><td class="n">' + (d.laboral ? d.hechos - d.tardios : '') + '</td>' +
        '<td class="n">' + (d.laboral ? d.tardios : '') + '</td><td class="n">' + (d.laboral ? d.no_aptos : '') + '</td></tr>';
    }).join('');
    return '<figure class="tend' + (impreso ? ' impreso' : '') + '" style="--tend-h:' + H + 'px">' +
      '<div class="tend-area"><div class="ejey" aria-hidden="true">' + ejeY + '</div>' +
        '<div class="tend-pl"><div class="plot">' + lineas + '<div class="cols">' + cols + '</div></div>' +
        '<div class="xls">' + xls + '</div></div></div>' +
      '<figcaption class="tend-leyenda">' +
        '<span><i class="k-ok"></i>A tiempo</span><span><i class="k-late"></i>Tardía</span>' +
        '<span><i class="k-bad"></i>No apta (barra delgada, misma escala)</span><span><i class="k-nl"></i>No laboral</span>' +
        (serie[0].semana ? '<span>Agrupado por semana (lunes)</span>' : '') +
      '</figcaption>' +
      '<details class="tend-tabla"' + (impreso ? ' open' : '') + '><summary>Ver como tabla</summary>' +
        '<table class="tt"><caption class="sr">Diligenciamiento por día</caption>' +
        '<thead><tr><th scope="col">Día</th><th scope="col" class="n">Esperadas</th><th scope="col" class="n">Diligenciadas</th>' +
        '<th scope="col" class="n">A tiempo</th><th scope="col" class="n">Tardías</th><th scope="col" class="n">No aptas</th></tr></thead>' +
        '<tbody>' + filas + '</tbody></table></details>' +
    '</figure>';
  }

  window.RP_TEND = { escala: escala, grafico: grafico, etiqueta: etiqueta };
})();
