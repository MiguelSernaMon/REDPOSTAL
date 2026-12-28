/* Documentos imprimibles: inspección, reporte del día, reporte de mensajero y reporte del periodo. */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const I = (n, cls) => (window.RP_ICONS ? window.RP_ICONS.svg(n, cls) : '');
  const P = Object.fromEntries(new URLSearchParams(location.search));
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const MES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  const DIA = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
  const dObj = f => new Date(f + 'T12:00:00Z');
  const fL = f => { if (!f) return '—'; const d = dObj(f); return `${DIA[d.getUTCDay()]} ${d.getUTCDate()} de ${MES[d.getUTCMonth()]} de ${d.getUTCFullYear()}`; };
  const fF = f => { if (!f) return '—'; const [y, m, d] = String(f).slice(0, 10).split('-'); return `${d}/${m}/${y}`; };
  const h12 = t => { if (!t) return '—'; const [h, m] = t.split(':'); return `${(+h % 12) || 12}:${m} ${+h < 12 ? 'a.m.' : 'p.m.'}`; };
  const pct = v => v == null ? '—' : `${v}%`;
  const pl = r => `<span class="pl ${r === 'Apto' || r === 'A tiempo' || r === 'Cerrado' ? 'p-ok' : r === 'No Apto' || r === 'No diligenció' || r === 'Abierto' || r === 'Crítico' ? 'p-bad' : r === 'No laboral' || r === 'Pendiente' ? 'p-na' : 'p-warn'}">${esc(r)}</span>`;
  const resClass = r => r === 'Apto' ? 'ok' : r === 'No Apto' ? 'bad' : 'warn';
  const tone = v => v == null ? '' : v >= 95 ? 'ok' : v >= 80 ? 'warn' : 'bad';
  let META;
  const labelOf = k => (META.checks.find(c => c.key === k) || {}).label || k;

  async function api(url) {
    if (P.sede_id && !/\/meta$/.test(url)) url += (url.includes('?') ? '&' : '?') + 'sede_id=' + encodeURIComponent(P.sede_id);
    const r = await fetch(url, { credentials: 'same-origin' });
    if (r.status === 401) { location.replace('/login'); throw new Error('Sesión expirada'); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `Error ${r.status}`);
    return j;
  }

  function header(title, sub, meta) {
    const emp = META.settings.empresa;
    return `<header class="dh"><div class="lg">${emp ? esc(emp.split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase()) : 'IP'}</div>
      <div class="tt">${emp ? `<div class="emp">${esc(emp)}</div>` : ''}<h1>${esc(title)}</h1><div class="sub">${sub}</div></div>
      <table>${meta.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${v}</td></tr>`).join('')}</table></header>`;
  }
  function footer(extra = '') {
    const n = new Date();
    const imp = new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', dateStyle: 'short', timeStyle: 'short' }).format(n);
    return `<div class="foot"><span>${extra}</span><span>Impreso por ${esc(META.usuario.nombre)}, ${esc(imp)} (hora Colombia)</span></div>`;
  }
  const sedeLabel = () => P.sede_id ? ((META.sedes.find(x => String(x.id) === String(P.sede_id)) || {}).nombre || '') : META.sedes.length > 1 ? (META.usuario.super_admin ? 'Todas las sedes' : 'Todas mis sedes') : (META.sedes[0] || {}).nombre || '';
  const kp = items => `<div class="kp">${items.map(([v, l, t]) => `<div class="${t || ''}"><b>${v}</b><span>${l}</span></div>`).join('')}</div>`;

  // ================= INSPECCIÓN =================
  async function inspeccion() {
    const i = await api('/api/admin/inspecciones/' + encodeURIComponent(P.id));
    const groups = [];
    for (const c of META.checks) { let g = groups.find(x => x.name === c.group); if (!g) groups.push(g = { name: c.group, items: [] }); g.items.push(c); }
    // Reparte grupos en dos columnas equilibradas
    const total = META.checks.length + groups.length; let acc = 0; const left = [], right = [];
    for (const g of groups) { (acc < total / 2 ? left : right).push(g); acc += g.items.length + 1; }
    const tbl = gs => `<table class="g chk"><thead><tr><th>Ítem</th><th style="width:15%" class="c">Cumple</th><th style="width:13%" class="c">No</th><th style="width:11%" class="c">N/A</th></tr></thead><tbody>
      ${gs.map(g => `<tr class="grp"><td colspan="4">${esc(g.name)}</td></tr>${g.items.map(c => {
        const v = i.checks[c.key];
        return `<tr><td>${esc(c.label)}${c.critical ? '<span class="crit">CRÍTICO</span>' : ''}</td>
          <td class="c ${v === 'Cumple' ? 'y' : ''}">${v === 'Cumple' ? '<span class="mk">' + I('check') + '</span>' : ''}</td>
          <td class="c ${v === 'No Cumple' ? 'x' : ''}">${v === 'No Cumple' ? '<span class="mk">' + I('x') + '</span>' : ''}</td>
          <td class="c ${v === 'No Aplica' ? 'a' : ''}">${v === 'No Aplica' ? '<span class="mk">—</span>' : ''}</td></tr>`;
      }).join('')}`).join('')}</tbody></table>`;
    const h = i.hallazgos[0];
    const ORI = { temporal: 'Moto por días (alquiler/préstamo)', otra: 'Otra moto (registrada por el mensajero)' };
    const fotos = [[i.foto_moto_id, 'Moto'], [i.foto_selfie_id, 'Mensajero'], ...(i.fotos_dano || []).map(f => [f, 'Daño'])].filter(x => x[0]);
    document.title = `Inspección ${i.placa} ${i.fecha}`;
    return `${header('Inspección preoperacional de motocicletas', 'Anexo 1, Formato de inspección preoperacional', [
      ['N.º', String(i.id).padStart(6, '0')], ['Fecha', fF(i.fecha)], ['Hora', `${h12(i.hora_local)} ${i.tarde ? pl('Tarde') : pl('A tiempo')}`]])}
      <table class="kv"><tr><td class="k">Colaborador</td><td>${esc(i.full_name)}</td><td class="k">Documento</td><td>${esc(i.documento || '—')}</td></tr>
        <tr><td class="k">Sede</td><td>${esc(i.sede || '—')}${i.sede_ciudad ? ', ' + esc(i.sede_ciudad) : ''}</td><td class="k">Área / Proceso</td><td>${esc(i.area || '—')}</td></tr>
        <tr><td class="k">Teléfono</td><td>${esc(i.telefono || '—')}</td><td class="k">Usuario</td><td>${esc(i.username || '—')}</td></tr>
        <tr><td class="k">Placa</td><td><span class="plate">${esc(i.placa)}</span></td><td class="k">Marca / Modelo</td><td>${ORI[i.moto_origen] ? '<b>' + ORI[i.moto_origen] + '</b>, ' : ''}${esc(i.marca || '—')} ${i.modelo ? '· ' + esc(i.modelo) : ''}</td></tr></table>
      <div class="res ${resClass(i.resultado)}"><b>${esc(i.resultado.toUpperCase())}</b><span class="al">${esc(i.alerta || '')}${i.criticas.length ? `<br><b style="font-size:var(--p-2)">Fallas críticas:</b> ${i.criticas.map(k => esc(labelOf(k))).join(', ')}` : ''}</span></div>
      <h2>Verificación</h2>
      <div class="two">${tbl(left)}${tbl(right)}</div>
      <h2>Hallazgos y observaciones</h2>
      ${fotos.length ? `<div class="hf"><div>` : ''}<table class="kv"><tr><td class="k">Hallazgo identificado</td><td colspan="3">${esc(i.hallazgo || 'Sin hallazgos')}</td></tr>
        <tr><td class="k">Tipo de hallazgo</td><td>${esc(i.tipo_hallazgo)}</td><td class="k">Responsable de inspección</td><td>${esc(i.responsable || '—')}</td></tr>
        <tr><td class="k">Observaciones</td><td colspan="3">${esc(i.observaciones || '—')}</td></tr>
        ${h ? `<tr><td class="k">Acción requerida</td><td colspan="3">${esc(h.accion_requerida || '—')}</td></tr>
        <tr><td class="k">Fecha compromiso</td><td>${fF(h.fecha_compromiso)}</td><td class="k">Estado del hallazgo</td><td>${pl(h.estado)}</td></tr>` : ''}</table>${fotos.length ? `</div><div><div class="fotos">${fotos.map(([fid, cap]) => `<figure><img src="/api/fotos/${fid}?t=1" alt=""><figcaption>${cap}</figcaption></figure>`).join('')}</div></div></div>` : ''}
      <div class="crit-txt"><b>Criterios:</b> <b>Apto</b>: todas las verificaciones cumplen y no hay hallazgos críticos. <b>Apto con observaciones</b>: hallazgos menores que no afectan directamente la seguridad. <b>No apto</b>: frenos defectuosos, llantas en mal estado, luces principales fuera de servicio, casco deteriorado, documentación vencida o hallazgo crítico.</div>
      <div class="sig" style="margin-top:${fotos.length ? 10 : 28}px"><div>${esc(i.full_name)}<small>Colaborador, ${esc(i.documento ? 'CC ' + i.documento : '')}</small></div><div>${esc(i.responsable || '&nbsp;')}<small>Responsable de inspección</small></div></div>
      ${footer(`Registrado electrónicamente el ${esc(i.registrado)} (hora Colombia)`)}`;
  }

  // ================= REPORTE DEL DÍA =================
  async function dia() {
    const d = await api('/api/admin/reporte-diario?fecha=' + encodeURIComponent(P.fecha || ''));
    const r = d.resumen, cumpl = r.activos ? Math.round(r.diligenciados / r.activos * 1000) / 10 : null;
    document.title = `Reporte diario ${d.fecha}`;
    const noAptas = d.filas.filter(f => f.inspeccion && f.inspeccion.resultado === 'No Apto');
    return `${header('Reporte general de inspecciones del día', `${esc(sedeLabel())}, ${esc(fL(d.fecha)[0].toUpperCase() + fL(d.fecha).slice(1))}`, [
      ['Fecha', fF(d.fecha)], ['Hora límite', d.settings.limites.length > 1 ? d.settings.limites.map(h12).join(' / ') : h12(d.settings.hora_limite)], ['Día', d.dia_laboral ? 'Laboral' : (d.festivo ? 'Festivo: ' + esc(d.festivo) : 'No laboral')]])}
      ${kp([[r.activos, 'Mensajeros activos'], [`${r.diligenciados}`, `Diligenciaron (${pct(cumpl)})`, tone(cumpl)], [r.a_tiempo, 'A tiempo', 'ok'], [r.tardios, 'Tarde', r.tardios ? 'warn' : ''],
        [r.no_diligenciaron, 'No diligenciaron', r.no_diligenciaron ? 'bad' : 'ok'], [r.aptos, 'Aptas', 'ok'], [r.observaciones, 'Con observaciones', r.observaciones ? 'warn' : ''], [r.no_aptos, 'NO aptas', r.no_aptos ? 'bad' : 'ok']])}
      <h2>Detalle por mensajero</h2>
      <table class="g"><thead><tr><th style="width:4%">#</th><th>Mensajero</th>${d.multisede ? '<th style="width:13%">Sede</th>' : ''}<th style="width:10%">Placa</th><th style="width:10%">Hora</th><th style="width:12%">Estado</th><th style="width:15%">Resultado</th><th>Ítems que no cumplen</th></tr></thead><tbody>
      ${d.filas.map((f, n) => { const i = f.inspeccion; return `<tr><td class="n">${n + 1}</td><td>${esc(f.nombre)}${f.inactivo ? ' <span class="muted small">(inactivo)</span>' : ''}${f.area ? `<div class="small muted">${esc(f.area)}</div>` : ''}</td>${d.multisede ? `<td class="small">${esc(f.sede || '')}</td>` : ''}
        <td>${esc(f.placa || '—')}</td><td>${i ? h12(i.hora_local) : '—'}</td><td>${pl(f.estado)}</td><td>${i ? pl(i.resultado) : '—'}</td>
        <td class="small">${i && i.fallas.length ? i.fallas.map(k => (i.criticas.includes(k) ? '<b>' : '') + esc(labelOf(k)) + (i.criticas.includes(k) ? '</b>' : '')).join(', ') : '—'}</td></tr>`; }).join('') || `<tr><td colspan="${d.multisede ? 8 : 7}" class="c muted">No hay mensajeros activos.</td></tr>`}
      </tbody></table>
      ${noAptas.length ? `<h2>Motocicletas NO aptas</h2><table class="g"><thead><tr><th>Mensajero</th><th style="width:10%">Placa</th><th>Hallazgo</th><th>Observaciones</th></tr></thead><tbody>
        ${noAptas.map(f => `<tr><td>${esc(f.nombre)}</td><td>${esc(f.placa)}</td><td>${esc(f.inspeccion.hallazgo || '')}</td><td>${esc(f.inspeccion.observaciones || '—')}</td></tr>`).join('')}</tbody></table>` : ''}
      <h2>Hallazgos registrados</h2>
      ${d.hallazgos.length ? `<table class="g"><thead><tr><th>Mensajero</th><th style="width:9%">Placa</th><th>Hallazgo</th><th style="width:8%">Tipo</th><th>Acción requerida</th><th style="width:11%">Responsable</th><th style="width:10%">Compromiso</th><th style="width:9%">Estado</th></tr></thead><tbody>
        ${d.hallazgos.map(h => `<tr><td>${esc(h.full_name)}</td><td>${esc(h.placa || '')}</td><td>${esc(h.descripcion)}</td><td>${pl(h.tipo)}</td><td>${esc(h.accion_requerida || '')}</td><td>${esc(h.responsable || '')}</td><td>${fF(h.fecha_compromiso)}</td><td>${pl(h.estado)}</td></tr>`).join('')}</tbody></table>`
        : '<div class="box muted">Sin hallazgos registrados este día.</div>'}
      ${d.documentos.length ? `<h2>Documentos legales vencidos o por vencer</h2><table class="g"><thead><tr><th>Mensajero</th><th style="width:10%">Placa</th><th>Documento</th><th style="width:13%">Vence</th><th style="width:22%">Estado</th></tr></thead><tbody>
        ${d.documentos.map(x => `<tr><td>${esc(x.nombre)}</td><td>${esc(x.placa || '')}</td><td>${esc(x.label)}${x.tipo !== 'licencia' && x.placa ? ', ' + esc(x.placa) : ''}</td><td>${fF(x.vence)}</td><td>${x.estado === 'vencido' ? `<span class="pl p-bad">Vencido hace ${-x.dias} días</span>` : `<span class="pl p-warn">Vence en ${x.dias} días</span>`}</td></tr>`).join('')}</tbody></table>` : ''}
      <h2>Observaciones de la revisión</h2><div class="box" style="min-height:48px"></div>
      <div class="sig"><div>&nbsp;<small>Revisado por</small></div><div>&nbsp;<small>Cargo / Firma</small></div></div>
      ${footer()}`;
  }

  // ================= REPORTE DEL MENSAJERO =================
  async function mensajero() {
    const p = await api(`/api/admin/mensajeros/${encodeURIComponent(P.id)}/perfil?from=${encodeURIComponent(P.from || '')}&to=${encodeURIComponent(P.to || '')}`);
    const u = p.usuario, s = p.stats;
    document.title = `Reporte ${u.full_name} ${p.rango.from} a ${p.rango.to}`;
    const pad = (p.dias[0].dow + 6) % 7;
    const docTxt = d => d.estado === 'sin_fecha' ? '<span class="pl p-na">Sin fecha</span>' : d.estado === 'vencido' ? `<span class="pl p-bad">Vencido hace ${-d.dias} días</span>`
      : d.estado === 'por_vencer' ? `<span class="pl p-warn">Vence en ${d.dias} días</span>` : `<span class="pl p-ok">Vigente (${d.dias} días)</span>`;
    return `${header('Reporte de inspecciones por mensajero', `${esc(u.full_name)}, del ${fF(p.rango.from)} al ${fF(p.rango.to)}`, [
      ['Desde', fF(p.rango.from)], ['Hasta', fF(p.rango.to)], ['Estado', u.active ? 'Activo' : 'Inactivo']])}
      <table class="kv"><tr><td class="k">Colaborador</td><td>${esc(u.full_name)}</td><td class="k">Documento</td><td>${esc(u.documento || '—')}</td><td class="k">Usuario</td><td>${esc(u.username)}</td></tr>
        <tr><td class="k">Sede</td><td>${esc(u.sede || '—')}</td><td class="k">Área / Proceso</td><td>${esc(u.area || '—')}</td><td class="k">Hora límite</td><td>${h12(p.settings.hora_limite)}</td></tr>
        <tr><td class="k">Teléfono</td><td>${esc(u.telefono || '—')}</td><td class="k">Responsable</td><td colspan="3">${esc(u.responsable || '—')}</td></tr>
        <tr><td class="k">Placa</td><td>${u.placa ? `<span class="plate">${esc(u.placa)}</span>` : '—'}</td><td class="k">Marca</td><td>${esc(u.marca || '—')}</td><td class="k">Modelo</td><td>${esc(u.modelo || '—')}</td></tr></table>
      <h2>Documentos legales</h2>
      <table class="g"><thead><tr><th>Documento</th><th style="width:20%">Vencimiento</th><th style="width:30%">Estado</th></tr></thead><tbody>
        ${p.documentos.map(d => `<tr><td>${esc(d.label)}${d.placa ? ', <b>' + esc(d.placa) + '</b>' : ''}</td><td>${fF(d.vence)}</td><td>${docTxt(d)}</td></tr>`).join('')}</tbody></table>
      ${p.motos.length ? `<h2>Motos</h2><table class="g"><thead><tr><th style="width:13%">Placa</th><th>Marca / modelo</th><th style="width:18%">Propiedad</th><th style="width:28%">Uso</th></tr></thead><tbody>
        ${p.motos.map(m => `<tr><td><span class="plate">${esc(m.placa)}</span></td><td>${esc([m.marca, m.modelo].filter(Boolean).join(' ') || '—')}</td>
          <td>${{ propia: 'Del mensajero', empresa: 'De la empresa', alquilada: 'Alquilada' }[m.propiedad] || ''}${m.propietario ? '<div class="small muted">' + esc(m.propietario) + '</div>' : ''}</td>
          <td>${m.tipo === 'temporal' ? `Por días: ${fF(m.desde)} a ${fF(m.hasta)}` : m.principal ? 'Fija, principal' : 'Fija'}</td></tr>`).join('')}</tbody></table>` : ''}
      <h2>Indicadores del periodo</h2>
      ${kp([[pct(s.cumplimiento), `Cumplimiento (${s.hechos}/${s.esperados})`, tone(s.cumplimiento)], [pct(s.puntualidad), 'Puntualidad', tone(s.puntualidad)], [s.faltantes, 'Días sin diligenciar', s.faltantes ? 'bad' : 'ok'],
        [s.tardios, 'Tardías', s.tardios ? 'warn' : ''], [s.aptos, 'Aptas', 'ok'], [s.observaciones, 'Con observaciones', s.observaciones ? 'warn' : ''], [s.no_aptos, 'NO aptas', s.no_aptos ? 'bad' : 'ok']])}
      <div class="two avoid" style="grid-template-columns:1fr 1.4fr;margin-top:var(--s2)">
        <div><h2 style="margin-top:0">Calendario</h2><div class="cal">${['L', 'M', 'M', 'J', 'V', 'S', 'D'].map(x => `<span class="h">${x}</span>`).join('')}${'<span></span>'.repeat(pad)}${p.dias.map(d => `<span class="${d.estado}${d.resultado === 'No Apto' ? ' na' : ''}">${+d.fecha.slice(8)}</span>`).join('')}</div>
          <div class="leg"><span><i style="background:var(--ok-bg);border-color:var(--ok)"></i>A tiempo</span><span><i style="background:var(--warn-bg);border-color:var(--warn)"></i>Tarde</span><span><i style="background:var(--bad-bg);border-color:var(--bad)"></i>No diligenció</span><span><i style="background:var(--surface-2)"></i>No laboral</span><span><i style="outline:2px solid var(--bad)"></i>No apta</span></div></div>
        <div><h2 style="margin-top:0">Ítems que más fallaron</h2>${p.top_fallas.length ? (() => { const mx = p.top_fallas[0].n; return `<table class="g"><tbody>${p.top_fallas.slice(0, 8).map(f => `<tr><td style="width:45%">${esc(f.label)}</td><td><div class="bar"><i class="${META.checks.find(c => c.key === f.key)?.critical ? 'bad' : ''}" style="width:${f.n / mx * 100}%"></i></div></td><td class="n" style="width:10%">${f.n}</td></tr>`).join('')}</tbody></table>`; })() : '<div class="box muted">Sin fallas en el periodo.</div>'}</div>
      </div>
      <h2>Inspecciones (${p.inspecciones.length})</h2>
      ${p.inspecciones.length ? `<table class="g"><thead><tr><th style="width:12%">Fecha</th><th style="width:10%">Hora</th><th style="width:10%">Estado</th><th style="width:15%">Resultado</th><th>Ítems que no cumplen</th><th>Observaciones</th></tr></thead><tbody>
        ${p.inspecciones.map(i => `<tr><td>${fF(i.fecha)}</td><td>${h12(i.hora_local)}</td><td>${pl(i.tarde ? 'Tarde' : 'A tiempo')}</td><td>${pl(i.resultado)}</td><td class="small">${i.fallas.map(k => esc(labelOf(k))).join(', ') || '—'}</td><td class="small">${esc(i.observaciones || '')}</td></tr>`).join('')}</tbody></table>`
        : '<div class="box muted">Sin inspecciones en el periodo.</div>'}
      ${p.dias.some(d => d.estado === 'falta') ? `<h2>Días sin diligenciar</h2><div class="box small">${p.dias.filter(d => d.estado === 'falta').map(d => fF(d.fecha)).join(', ')}</div>` : ''}
      <h2>Hallazgos</h2>
      ${p.hallazgos.length ? `<table class="g"><thead><tr><th style="width:11%">Fecha</th><th>Hallazgo</th><th style="width:8%">Tipo</th><th>Acción requerida</th><th style="width:11%">Compromiso</th><th style="width:10%">Estado</th></tr></thead><tbody>
        ${p.hallazgos.map(h => `<tr><td>${fF(h.fecha)}</td><td>${esc(h.descripcion)}</td><td>${pl(h.tipo)}</td><td>${esc(h.accion_requerida || '')}</td><td>${fF(h.fecha_compromiso)}</td><td>${pl(h.estado)}</td></tr>`).join('')}</tbody></table>`
        : '<div class="box muted">Sin hallazgos.</div>'}
      <div class="sig"><div>${esc(u.full_name)}<small>Colaborador</small></div><div>${esc(u.responsable || '&nbsp;')}<small>Responsable</small></div></div>
      ${footer()}`;
  }

  // ================= REPORTE DEL PERIODO =================
  async function periodo() {
    const d = await api(`/api/admin/dashboard?from=${encodeURIComponent(P.from || '')}&to=${encodeURIComponent(P.to || '')}`);
    const k = d.kpis, R = d.resultados, tot = k.total_inspecciones || 1;
    document.title = `Reporte ${d.rango.from} a ${d.rango.to}`;
    const mx = Math.max(1, ...d.top_fallas.map(f => f.n));
    return `${header('Reporte consolidado de inspecciones preoperacionales', `${esc(sedeLabel())}, del ${fL(d.rango.from)} al ${fL(d.rango.to)}`, [
      ['Desde', fF(d.rango.from)], ['Hasta', fF(d.rango.to)], ['Mensajeros', String(d.hoy.activos)]])}
      <h2>Indicadores</h2>
      ${kp([[pct(k.cumplimiento), `Cumplimiento (${k.hechos}/${k.esperados})`, tone(k.cumplimiento)], [pct(k.a_tiempo), 'A tiempo', tone(k.a_tiempo)], [k.faltantes, 'Días-mensajero sin inspección', k.faltantes ? 'bad' : 'ok'], [k.tardios, 'Tardías', k.tardios ? 'warn' : '']])}
      ${kp([[k.total_inspecciones, 'Inspecciones registradas'], [`${k.no_aptos}`, `NO aptas (${pct(k.tasa_no_apto)})`, k.no_aptos ? 'bad' : 'ok'], [d.hallazgos.abiertos + d.hallazgos.en_proceso, `Hallazgos abiertos, ${d.hallazgos.vencidos} vencidos`, d.hallazgos.vencidos ? 'bad' : ''], [d.documentos.vencidos, `Documentos vencidos, ${d.documentos.por_vencer} por vencer`, d.documentos.vencidos ? 'bad' : 'ok']])}
      <h2>Tendencia de diligenciamiento</h2>
      ${window.RP_TEND.grafico(d.serie, { modo: 'impreso' })}
      <div class="two avoid">
        <div><h2>Resultados</h2><table class="g"><thead><tr><th>Resultado</th><th class="n">Cantidad</th><th class="n">%</th></tr></thead><tbody>
          ${['Apto', 'Apto con Observaciones', 'No Apto'].map(x => `<tr><td>${pl(x)}</td><td class="n">${R[x]}</td><td class="n">${Math.round(R[x] / tot * 1000) / 10}%</td></tr>`).join('')}</tbody></table></div>
        <div><h2>Ítems que más fallan</h2>${d.top_fallas.length ? `<table class="g"><tbody>${d.top_fallas.map(f => `<tr><td style="width:48%">${esc(f.label)}${f.critico ? '<span class="crit">CRÍTICO</span>' : ''}</td><td><div class="bar"><i class="${f.critico ? 'bad' : ''}" style="width:${f.n / mx * 100}%"></i></div></td><td class="n" style="width:10%">${f.n}</td></tr>`).join('')}</tbody></table>` : '<div class="box muted">Sin fallas.</div>'}</div>
      </div>
      ${d.sedes.length > 1 ? `<h2>Comparativo por sede</h2>
      <table class="g"><thead><tr><th>Sede</th><th class="n">Mensajeros</th><th class="n">Esperadas</th><th class="n">Hechas</th><th class="n">Tardías</th><th class="n">No apto</th><th class="n">Cumplimiento</th></tr></thead><tbody>
        ${d.sedes.map(x => `<tr><td>${esc(x.nombre)}</td><td class="n">${x.mensajeros}</td><td class="n">${x.esperados}</td><td class="n">${x.hechos}</td><td class="n">${x.tardios}</td><td class="n">${x.no_aptos}</td><td class="n"><b>${pct(x.cumplimiento)}</b></td></tr>`).join('')}</tbody></table>` : ''}
      <h2>Cumplimiento por mensajero</h2>
      <table class="g"><thead><tr><th>Mensajero</th>${d.sedes.length > 1 ? '<th style="width:16%">Sede</th>' : ''}<th style="width:10%">Placa</th><th class="n">Esperadas</th><th class="n">Hechas</th><th class="n">Faltantes</th><th class="n">Tardías</th><th class="n">No apto</th><th class="n">Cumplimiento</th></tr></thead><tbody>
        ${d.ranking.map(r => `<tr><td>${esc(r.nombre)}</td>${d.sedes.length > 1 ? `<td class="small">${esc(r.sede || '')}</td>` : ''}<td>${esc(r.placa || '')}</td><td class="n">${r.esperados}</td><td class="n">${r.hechos}</td><td class="n" style="${r.faltantes ? 'color:var(--bad);font-weight:700' : ''}">${r.faltantes}</td><td class="n">${r.tardios}</td><td class="n">${r.no_aptos}</td><td class="n"><b>${pct(r.cumplimiento)}</b></td></tr>`).join('')}</tbody></table>
      <h2>Diligenciamiento diario</h2>
      <table class="g"><thead><tr><th>Fecha</th><th class="n">Esperadas</th><th class="n">Hechas</th><th class="n">A tiempo</th><th class="n">Tardías</th><th class="n">Faltantes</th><th class="n">Cumplimiento</th></tr></thead><tbody>
        ${d.serie.map(x => `<tr><td>${fL(x.fecha)}</td><td class="n">${x.esperados}</td><td class="n">${x.hechos}</td><td class="n">${x.hechos - x.tardios}</td><td class="n">${x.tardios}</td><td class="n">${x.esperados - x.hechos}</td><td class="n">${pct(x.esperados ? Math.round(x.hechos / x.esperados * 1000) / 10 : null)}</td></tr>`).join('')}</tbody></table>
      <div class="sig"><div>&nbsp;<small>Elaborado por</small></div><div>&nbsp;<small>Aprobado por</small></div></div>
      ${footer()}`;
  }

  // ================= LIQUIDACIÓN =================
  async function liquidacion() {
    const l = await api('/api/admin/liq/' + encodeURIComponent(P.id));
    const r = l.resultado || {}, $$ = n => (n < 0 ? '-$' : '$') + Math.abs(Math.round(n || 0)).toLocaleString('es-CO');
    const EST = { EN_DILIGENCIAMIENTO: 'Sin enviar', ENVIADA: 'Por revisar', OBSERVADA: 'Devuelta', APROBADA: 'Aprobada', ANULADA: 'Anulada' };
    const trs = l.operadores.flatMap(o => o.transferencias.map(t => ({ ...t, op: o.nombre })));
    const ves = l.operadores.flatMap(o => o.veredas.map(v => ({ ...v, op: o.nombre })));
    document.title = `Liquidación ${l.full_name} ${l.fecha}`;
    return `${header('Liquidación diaria del mensajero', fL(l.fecha), [['N.º', String(l.id).padStart(6, '0')], ['Fecha', fF(l.fecha)], ['Estado', `<b>${esc(EST[l.estado])}</b>`]])}
      <table class="kv"><tr><td class="k">Mensajero</td><td>${esc(l.full_name)}</td><td class="k">Sede</td><td>${esc(l.sede || '—')}</td></tr>
        <tr><td class="k">Jornada</td><td>${esc(l.esquema_txt)}${l.linea > 1 ? ', línea ' + l.linea : ''}</td><td class="k">Zona / mínimo</td><td>${l.zona_nombre ? esc(l.zona_nombre) + ', ' + l.paqueteo_minimo + ' paquetes' + (l.minimo_motivo ? ' (especial: ' + esc(l.minimo_motivo) + ')' : '') : '—'}</td></tr></table>
      <h2>Planilla y dinero por operador</h2>
      <table class="g"><thead><tr><th>Operador</th><th class="c">Planilla</th><th class="c">Devueltos</th><th class="c">Dobles</th><th class="c">En oficina</th><th class="c">Gestionados</th><th class="c">Domicilios</th><th class="c">Cuotas</th><th class="c">Transf.</th><th class="c">Efectivo</th><th class="c">Veredas</th></tr></thead><tbody>
      ${l.operadores.map(o => { const tr = o.transferencias.reduce((a, t) => a + t.monto, 0); return `<tr><td><b>${esc(o.nombre)}</b></td><td class="c">${o.planilla.total}</td><td class="c">${o.maneja_desglose ? o.planilla.devoluciones : '—'}</td><td class="c">${o.maneja_desglose ? o.planilla.dobles : '—'}</td><td class="c">${o.maneja_desglose ? o.planilla.dejados : '—'}</td><td class="c"><b>${o.planilla.total - o.planilla.dobles - o.planilla.dejados}</b></td><td class="c">${o.maneja_recaudo ? $$(o.recaudo.domicilios) : '—'}</td><td class="c">${o.maneja_recaudo ? $$(o.recaudo.cuotas) : '—'}</td><td class="c">${o.maneja_recaudo ? $$(tr) : '—'}</td><td class="c">${o.maneja_recaudo ? $$(o.recaudo.domicilios + o.recaudo.cuotas - tr) : '—'}</td><td class="c">${o.maneja_veredas ? o.veredas.length : '—'}</td></tr>`; }).join('')}
      </tbody></table>
      <h2>Resultado</h2>
      ${kp([[r.gestionadosTotales, 'Paquetes gestionados'], [r.extrasAPagar, 'Extras sobre el mínimo'], [$$(r.totalAPagar), 'Total a pagar al mensajero', 'ok'], [$$(r.recaudoTotal), 'Efectivo recaudado'], [$$(r.efectivoNeto), r.efectivoNeto < 0 ? 'La empresa le debe' : 'Efectivo a entregar', r.efectivoNeto < 0 ? 'bad' : '']])}
      <table class="kv"><tr><td class="k">Pago por paquetes</td><td>${r.paquetesPagables} × ${$$(r.tarifaAplicada)} = <b>${$$(r.pagoPaquetes)}</b></td><td class="k">Pago por veredas</td><td>${r.veredasTotales} × ${$$(l.tarifas.vereda)} = <b>${$$(r.pagoVeredas)}</b></td></tr>
        <tr><td class="k">Otros pagos</td><td colspan="3">${$$(l.otros_pagos)}${l.otros_motivo ? ', ' + esc(l.otros_motivo) : ''}</td></tr></table>
      ${trs.length ? `<h2>Transferencias (${trs.length})</h2><table class="g"><thead><tr><th>Operador</th><th class="c">Valor</th><th>Canal</th><th>Referencia</th><th class="c">Hora</th><th>Titular</th><th>Verificación</th></tr></thead><tbody>
        ${trs.map(t => `<tr><td>${esc(t.op)}</td><td class="c">${$$(t.monto)}</td><td>${esc(t.canal)}</td><td>${esc(t.referencia)}</td><td class="c">${h12(t.hora)}</td><td>${esc(t.titular || '')}</td><td>${esc(t.verificacion.toLowerCase())}${t.nota ? ': ' + esc(t.nota) : ''}</td></tr>`).join('')}</tbody></table>` : ''}
      ${ves.length ? `<h2>Veredas (${ves.length})</h2><table class="g"><thead><tr><th>Operador</th><th>Municipio / vereda</th><th>Dirección</th><th>Paciente</th></tr></thead><tbody>${ves.map(v => `<tr><td>${esc(v.op)}</td><td>${esc(v.municipio)}</td><td>${esc(v.direccion || '')}</td><td>${esc(v.paciente || '')}</td></tr>`).join('')}</tbody></table>` : ''}
      <div class="sig" style="margin-top:var(--s8)"><div>${esc(l.full_name)}<small>Mensajero, entrega ${$$(Math.max(0, r.efectivoNeto))}</small></div><div>${esc(l.aprobada_por_nombre || '&nbsp;')}<small>Liquidador, recibe</small></div></div>
      ${footer(l.aprobada_at ? `Aprobada el ${esc(new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', dateStyle: 'short', timeStyle: 'short' }).format(new Date(l.aprobada_at)))}, motor ${esc(l.engine_version || '')}` : 'Liquidación sin aprobar')}`;
  }

  // ================= LIQUIDACIÓN: HOJA DEL DÍA (horizontal) =================
  const landscape = () => { const st = document.createElement('style'); st.textContent = '@page{size:letter landscape;margin:10mm}.doc{width:11in;min-height:8.5in}'; document.head.appendChild(st); };
  const $$ = n => (n < 0 ? '-$' : '$') + Math.abs(Math.round(n || 0)).toLocaleString('es-CO');
  const EST_L = { EN_DILIGENCIAMIENTO: 'Sin enviar', ENVIADA: 'Por revisar', OBSERVADA: 'Devuelta', APROBADA: 'Aprobada', ANULADA: 'Anulada' };
  function calcL(f, ops, t) {
    let gest = 0, rec = 0, ver = 0;
    for (const o of ops) { const c = f.celdas[o.id] || {}, k = o.campos; gest += c.total - (k.dobles ? c.dobles : 0) - (k.dejados ? c.dejados : 0); rec += (k.domicilios ? c.domicilios : 0) + (k.cuotas ? c.cuotas : 0) - (k.transferencias ? c.transferencias : 0); ver += k.veredas ? c.veredas : 0; }
    const ex = Math.max(0, gest - (f.minimo || 0)), tf = f.tarifas || t;
    const pag = { RUTA_ESTANDAR: ex * tf.extraEstandar, PRIORITARIO: ex * tf.extraPrioritario, APOYO_EXTERNO_RUTA: gest * tf.externoRuta, APOYO_EXTERNO_PRIORITARIO: gest * tf.externoPrioritario }[f.esquema] || 0;
    const pagos = pag + ver * tf.vereda + (f.otros_pagos || 0);
    return { gest, pagos, rec, neto: rec - pagos };
  }
  async function liqdia() {
    landscape();
    const h = await api('/api/admin/liq/hoja?fecha=' + encodeURIComponent(P.fecha || ''));
    const filas = h.filas.filter(f => f.estado !== 'ANULADA'), r = h.resumen;
    document.title = `Liquidación ${h.sede.nombre} ${h.fecha}`;
    const opCols = o => [['total', 'Plan.'], ...(o.campos.dobles || o.campos.dejados ? [['gest', 'Gest.']] : []), ...(o.campos.domicilios || o.campos.cuotas ? [['cob', 'Cobrado']] : []), ...(o.campos.transferencias ? [['transferencias', 'Transf.']] : []), ...(o.campos.veredas ? [['veredas', 'Ver.']] : [])];
    const opVal = (f, o, k) => { const c = f.celdas[o.id] || {}; return k === 'gest' ? c.total - (o.campos.dobles ? c.dobles : 0) - (o.campos.dejados ? c.dejados : 0) : k === 'cob' ? $$((o.campos.domicilios ? c.domicilios : 0) + (o.campos.cuotas ? c.cuotas : 0)) : k === 'transferencias' ? (c.transferencias ? $$(c.transferencias) : '—') : (c[k] || 0); };
    return `${header('Liquidación diaria, ' + h.sede.nombre, fL(h.fecha), [['Sede', esc(h.sede.nombre)], ['Fecha', fF(h.fecha)], ['Liquidaciones', String(filas.length)]])}
      ${kp([[r.aprobadas + ' / ' + r.lineas, 'Aprobadas'], [r.faltan, 'Sin llenar', r.faltan ? 'bad' : 'ok'], [r.excusas, 'Con excusa'], [r.gestionados.toLocaleString('es-CO'), 'Paquetes'], [$$(r.pagamos), 'Le pagamos'], [$$(r.neto), 'Efectivo a recibir', 'ok']])}
      <table class="g lqp"><thead><tr><th rowspan="2">#</th><th rowspan="2">Mensajero</th><th rowspan="2">Jornada</th>${h.operadores.map(o => `<th colspan="${opCols(o).length}" class="c">${esc(o.nombre)}</th>`).join('')}<th rowspan="2" class="c">Le pagamos</th><th rowspan="2" class="c">Efectivo</th><th rowspan="2" class="c">Entrega</th><th rowspan="2">Estado</th><th rowspan="2" style="width:1.3in">Firma</th></tr>
        <tr>${h.operadores.map(o => opCols(o).map(([, t]) => `<th class="c">${t}</th>`).join('')).join('')}</tr></thead>
      <tbody>${filas.map((f, i) => { const x = calcL(f, h.operadores, h.tarifas); return `<tr><td class="c">${i + 1}</td><td><b>${esc(f.nombre)}</b>${f.linea > 1 ? ' (L' + f.linea + ')' : ''}</td><td>${esc((h.esquemas.find(e => e.valor === f.esquema) || {}).corto || '')}${f.zona ? '<br><small>' + esc(f.zona) + ', mín. ' + f.minimo + '</small>' : ''}</td>
        ${h.operadores.map(o => opCols(o).map(([k]) => `<td class="c">${opVal(f, o, k)}</td>`).join('')).join('')}
        <td class="c">${$$(x.pagos)}</td><td class="c">${$$(x.rec)}</td><td class="c"><b>${$$(x.neto)}</b></td><td>${EST_L[f.estado]}</td><td></td></tr>`; }).join('')}
      <tr class="tot"><td></td><td><b>Total</b></td><td></td>${h.operadores.map(o => opCols(o).map(([k]) => `<td class="c">${k === 'cob' ? $$(filas.reduce((a, f) => a + (o.campos.domicilios ? f.celdas[o.id].domicilios : 0) + (o.campos.cuotas ? f.celdas[o.id].cuotas : 0), 0)) : k === 'transferencias' ? $$(filas.reduce((a, f) => a + f.celdas[o.id].transferencias, 0)) : filas.reduce((a, f) => a + Number(opVal(f, o, k)), 0)}</td>`).join('')).join('')}
        <td class="c">${$$(r.pagamos)}</td><td class="c">${$$(r.recaudo)}</td><td class="c"><b>${$$(r.neto)}</b></td><td></td><td></td></tr></tbody></table>
      ${h.sin_liquidacion.length ? `<h2>Sin liquidación</h2><table class="g"><tbody>${h.sin_liquidacion.map(u => `<tr><td><b>${esc(u.nombre)}</b></td><td>${u.novedad ? esc(h.novedades[u.novedad.tipo][0]) + (u.novedad.nota ? ', ' + esc(u.novedad.nota) : '') : '<b style="color:var(--bad)">No llenó</b>'}</td></tr>`).join('')}</tbody></table>` : ''}
      <div class="sig" style="margin-top:var(--s6)"><div>&nbsp;<small>Liquidador</small></div><div>&nbsp;<small>Tesorería / recibe</small></div></div>
      ${footer(`Hora de corte ${h12(h.hora_corte)}, Le pagamos = extras × tarifa + veredas + otros pagos, Entrega = efectivo − le pagamos`)}`;
  }

  // ================= LIQUIDACIÓN: INFORME DEL PERIODO =================
  async function liqinforme() {
    const q = 'from=' + encodeURIComponent(P.from || '') + '&to=' + encodeURIComponent(P.to || '');
    const [d, h, sg] = await Promise.all([api('/api/admin/liq/informe?' + q), api('/api/admin/liq/historial?' + q), api('/api/admin/liq/seguimiento?' + q)]);
    const k = d.kpis, pc = v => v == null ? '—' : v + '%';
    document.title = `Informe liquidación ${d.sede.nombre} ${d.from} a ${d.to}`;
    return `${header('Informe de liquidación, ' + d.sede.nombre, `Del ${fL(d.from)} al ${fL(d.to)}`, [['Sede', esc(d.sede.nombre)], ['Desde', fF(d.from)], ['Hasta', fF(d.to)]])}
      ${kp([[$$(k.neto), 'Efectivo a recibir', 'ok'], [$$(k.pagamos), 'Pagado a mensajeros'], [$$(k.transferencias), `Transferencias (${pc(k.pct_transferencias)})`], [k.gestionados.toLocaleString('es-CO'), 'Paquetes'], [pc(k.cumplimiento), 'Cumplimiento', k.cumplimiento >= 95 ? 'ok' : k.cumplimiento >= 80 ? 'warn' : 'bad'], [pc(k.a_tiempo), 'A tiempo']])}
      ${kp([[k.liquidaciones, 'Liquidaciones'], [k.pendientes, 'Sin aprobar', k.pendientes ? 'warn' : 'ok'], [k.faltantes, 'Días sin llenar', k.faltantes ? 'bad' : 'ok'], [k.excusas, 'Con excusa'], [k.rojas, 'Alertas rojas', k.rojas ? 'bad' : ''], [k.dias_negativos, 'Empresa debió', k.dias_negativos ? 'bad' : '']])}
      <h2>Por día</h2><table class="g"><thead><tr><th>Día</th><th class="c">Liquid.</th><th class="c">Aprobadas</th><th class="c">Sin llenar</th><th class="c">Excusas</th><th class="c">Paquetes</th><th class="c">Le pagamos</th><th class="c">Efectivo a recibir</th></tr></thead>
        <tbody>${h.dias.map(x => `<tr><td>${fF(x.fecha)} <small>${DIA[dObj(x.fecha).getUTCDay()]}</small></td><td class="c">${x.lineas}</td><td class="c">${x.aprobadas}</td><td class="c">${x.faltan || ''}</td><td class="c">${x.excusas || ''}</td><td class="c">${x.gestionados}</td><td class="c">${$$(x.pagamos)}</td><td class="c"><b>${$$(x.neto)}</b></td></tr>`).join('')}</tbody></table>
      <h2>Por mensajero</h2><table class="g"><thead><tr><th>Mensajero</th><th class="c">Cumplimiento</th><th class="c">Sin llenar</th><th class="c">Excusas</th><th class="c">Tarde</th><th class="c">Paquetes</th><th class="c">Le pagamos</th><th class="c">Entregó</th></tr></thead>
        <tbody>${sg.mensajeros.filter(m => m.esperadas || m.jornadas).map(m => `<tr><td>${esc(m.nombre)}</td><td class="c">${pc(m.cumplimiento)}</td><td class="c">${m.faltan || ''}</td><td class="c">${m.excusas || ''}</td><td class="c">${m.tarde || ''}</td><td class="c">${m.gestionados}</td><td class="c">${$$(m.pagamos)}</td><td class="c"><b>${$$(m.neto)}</b></td></tr>`).join('')}</tbody></table>
      <h2>Por operador</h2><table class="g"><thead><tr><th>Operador</th><th class="c">Paquetes gestionados</th><th class="c">Devueltos</th><th class="c">Cobrado</th></tr></thead>
        <tbody>${d.por_operador.map(o => `<tr><td>${esc(o.nombre)}</td><td class="c">${o.gestionados}</td><td class="c">${o.devoluciones}</td><td class="c">${$$(o.cobrado)}</td></tr>`).join('')}</tbody></table>
      ${footer()}`;
  }

  const TIPOS = { liqdia: ['Liquidación del día', liqdia], liqinforme: ['Informe de liquidación', liqinforme], liquidacion: ['Liquidación', liquidacion], inspeccion: ['Inspección', inspeccion], dia: ['Reporte del día', dia], mensajero: ['Reporte de mensajero', mensajero], periodo: ['Reporte del periodo', periodo] };
  $('pBtn').onclick = () => window.print();
  $('cBtn').onclick = () => { window.close(); setTimeout(() => history.length > 1 ? history.back() : location.replace('/admin'), 100); };

  (async () => {
    try {
      const t = TIPOS[P.tipo];
      if (!t) throw new Error('Tipo de documento no válido');
      META = await api('/api/admin/meta');
      $('doc').innerHTML = await t[1]();
      $('tbTitle').textContent = t[0];
      // Espera a que carguen las fotos (máx. 5 s) antes de abrir la impresión
      await Promise.race([
        Promise.all([...document.images].map(im => im.complete ? 0 : new Promise(r => { im.onload = im.onerror = r; }))),
        new Promise(r => setTimeout(r, 5000)),
      ]);
      if (P.auto !== '0') setTimeout(() => window.print(), 250);
    } catch (e) {
      $('doc').outerHTML = `<div class="err"><b>No se pudo generar el documento</b><p>${esc(e.message)}</p></div>`;
      $('tbTitle').textContent = 'Error';
    }
  })();
})();
