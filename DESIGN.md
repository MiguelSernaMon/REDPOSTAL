# DESIGN.md — Red Postal · Rediseño visual

Documento vivo del rediseño de la interfaz de la app de **Red Postal** (mensajería, Colombia).
Lo leen y lo actualizan **todas las partes del rediseño** (partes 1 a 6). Si una parte cambia una
regla, un token o una pantalla, la actualiza aquí en el mismo cambio.

- **Parte 1 (hecha):** diagnóstico + este documento. Sin cambios de interfaz.
- **Parte 2 (hecha):** base visual: tokens claro/noche, tipografía autoalojada, menú Pantalla, íconos Lucide, forma y foco. Ver *Registro de partes*.
- **Partes 3 a 6:** pendientes (ver *Registro de partes* al final).

---

## 1. Contexto

App web propia (vanilla JS, sin frameworks de UI) con dos módulos y dos públicos muy distintos:

| Módulo | Ruta | Qué hace |
|---|---|---|
| Inspección preoperacional de motos | `/admin` (pestañas Resumen, Alertas, Inspecciones, Hallazgos, Mensajeros, Motos, Sedes, Administradores, Ajustes) y `/m` | El mensajero diligencia cada día el Anexo 1 desde el celular; el administrador monitorea cumplimiento, alertas, hallazgos y documentos. |
| Liquidación diaria | `/admin` → módulo Liquidación (Hoja del día, Historial, Informe, Seguimiento, Configuración) y pestaña Liquidación en `/m` | Cuadre diario del efectivo por mensajero y pago de extras, veredas y otros pagos. La **Hoja del día** es una hoja de cálculo con teclado tipo Excel. |
| Login | `/login` | Ingreso de administradores y mensajeros. |
| Impresiones | `/imprimir?tipo=…` | Inspección (Anexo 1), reporte del día, reporte del período, reporte por mensajero, liquidación individual, hoja del día horizontal e informe de liquidación. Tamaño carta, con firma. |

**Quiénes lo usan**

- **Administradores y liquidadores:** hasta 15 horas al día frente a un computador, con tablas y números. Necesitan densidad, orden, números alineados, totales fáciles de encontrar, foco de teclado y menos fatiga visual.
- **Mensajeros:** unos minutos al día, en celulares de gama baja, a veces bajo el sol. Necesitan letra y botones grandes, contraste real, poco peso de página y cero adornos.

**Qué no debe cambiar el rediseño:** la lógica de negocio, las reglas del motor de liquidación, los
endpoints, los permisos por sede, el borrador sin señal del mensajero, ni el formato de los Excel
exportados. El rediseño es visual y de interacción, no funcional.

---

## 2. Dirección visual

> **La planilla y la guía postal.**

La app debe verse como una herramienta de oficio, hecha para este trabajo: **columnas alineadas,
líneas finas, casillas claras y un total que se encuentra de inmediato**. La inspiración viene de
la planilla de liquidación y de la guía/remisión postal colombiana: encabezados de campo, casillas
de verificación, renglones numerados, rótulos breves, sellos de estado. Se nota en la
**estructura** (rejillas, alineación, jerarquía, reglas), **no** con dibujos decorativos,
texturas ni imitación literal de papel.

- **Densidad con aire:** filas compactas y consistentes, separadas por líneas finas, no por tarjetas.
  Se usa primero **espacio, alineación y líneas**; la tarjeta redondeada es el último recurso (solo
  para un objeto realmente autocontenido, si acaso).
- **Números primero:** todo importe, conteo, fecha y porcentaje va en cifras tabulares, alineado a
  la derecha dentro de su columna, con la unidad ($) en el encabezado o en una columna, no repetida
  en cada celda salvo donde ayude a leer.
- **Jerarquía por tipografía y reglas:** títulos firmes y cortos, rótulos pequeños y discretos
  (sin mayúsculas espaciadas), líneas de 1 px para separar secciones, encabezados de columna que
  no compiten con los datos.
- **Sobriedad general:** todo alrededor de la hoja del día es callado. Ningún elemento decorativo
  que no comunique estado, dato o acción.
- **Un solo lenguaje para los dos módulos:** Inspección y Liquidación comparten la misma base
  visual; el módulo se distingue por su menú y su contenido, no por cambiar de tema de color ni
  de tipografía.

### El elemento memorable: la hoja del día

La **Hoja del día** de Liquidación es la pieza firma del rediseño y donde se concentra el
presupuesto visual. Debe sentirse como una planilla impresa llevada a pantalla:

- Encabezado de hoja con sede, fecha, jornada y hora de corte, como el membrete de una guía.
- Rejilla limpia: columnas agrupadas con rótulo de grupo, encabezados en dos niveles, fila de
  totales fija y visible de inmediato, nombre y columnas fijas que no se muevan.
- Celdas editables que se leen como casillas de planilla (foco claro, selección visible, sin
  adornos), celdas calculadas distinguidas con sutileza (fondo o trazo, no colores fuertes).
- Marcas con significado, no brillos: cambio del liquidador, mínimo especial, alerta, estado.
  Cada marca debe poder explicarse en una línea (leyenda mínima o tooltip).
- Los totales y el "Efectivo a recibir" son el punto de llegada visual de la hoja: se encuentran
  sin buscarlos.
- Impresión horizontal (`/imprimir?tipo=liqdia`) coherente con la hoja en pantalla.
- En celular, la hoja se reorganiza para que el liquidador pueda editar de verdad: la columna
  congelada de nombre no puede comerse la pantalla, y los resúmenes no pueden empujar la tabla
  fuera de la primera vista.

Todo lo demás (Resumen, listas, modales, configuración, formularios del mensajero) se diseña
sobrio, en el mismo sistema, sin competir con la hoja.

---

## 3. Prohibiciones (reglas duras)

Nada de esto puede aparecer en la interfaz, ni en pantalla ni en impresiones:

1. **Emojis como íconos, en cualquier parte.** Tampoco emojis decorativos en títulos, botones,
   pestañas, banners, diálogos, leyendas, impresiones ni en textos generados por la interfaz.
   Los íconos, si hacen falta, son SVG en línea de trazo discreto, monocromos, con `aria-hidden`
   cuando acompañan texto visible; si no hay ícono claro, se usa texto.
2. **Degradados, brillos, vidrio esmerilado y sombras decorativas.** Sin `linear-gradient`,
   `box-shadow` ornamental, `backdrop-filter`. Las únicas sombras permitidas son las
   estrictamente necesarias para separar una capa flotante real (un modal o un panel lateral),
   y aun así preferir borde + fondo.
3. **Meter cada cosa en una tarjeta redondeada.** Primero espacio, alineación y líneas.
   No repetir `.card` con borde redondeado para cada bloque, KPI, campo o fila.
4. **Filas de indicadores idénticos con número gigante.** Nada de rejillas de 4/6/8 tarjetas
   iguales con cifra enorme y rótulo diminuto. Los indicadores se integran en tablas, franjas o
   una línea de resumen con jerarquía (un total protagonista, el resto en contexto).
5. **Títulos en MAYÚSCULAS espaciadas** (`text-transform: uppercase` + `letter-spacing`) y
   **datos unidos con puntos medios** (`A · B · C`). Usar jerarquía, columnas, etiquetas o
   separadores de línea; no cadenas de puntos medios.
6. **Todo en forma de píldora.** Solo los **estados** llevan etiqueta (Apto, No Apto, Aprobada,
   Devuelta, Activa, etc.). Filtros, pestañas, contadores, acciones, códigos y datos no son
   píldoras: son texto, líneas o botones con forma de botón.
7. **Animaciones de entrada y efectos al pasar el mouse sin función.** Sin fade/pop/scale al abrir
   modales, paneles o vistas; sin zooms ni sombras al hover. Hover y foco solo donde indican algo
   (fila clicable, celda activa, enlace). Respetar `prefers-reduced-motion`.
8. **Blanco puro o negro puro en superficies grandes.** El fondo y las superficies salen de los
   tokens de color (parte 2); nunca `#fff` ni `#000` a pantalla completa o en tablas enteras.
9. **Parecer una plantilla o algo generado con IA.** Sin el cliché de fondo crema + serif +
   terracota, sin paneles oscuros con acento neón, sin tarjetas con sombra suave y radio grande
   por defecto.

---

## 4. Reglas de diseño

### 4.1 Sistema de tokens (definido en la parte 2)

- Todos los colores, tipografías, tamaños, espaciados, radios y líneas viven como **custom
  properties CSS** en `public/app.css` (`:root` para el tema claro). Ninguna pantalla usa colores
  "a mano": los tres CSS (`app.css`, `admin.css`, `print.css`) solo contienen literales hex dentro
  de sus bloques de tokens, y el JS usa `var(--…)` o clases.
- **Tema noche**: `:root[data-theme="dark"]` redefine los mismos tokens (la script `prefs.js`
  resuelve "según el sistema" y pone `data-theme="light|dark"` en `<html>`).
- Se conservan los alias `--pri`, `--pri2`, `--card`, `--okbg`, `--warnbg`, `--badbg`, `--nabg`
  apuntando a los tokens nuevos para los estilos en línea heredados del JS.

**Paleta oficial de la parte 2**

| Uso | Claro | Noche |
|---|---|---|
| Fondo (`--bg`) | `#E6EAE7` | `#1A201F` |
| Superficie (`--surface`) | `#F5F7F5` | `#222A28` |
| Superficie 2 / relleno sutil (`--surface-2`) | `#EDF1EE` | `#27302E` |
| Texto (`--ink`) | `#28312F` | `#D5DCD8` |
| Texto secundario (`--muted`) | `#56625E` | `#9AA7A2` |
| Acento, acciones y foco (`--accent`) | `#2B5B66` | `#8ABAC2` |
| Texto sobre acento (`--accent-ink`) | `#F5F7F5` | `#1A201F` |
| Selección (`--sel`) | `#D3E2E3` | `#2C4347` |
| Borde de campos (`--field-border`) | `#7C8883` | `#6F7C77` |
| Línea fina / fuerte (`--line`, `--line-strong`) | `#C9D2CE` / `#AEB8B3` | `#36413E` / `#4A5753` |
| Correcto texto / fondo | `#37664A` / `#DDE9DF` | `#9CCBAA` / `#26382D` |
| Atención texto / fondo | `#76521A` / `#F1E6CC` | `#DDBE84` / `#3A301C` |
| Error texto / fondo | `#8F3F38` / `#F2DEDA` | `#E3A79F` / `#402725` |
| Neutro texto / fondo | `#56625E` / `#DFE5E1` | `#9AA7A2` / `#2C3432` |
| Velo modal (`--overlay`) | `rgba(20,26,25,.45)` | `rgba(8,12,11,.6)` |

- El color comunica **estado o acción**, nunca decora. Ningún estado depende solo del color:
  lleva texto (etiqueta "Apta"/"Tarde"/"Alta") o ícono + título, además del tono.
- **Contraste comprobado con script**: `npm run contrast` (`scripts/check-contrast.js`) lee los
  tokens de `app.css` y `print.css` y verifica 24 pares por tema (texto ≥ 4.5:1, bordes de campo
  y foco ≥ 3:1) en claro, noche e impresión. Resultado actual: **todas pasan**. Si se cambia un
  token, volver a correrlo.

### 4.2 Tipografía (decisión de la parte 2)

**Familia elegida: Atkinson Hyperlegible Next** (subconjunto latino, pesos 400, 600 y 700;
autoalojada en `public/fonts/*.woff2`, 11,5–12,1 KB por peso, `font-display: swap`).

Comparación hecha con datos reales de la app (nombres, placas, importes, `1lI 0O`, `1050.412`,
tablas a 14 px y 28 px):

| Criterio | Atkinson Hyperlegible Next | IBM Plex Sans | Source Sans 3 |
|---|---|---|---|
| 0 vs O | cero con barra (Ø), inconfundible | distinto por ancho/forma, sin barra | distinto por forma |
| 1 vs l vs I | 1 con bandera y base, l con cola, I con serifas | 1 con bandera y base, l con cola, I con serifas | l e I casi idénticas (barras rectas) → descartada |
| Cifras de ancho fijo | `tnum` por `font-variant-numeric: tabular-nums` (comprobado: 10 ceros = 10 unos = 176,97 px a 28 px) | ya tabulares por defecto (600/1000 em) | ya tabulares (497/1000 em) |
| Peso de archivo (3 pesos, latino) | **≈ 36 KB** | ≈ 74 KB | ≈ 48 KB |
| Cobertura español (á é í ó ú ñ ü ¿ ¡) | completa | completa | completa |
| Ancho del texto | ~10 % más ancho que Plex | medio | estrecho |

Queda Atkinson por distinguir mejor 0/O y 1/l/I (diseñada para baja visión, útil en jornadas de
15 h con cifras y placas) y por ser la mitad de pesada que Plex para gama baja; se compensa su
mayor ancho con columnas de ancho fijo y el tamaño de dato de 14 px. Registro de la comparación:
se hizo con un tablero local temporal (no se versiona) y las mediciones de `tnum` con
`fontTools`.

- **Números de ancho fijo en toda la app**: `body` lleva `font-variant-numeric: tabular-nums`;
  toda columna numérica, total, hoja, contador y campo numérico lo hereda.
- **Escala única de 6 tamaños** (`--fs-1` … `--fs-6`, base 12 / 14 / 16 / 18 / 22 / 28 px):
  rótulo (12), dato de panel y tabla (14, mínimo para datos), cuerpo y campos (16), subtítulo
  (18), título de pantalla (22), total/marca (28). El panel usa base 14 px; el mensajero, 16 px.
  Prohibido usar tamaños fuera de `--fs-1…6` (los `pt` de impresión viven en `--p-1…6`).
- **Pesos usados: 400, 600 y 700** (solo esos tres archivos WOFF2 están en `public/fonts/`).
- **Celular**: en `@media (max-width:700px)` la familia pasa a la del sistema
  (`system-ui, -apple-system, "Segoe UI", Roboto…`) para no retrasar la carga en gama baja;
  los campos del mensajero quedan en 16 px o más.
- Sin fuentes externas (la CSP bloquea CDNs); todo se sirve desde `public/fonts/`.

### 4.2.1 Forma, espacio e íconos

- **Espacios en múltiplos de 4 px**: escala `--s1` 4, `--s2` 8, `--s3` 12, `--s4` 16, `--s5` 20,
  `--s6` 24, `--s8` 32. Márgenes, rellenos y `gap` (CSS y estilos en línea del JS) usan la escala;
  no se escriben `px` sueltos para espaciado.
- **Radios**: `--r-field: 4px` en campos, botones, etiquetas de estado y controles;
  `--r-window: 8px` en ventanas (modales, paneles laterales, menús flotantes, diálogo Pantalla,
  vista previa del celular); `--r-none: 0` en tarjetas, tablas, hojas, secciones y cajas de datos
  (la línea fina separa, no la esquina redonda).
- **Sombra solo en lo que flota**: `--shadow-float` únicamente en modal, panel lateral, menú
  desplegable, diálogo Pantalla y barra flotante de guardar. Las tarjetas, celdas, KPI y
  etiquetas no llevan sombra; el foco es `outline` de 2 px con `--accent`.
- **Íconos: Lucide** (línea, ISC). Los SVG originales de los 34 íconos usados están en
  `public/icons/` (con `LICENSE.txt`) y se sirven como SVG en línea mediante
  `public/icons.js` (`RP_ICONS.svg('nombre', 'clase')`), con `stroke="currentColor"`,
  `aria-hidden="true"` y `focusable="false"`. No se cargan desde CDN ni desde fuentes de íconos.
- **Regla de uso**: el ícono se quita cuando la palabra sola se entiende (pestañas, menús,
  botones "Editar", "Imprimir", "Agregar", "Aprobar", "Devolver", secciones, etiquetas de
  documentos y estados). Se conserva ícono SVG solo donde el control es solo-ícono (cerrar,
  menú, teléfono, imprimir en fila, atajos, navegación de días, basura/editar/subir/bajar) o
  donde aporta una señal que no es solo color (estado de fila en la hoja, alertas, avisos).
- Cero emojis en HTML, JS, CSS, diálogos y exportaciones visuales; el `uiDialog` recibe un nombre
  de ícono Lucide (`icon: 'trash-2'`) o usa el de su tono.

### 4.2.2 Menú "Pantalla" (comodidad para jornadas largas)

- Botón **Pantalla** en la cabecera del panel (escritorio y celular), en el menú ☰ del mensajero
  y como enlace discreto en el login. Abre un diálogo accesible (`role="dialog"`,
  `aria-modal`, radiogrupos con flechas, cierre con Escape y foco atrapado).
- Tres preferencias:
  - **Tema**: Claro, Noche o Según el sistema (sigue `prefers-color-scheme` en vivo).
  - **Tamaño de letra**: Normal (escala 1), Grande (1,125) o Muy grande (1,25); multiplica los
    6 tamaños de `--fs-1…6` (`--fs-scale`).
  - **Espacio entre filas**: Compacto (4 px / fila 34 px), Normal (8 px / 40 px) o Amplio
    (12 px / 46 px); controla `--row-py` y `--row-h` en tablas, listas y hoja.
- Se guarda **por usuario en este navegador**: `localStorage['rp_ui_<usuario>']` (con
  `rp_ui_last` como espejo para aplicar el tema antes de iniciar sesión y en el login).
  `public/prefs.js` se carga en `<head>` antes del CSS y aplica `data-theme`, `data-fs` y
  `data-rows` en `<html>` antes del primer pintado (sin parpadeo) y actualiza `theme-color`.
- Nada parpadea ni se mueve solo: el CSS no tiene animaciones ni transiciones; una regla global
  `@media (prefers-reduced-motion: reduce)` anula cualquier animación/transición futura.

### 4.3 Estructura, tablas y números

- La tabla es el componente central: encabezado con línea inferior, filas con línea fina, sin
  rayas verticales salvo en la hoja del día, alineación de números a la derecha y texto a la
  izquierda. La primera columna (nombre) y la fila de totales son fáciles de ubicar.
- El total de una tabla o de un bloque se distingue por peso y línea superior, no por color
  estridente ni por tamaño desmedido.
- Máximo una acción primaria visible por zona; las secundarias se leen como secundarias.
- Los estados se muestran como **etiqueta de estado** (texto, quizá con marca/índice de color
  fina), consistente en toda la app y en las impresiones: mismos nombres, mismos colores.
- Fechas y horas en formato colombiano legible (`27 dic 2026`, `7:51 a.m.`), no en cadenas
  técnicas ni con puntos medios encadenados.
- Cero truncados críticos: si un nombre o valor no cabe en su columna, se define un ancho
  mínimo/ajuste o se muestra completo en tooltip; no se cortan nombres de mensajeros ni cifras.
- Los filtros y rangos se presentan como una barra ordenada (un solo renglón en escritorio),
  no como chips-píldora sueltos.

### 4.4 Formularios

- Etiqueta arriba del campo, texto de ayuda cuando haga falta, un solo estilo de campo en toda
  la app. Foco visible siempre (`outline`/borde), estado de error junto al campo.
- Nada de etiquetas con emojis. Los asteriscos de obligatorio se explican una vez.
- Los diálogos y paneles laterales son de una sola jerarquía: título, cuerpo, acciones fijas.
  Nunca pueden desbordar horizontalmente en 390 px (el cierre y las acciones siempre visibles).

### 4.5 Módulo del mensajero (`/m`, móvil primero)

- Pensado para celular de gama baja, a pleno sol y con prisa:
  - Texto base ≥ 16 px, botones de respuesta grandes (≥ 48 px de alto), contraste alto,
    sin efectos ni animaciones costosas, JS ES5 sin dependencias (mantener la arquitectura actual).
  - Mantener los botones grandes Cumple / No cumple / N/A y "Todo cumple" por sección; el
    resultado (Apto / Apto con observaciones / No apto) y el contador de respondidas siempre a la
    vista en la barra inferior.
  - Reducir ruido visual: menos contenedores, secciones más compactas, jerarquía clara; el estado
    de envío y el aviso de hora límite deben leerse en 1 segundo.
- El encabezado con pestañas Inspección / Liquidación debe pesar poco y no gastar media pantalla.
- La pantalla de "inspección enviada" muestra el resultado con el mismo lenguaje de estados y un
  ícono/tono que corresponda de verdad (no usar una señal de advertencia para "Apto con
  observaciones").

### 4.6 Impresiones (`/imprimir`, `/imprimir` de liquidación)

- Las impresiones ya tienen la estructura más cercana a la dirección (membrete, casillas,
  rejillas, firmas). Conservar esa estructura y afinarla: quitar emojis del visor, unificar
  tipografía y colores con los tokens, quitar píldoras decorativas y puntos medios, cuidar los
  anchos en la hoja horizontal (nombres sin partirse en 4 líneas).
- Tamaño carta, legible en blanco y negro donde el color no sea imprescindible para el estado.

### 4.7 Movimiento y accesibilidad

- **Cero animaciones y cero transiciones**: la parte 2 eliminó los keyframes de entrada
  (diálogos, panel lateral, vista previa del celular, barra de guardar, switches, botones de
  módulo, tarjetas). Nada parpadea ni se mueve solo; `@media (prefers-reduced-motion: reduce)`
  queda como red de seguridad.
- Foco visible (`outline: 2px solid var(--accent)`) en todos los controles; navegación completa
  por teclado en la hoja del día, modales con foco atrapado (y en Pantalla), `aria-label` en
  íconos sin texto.
- Contraste AA mínimo comprobado por script; los estados no dependen solo del color (texto
  además de color; alertas con etiqueta Alta/Media/Baja/Roja/Amarilla; semáforo de la hoja con
  ícono + título y texto de alerta en la columna Mensajero).

### 4.8 Restricciones técnicas

- El frontend es **vanilla**: `public/admin.html`, `public/admin.js`, `public/liq-admin.js`,
  `public/m.html`, `public/m.js`, `public/liq-m.js`, `public/login.html`, `public/login.js`,
  `public/print.html`, `public/print.js`, `public/dialog.js`, y los estilos `public/app.css`,
  `public/admin.css`, `public/print.css`. Sin frameworks de UI ni pasos de compilación.
- Archivos base añadidos en la parte 2: `public/prefs.js` (menú Pantalla y tema),
  `public/icons.js` + `public/icons/` (Lucide), `public/fonts/` (Atkinson Hyperlegible Next),
  `scripts/check-contrast.js` (`npm run contrast`). Las páginas cargan `prefs.js` e `icons.js`
  con `?v=11`; al cambiar CSS/JS subir la versión de caché en los HTML.
- Las impresiones usan su propio bloque de tokens en `print.css` (siempre claras, papel claro
  `--surface`), con la misma paleta y Atkinson; no siguen el tema noche.
- CSP estricta vigente: `default-src 'self'; img-src 'self' data: blob:; style-src 'self'
  'unsafe-inline'; script-src 'self'; connect-src 'self'`. No hay JS en línea ni scripts externos.
- Los cambios visuales deben mantener el formato de los Excel exportados y la impresión.
- El formulario del mensajero (`m.js`, `liq-m.js`) conserva sintaxis ES5 y tamaño contenido.
- Las claves de `localStorage` existentes (`liq_sede`, `liq_tab`, `sede_sel`, borradores del
  mensajero) no cambian.
- Los textos visibles están en español de Colombia; el rediseño no cambia nombres de funciones ni
  de reglas de negocio.

---

### 4.9 Hoja del día y cabecera (parte 3)

- **Cabecera de una línea:** marca, cambio Inspección / Liquidación, sede, usuario, Pantalla y Salir. La sección actual se distingue por negrita y subrayado, además del color.
- **Franja de resumen:** una sola línea sin tarjetas. Primero lo que exige acción (sin llenar, sin enviar, por revisar, aprobadas, con excusa) y después el dinero (paquetes, le pagamos, efectivo a recibir). Cada indicador sigue filtrando la hoja.
- **Altura de fila de la hoja:** `--hoja-row` (32 px; Compacto 28 px; Amplio 40 px). Es la única excepción a `--row-h` dentro de la hoja. El menú Pantalla, en *Espacio entre filas*, la sigue controlando. Motivo: al menos 12 mensajeros visibles en 1366×768 sin desplazarse.
- **Líneas:** horizontales finas en todas las celdas. Una línea vertical solo marca el inicio de cada grupo de columnas (clase `.gs`). Los encabezados de grupo usan un único color (`--surface-2`), sin tono distinto por operador.
- **Columna Entrega** (clase `.key`): es la de mayor peso visual, con negrita y fondo `--sel`. Un valor negativo lleva signo y el texto «le debe», no solo color.
- **Celda y columna activas:** el encabezado de la columna activa tiene una línea inferior de acento (`th.hl`). La celda activa tiene un contorno de 2 px. No hay relleno agresivo.
- **Nombres:** se cortan con puntos suspensivos y muestran el nombre completo al pasar el mouse.
- **Panel lateral:** en esta parte no se cambió su estructura. Ya tiene estado y alertas, monto a entregar, cálculo, pestañas de comprobantes e historial, y una sola acción principal (Aprobar). Pendiente: revisar si conviene mostrar Entrega también dentro del panel en la siguiente pasada.
- **Pendiente conocido:** la columna Entrega queda después de los grupos de operadores, así que no aparece en la vista inicial de 1366 px. Hay que desplazarse hasta ella. Se revisará en una parte posterior si conviene moverla o fijarla.

---

### 4.10 Logos y estados compartidos (parte 4)

- **Logos:** la portada usa el logo horizontal con el nombre de la empresa. La cabecera de administración y la barra del mensajero usan la marca cuadrada RPP a 28–32 px. Ambos son PNG con transparencia (la tinta negra es el alfa). En noche se invierten con `filter: invert(1)` para leerse sobre el fondo oscuro. La impresión no lleva logo todavía.
- **Alertas:** se agrupan en tres bloques por urgencia: *Urgentes: resolver hoy*, *Revisar esta semana* y *Para seguimiento*. Cada bloque dice qué hacer. Los filtros de severidad y tipo siguen igual.
- **Estados de componentes:** error de campo con borde de 2 px y texto (no solo color), deshabilitado con fondo `--surface-2`, botón en proceso con `aria-busy` y cursor de espera, vacío con borde punteado y texto, cargando como texto sin animación.

---

### 4.11 Celular del mensajero, ingreso e impresos (parte 5)

- **Toques:** en pantallas de 700 px o menos, los botones, pestañas y el menú tienen al menos 48 px de alto. Las opciones Cumple / No cumple / No aplica son etiquetas de 48 px; el texto y el color indican el estado.
- **Textos:** las etiquetas auxiliares, pastillas de estado y avisos críticos suben a 14 px en el celular.
- **Ingreso:** el botón *Mostrar* / *Ocultar* alterna el tipo del campo de contraseña y dice qué hará.
- **Impresos:** tamaño carta (la hoja del día, horizontal). Encabezados de tabla repetidos en cada página, filas que no se parten, encabezados sin relleno de color. El bloque del documento horizontal ya no fuerza una página extra.
- **Peso:** `m.js` y `liq-m.js` quedan en 9,5 KB comprimidos cada uno. Esta parte no añade JavaScript pesado.

---

## 5. Mapa de la interfaz (para las partes siguientes)

| Archivo | Pantallas que contiene |
|---|---|
| `public/login.html` + `app.css` | Login (escritorio y móvil). |
| `public/admin.html` | Cabecera fija (título, interruptor Inspección/Liquidación, selector de sede, Salir), dos menús de pestañas, modal genérico. |
| `public/admin.js` | Inspección: Resumen (KPIs, gráfico diario, fallas, comparativo de sedes, ranking), Alertas, Inspecciones (+ detalle), Hallazgos (+ edición), Mensajeros (+ perfil y edición), Motos (+ detalle, edición, asignación), Sedes (+ edición), Administradores (+ edición), Ajustes. |
| `public/liq-admin.js` | Liquidación: Hoja del día (rejilla tipo Excel + KPIs + filtros + panel lateral con Resumen/Transferencias/Veredas/Historial), Historial, Informe, Seguimiento (+ panel de calendario), Configuración (Sedes, Formulario con vista previa de celular, Zonas + ajustes por zona, Tarifas, Operadores, Horario), diálogos de excusa y de agregar transferencia/vereda. |
| `public/m.html` + `m.js` | Mensajero: selector de moto, 19 ítems en 7 grupos, fotos, hallazgos, cierre, barra de resultado, menú (historial, contraseña, salir), resultado enviado. |
| `public/liq-m.js` | Mensajero: liquidación diaria (paquetes, dinero, transferencias, veredas, otros datos, resumen, enviar). |
| `public/print.html` + `print.js` + `print.css` | 7 documentos imprimibles (inspección, reporte del día, reporte por mensajero, reporte del período, liquidación individual, hoja del día horizontal, informe de liquidación). |
| `public/dialog.js` | Diálogo modal propio (confirmaciones, entradas de texto). |

**Capturas del estado inicial (diagnóstico de la parte 1):**
`../Claude outputs/capturas-antes/` (107 PNG, escritorio 1440×900 y celular 390×844, con datos de
prueba). Sirven como referencia del "antes"; no se versionan en el repositorio.

---

## 6. Punto de partida (resumen del diagnóstico de la parte 1)

Problemas transversales observados en todas las pantallas:

- Emojis como íconos en menús, botones, banners, diálogos, configuración, mensajero e impresiones.
- Tarjetas redondeadas para todo y filas de KPI idénticos con números gigantes (Resumen, Alertas,
  Informe, perfil, hoja del día, paneles).
- Píldoras para estados y también para filtros, etiquetas, códigos y datos; puntos medios
  encadenando datos; encabezados de tabla en MAYÚSCULAS espaciadas.
- Sombras, degradados y animaciones de entrada (avatares, esquina de "editado", diálogos, panel
  lateral, vista previa del celular, barra de guardar).
- Blanco puro dominante en superficies y tablas; dos temas distintos para Inspección y Liquidación.
- Sin identidad tipográfica (fuente del sistema por defecto, todo en negrita 700/800).
- En celular: los modales de escritorio (perfil del mensajero, detalle de inspección) se desbordan
  horizontalmente y dejan el botón de cerrar fuera de pantalla; la cabecera de administración
  recorta el selector de sede; la Hoja del día en móvil muestra primero dos pantallas de KPIs y la
  columna fija de nombre deja apenas dos columnas visibles para digitar.
- En el mensajero: cabecera y pestañas muy altas, formulario largo y ruidoso, resultado con íconos
  que no corresponden (triángulo de advertencia para "Apto con observaciones").
- Las impresiones son lo más cercano a la dirección (estructura de formato) pero arrastran emojis,
  píldoras, puntos medios y tipografía/colores sin sistema.

El detalle por pantalla se entregó en la respuesta de la parte 1 y debe contrastarse con las
capturas antes de rediseñar cada vista.

---

## 7. Cómo trabajan las partes siguientes

1. **Leer este archivo completo antes de tocar nada.** Respetar prohibiciones y dirección.
2. **Actualizar `DESIGN.md` en el mismo cambio:** tokens nuevos, componentes (parte 3+),
   decisiones de pantalla, excepciones justificadas y la tabla de registro de abajo.
3. **Usar solo los tokens de la parte 2** (`var(--bg)`, `var(--surface)`, `var(--ink)`,
   `var(--muted)`, `var(--accent)`, `var(--ok/--warn/--bad…)`, `--fs-1…6`, `--s1…s8`,
   `--r-field`, `--r-window`, `--row-py`, `--row-h`). No introducir hex, tamaños de fuente ni
   radios sueltos; al añadir un token nuevo, documentarlo aquí y pasar `npm run contrast`.
   Reutilizar `RP_ICONS.svg('nombre')` y añadir el SVG a `public/icons/` si falta un ícono
   (mismo estilo Lucide, nunca emoji).
4. **Partes 3 a 6:** aplicar el sistema pantalla por pantalla, empezando por la **Hoja del día**
   (elemento memorable) y luego Inspección, configuración/impresiones y mensajero, según el orden
   que definan las instrucciones de cada parte.
5. **Verificar en cada parte:** escritorio 1440 y celular 390 (sin scroll horizontal de página ni
   modales cortados), foco de teclado, contraste, `prefers-reduced-motion`, impresión carta, y que
   no se rompan flujos ni el formato de los Excel.
6. **No entregar** una pantalla con emojis, degradados, sombras decorativas, filas de KPI
   idénticos, puntos medios encadenados o píldoras fuera de los estados.

---

## 8. Registro de partes

| Parte | Estado | Qué dejó |
|---|---|---|
| 1 — Diagnóstico y sistema de diseño (documento) | Hecha | Contexto, dirección, prohibiciones, reglas, mapa de pantallas, capturas del estado inicial. Sin cambios de interfaz. |
| 2 — Base visual: tokens, tipografía, íconos y Pantalla | Hecha | Tokens claro/noche en `app.css` (y `print.css`); Atkinson Hyperlegible Next autoalojada (400/600/700, 6 tamaños, tabular-nums); 34 íconos Lucide en `public/icons/` + `icons.js`; todos los emojis reemplazados o quitados; menú Pantalla (`prefs.js`) por usuario en el navegador; radios 4/8/0, sombra solo flotante, espaciado en múltiplos de 4; sin animaciones; contraste verificado con `npm run contrast`. Capturas: `../Claude outputs/capturas-parte2/`. |
| 3 — Estructura del panel y hoja del día | Hecha | Cabecera de una línea; navegación con estado textual (negrita y subrayado); franja de resumen de una línea (acción primero, dinero después); hoja con líneas finas horizontales y verticales solo entre grupos; encabezados de grupo de un solo color; columna Entrega destacada con negativos en texto ("le debe"); columna activa resaltada; altura de fila `--hoja-row`. Resultado: 12 mensajeros visibles en 1366×768 (antes 8) y 12 en 1920×1080. Pruebas funcionales de la hoja: 23/23 (teclado, selección, edición con guardado, deshacer, pegar y copiar desde Excel, totales, columnas fijas, zona, campos propios, filtros, cálculo contra el motor, permisos, exportación). Capturas: `../Claude outputs/capturas-parte3/` (antes y después, 1366×768 y 1920×1080, claro y noche). |
| 4 — Resto del panel | En curso (parcial) | Logos en la portada, la cabecera de administración y la barra del mensajero (`public/logo-horizontal.png`, `public/logo-rpp.png`; en noche se invierten). Alertas agrupadas por urgencia con una línea de qué hacer en cada grupo. Estados compartidos en CSS: campo con error (texto y borde), deshabilitado, botón en proceso, vacío y cargando. Capturas de las 15 pantallas de administración y de la portada y el mensajero: `../Claude outputs/capturas-parte4/`. **Pendiente:** Informe, Seguimiento (calendario con símbolo), Configuración (zonas en tabla con búsqueda), Historial (días con problemas), Mensajeros y Motos en lista compacta, revisión de textos y prueba funcional de cada pantalla. |
| 5 — Celular del mensajero, ingreso e impresos | En curso (parcial) | Celular: botones y opciones de 48 px o más, etiquetas de 14 px o más en pantallas de 700 px o menos. Ingreso: botón Mostrar/Ocultar contraseña (48 px) y error en texto. Impresos: `thead` repetido en todas las tablas, filas que no se parten, fondos de encabezado en blanco y `min-height` del documento horizontal corregido (antes generaba una página en blanco). Pruebas: 360×740 y 390×844, conexión lenta (800 ms, 50 kbps) y sin conexión. PDF de los seis impresos generados en una sola página cada uno. Capturas en `../Claude outputs/capturas-parte5/`. **Pendiente:** impreso de inspección (no había inspecciones de prueba), encabezado repetido comprobado en un documento de varias páginas, textos de estados del mensajero y revisión del paso de liquidación en celular. |
| 6 — Revisión final | En curso (en rama `rediseno-visual`) | Revisión de capturas de todas las pantallas en claro y noche, escritorio y celular. Corregido: el selector de sede aparecía vacío para superadministradores con una sola sede (ahora muestra «Todas las sedes»). Comprobaciones: sin emojis en 33 archivos; sin colores sueltos fuera de variables (el pie de página de impresión usa `var(--muted)`); contraste verificado en claro y noche; zoom 200 % sin desbordes en administración, mensajero y acceso; consola sin errores en las páginas auditadas. Pruebas funcionales por API: inspección con fotos (la foto de otro mensajero se rechaza); liquidación enviada, devuelta con nota, corregida (reabrir) y aprobada; el mensajero no ve la liquidación ajena (404); Excel del periodo. Motor 2/2, suite de la hoja 23/23. Versiones de caché subidas: `admin.css?v=13`, `print.css?v=13`, `admin.js?v=13`. **Pendiente:** fusión a `master` (espera aprobación), mismo ciclo con datos reales, mensajeros de 100 registros sin probar en navegador. |
| 6 | Pendiente | — |
