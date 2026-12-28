#!/usr/bin/env node
'use strict';
/* Comprueba el contraste de los tokens de color de DESIGN.md (parte 2).
 * Lee los tokens directamente de public/app.css (tema claro y noche) y de public/print.css.
 * Uso: node scripts/check-contrast.js  → sale con código 1 si algún par no cumple. */
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');

function parseTokens(css) {
  const out = {};
  const re = /(--[a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{3,8})\s*;/g;
  let m;
  while ((m = re.exec(css))) out[m[1]] = m[2].toLowerCase();
  return out;
}
function block(css, startRe) {
  const m = startRe.exec(css);
  if (!m) return '';
  let i = css.indexOf('{', m.index), depth = 0, j = i;
  for (; j < css.length; j++) {
    if (css[j] === '{') depth++;
    else if (css[j] === '}') { depth--; if (!depth) break; }
  }
  return css.slice(i + 1, j);
}
function rgb(hex) {
  let c = hex.replace('#', '');
  if (c.length === 3) c = c.split('').map(x => x + x).join('');
  return [0, 2, 4].map(i => parseInt(c.slice(i, i + 2), 16) / 255);
}
function lum(hex) {
  const [r, g, b] = rgb(hex).map(v => v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function ratio(a, b) {
  const l1 = lum(a), l2 = lum(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

const appCss = fs.readFileSync(path.join(root, 'public/app.css'), 'utf8');
const printCss = fs.readFileSync(path.join(root, 'public/print.css'), 'utf8');
const light = parseTokens(block(appCss, /:root\s*\{/));
const dark = parseTokens(block(appCss, /:root\[data-theme="dark"\]\s*\{/));
const print = parseTokens(block(printCss, /:root\s*\{/));

// Resolver alias (--ok-bg etc. definidos con var(--x))
function resolve(tokens, key) {
  let v = tokens[key];
  for (let i = 0; i < 5 && v && /^var\(/.test(v); i++) v = tokens[v.replace(/^var\(|\)$/g, '')];
  return v;
}
function fill(tokens) {
  const out = {};
  for (const k of Object.keys(tokens)) out[k] = resolve(tokens, k);
  // alias cortos de app.css
  const alias = { '--bad': ['--bad'], '--ok': ['--ok'], '--warn': ['--warn'], '--na': ['--na'], '--line': ['--line'] };
  for (const [k, src] of Object.entries(alias)) if (!out[k]) out[k] = out[src[0]];
  return out;
}

// [descripción, texto, fondo, mínimo]
const T = {
  bg: '--bg', surface: '--surface', surface2: '--surface-2', ink: '--ink', muted: '--muted',
  accent: '--accent', accentInk: '--accent-ink', sel: '--sel', field: '--field-border',
  ok: '--ok', okBg: '--ok-bg', warn: '--warn', warnBg: '--warn-bg', bad: '--bad', badBg: '--bad-bg', na: '--na', naBg: '--na-bg',
};
function pairs(t) {
  const g = k => t[T[k]];
  return [
    ['texto sobre fondo', g('ink'), g('bg'), 4.5],
    ['texto sobre superficie', g('ink'), g('surface'), 4.5],
    ['texto sobre superficie 2', g('ink'), g('surface2'), 4.5],
    ['texto sobre selección', g('ink'), g('sel'), 4.5],
    ['secundario sobre fondo', g('muted'), g('bg'), 4.5],
    ['secundario sobre superficie', g('muted'), g('surface'), 4.5],
    ['secundario sobre superficie 2', g('muted'), g('surface2'), 4.5],
    ['neutro sobre su fondo', g('na'), g('naBg'), 4.5],
    ['acento sobre fondo', g('accent'), g('bg'), 4.5],
    ['acento sobre superficie', g('accent'), g('surface'), 4.5],
    ['texto de botón sobre acento', g('accentInk'), g('accent'), 4.5],
    ['correcto sobre su fondo', g('ok'), g('okBg'), 4.5],
    ['correcto sobre superficie', g('ok'), g('surface'), 4.5],
    ['correcto sobre fondo', g('ok'), g('bg'), 4.5],
    ['atención sobre su fondo', g('warn'), g('warnBg'), 4.5],
    ['atención sobre superficie', g('warn'), g('surface'), 4.5],
    ['atención sobre fondo', g('warn'), g('bg'), 4.5],
    ['error sobre su fondo', g('bad'), g('badBg'), 4.5],
    ['error sobre superficie', g('bad'), g('surface'), 4.5],
    ['error sobre fondo', g('bad'), g('bg'), 4.5],
    ['borde de campo sobre superficie', g('field'), g('surface'), 3],
    ['borde de campo sobre fondo', g('field'), g('bg'), 3],
    ['foco (acento) sobre superficie', g('accent'), g('surface'), 3],
    ['foco (acento) sobre fondo', g('accent'), g('bg'), 3],
  ];
}

let failed = 0;
for (const [name, tokens, label] of [
  ['Tema claro (app.css)', fill(light), 'claro'],
  ['Tema noche (app.css)', fill(dark), 'noche'],
  ['Impresión (print.css)', fill(print), 'impresión'],
]) {
  console.log('\n' + name);
  for (const [desc, a, b, min] of pairs(tokens)) {
    if (!a || !b) { console.log('  FALTA token en:', desc, a, b); failed++; continue; }
    const r = ratio(a, b), ok = r >= min;
    if (!ok) failed++;
    console.log(`  ${ok ? 'OK  ' : 'FALLA'}  ${r.toFixed(2).padStart(5)}:1  (mín ${min})  ${desc}  ${a} sobre ${b}`);
  }
}
console.log(failed ? `\n${failed} comprobación(es) fallaron.` : '\nTodas las comprobaciones de contraste pasaron.');
process.exit(failed ? 1 : 0);
