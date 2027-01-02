# Inspección Preoperacional de Motocicletas

App web para que los mensajeros diligencien a diario el **ANEXO 1 – Formato de inspección preoperacional de motocicletas** desde el celular, con panel de administración, alertas y KPIs en **hora Colombia (America/Bogota)**.

- **Mensajeros** (`/m`): formulario de una sola página, botones grandes Cumple / No cumple / N/A, botón "Todo cumple" por sección, el resultado (Apto / Apto con observaciones / No apto) se calcula en vivo, se guarda un borrador en el teléfono si se cae la señal. Sin frameworks: unos 10 KB de JS+CSS comprimidos.
- **Administrador** (`/admin`): resumen con KPIs, alertas, inspecciones (con filtros y exportación a Excel en el mismo formato del anexo), hallazgos (acción requerida, responsable, fecha de compromiso, estado), CRUD de mensajeros y ajustes.

## Sedes y administradores

- Cada **mensajero pertenece a una sede**, y cada inspección y hallazgo queda registrado en la sede donde se hizo. Si un mensajero cambia de sede, su historial sigue contando en la sede anterior.
- Cada sede tiene su información: nombre, código, ciudad, dirección, teléfono, correo y responsable. También puede tener una **hora límite propia**; si no se define, usa la general.
- **Administrador general** (el `ADMIN` inicial): ve todas las sedes, crea sedes y administradores y cambia las reglas generales.
- **Administrador de sede**: ve y gestiona solo las sedes que tenga asignadas (una o varias), con sus mensajeros, alertas, hallazgos, reportes y exportaciones. También puede editar la información de esas sedes.
- En la barra superior hay un **selector de sede**: "Todas las sedes" muestra el consolidado con el comparativo entre sedes, y al elegir una sede se filtran el resumen, las alertas, las listas, las impresiones y la exportación a Excel.
- Al actualizar desde la versión anterior, la migración crea la sede **"Sede principal"** y asigna ahí todos los mensajeros e inspecciones existentes.

## Motos y fotos

- **Motos como registro propio** (pestaña 🏍 Motos): placa, marca, modelo, color, de quién es (del mensajero, de la empresa o alquilada), dueño o arrendador, **SOAT y tecnomecánica** (son de la moto, no de la persona), foto y sede.
- **Un mensajero puede tener varias motos.** Cada asignación puede ser:
  - **Fija**: su moto de todos los días. Una de ellas es la *principal* y sale seleccionada primero.
  - **Por días**: alquiler o préstamo con fecha *desde* y *hasta*. Fuera de esas fechas no aparece.
- Al hacer la inspección, el mensajero **elige la moto del día** entre las suyas. Si usa una que no tiene asignada, toca **"Otra moto"** y escribe la placa (alquilada o prestada). La moto queda creada **"por revisar"** y sale una alerta para que el admin complete sus documentos.
- **Fotos en la inspección**: de la moto, del mensajero (selfie) y hasta 3 de lo que está malo. Las dos primeras pueden ser obligatorias o no (en Ajustes).
- **Fotos de perfil**: del mensajero y de cada moto. La primera selfie queda como foto del mensajero si no tenía.
- **Optimización de fotos con [sharp](https://sharp.pixelplumbing.com/)** (libvips, la librería de imágenes más rápida para Node):
  1. El celular primero reduce la foto a 1280 px para gastar menos datos al subirla. Si no puede, envía el original (hasta 15 MB).
  2. El servidor la **endereza**, la deja en máximo 1280 px, la guarda en **WebP** (calidad 62) y le **quita todos los metadatos, incluida la ubicación GPS**.
  3. Genera además una **miniatura WebP de 360 px (≈10 KB)**, que es la que se usa en listas, tarjetas, avatares e impresiones. La foto completa solo se descarga al abrirla.
  - Resultado típico: una foto de 12 MP (5–6 MB) queda en **≈70–140 KB** más una miniatura de ≈10 KB.
  - Las fotos subidas antes de esta versión se optimizan solas en segundo plano.
  - Se usa un solo hilo por imagen para no saturar servidores pequeños.
- Si no hay señal, las fotos quedan guardadas en el teléfono y se suben al enviar.
- Se guardan en **PostgreSQL** (tabla `fotos`), así que entran en los respaldos y funcionan con varias réplicas. Cada foto solo la ven quien la subió y los administradores de su sede.
- **Borrado automático a los 4 meses**: cada 6 horas se borran las fotos de inspecciones (moto, selfie y daños) con más de 4 meses. Se conservan las fotos de perfil de mensajeros y motos. El plazo se puede cambiar en **Ajustes** (0 = nunca). Con 100 mensajeros y 2 fotos diarias, el espacio se estabiliza en ≈0,5 GB.
- Al actualizar, la migración 3 pasa la placa, el SOAT y la tecnomecánica que estaban en el perfil de cada mensajero a la nueva tabla de motos y se los asigna como moto fija principal.

## Liquidación diaria (interruptor 💰 Liquidación)

Módulo para cuadrar al final del día cuánto efectivo entrega cada mensajero y cuánto se le paga. El cálculo es una copia exacta del motor de Liquiminator (reglas R-04 a R-14), probado contra jornadas reales: da el mismo resultado al peso.

En el panel, un **interruptor arriba** (🛵 Inspección / 💰 Liquidación) cambia de módulo: cada uno tiene su propio menú. La liquidación **siempre se ve por sede** (selector de sede dentro del módulo).

**Menú de Liquidación**
- **📋 Hoja del día**: una hoja de cálculo mejorada con todos los mensajeros de la sede.
  - Columnas agrupadas (jornada, cada operador, resultado); nombre y encabezados fijos; fila de totales fija abajo.
  - Teclado como en Excel: flechas, Enter/F2 para editar, escribir un número reemplaza, Tab, Supr pone en 0, Shift+flechas o arrastrar para seleccionar, **copiar y pegar bloques desde Excel**, Ctrl+Z deshacer.
  - Autoguardado celda a celda con indicador (“Guardando… / ✓ Todo guardado”) y reintento si se cae la red; el resultado se recalcula al instante.
  - Llenar la de cualquier mensajero escribiendo en su fila (si no existía, se crea).
  - Marca naranja en la esquina = el liquidador cambió lo que puso el mensajero (al pasar el mouse dice qué puso y a qué hora). Marca morada = mínimo especial u otros pagos con motivo.
  - Columna “Llenado”: a qué hora envió el mensajero, si fue tarde o si la llenó el liquidador.
  - KPIs del día que filtran la hoja con un clic, búsqueda, filtros, aprobar en lote las que no tienen alertas rojas, exportar como **página web/PDF** (horizontal, con columna de firma) o **Excel**.
  - **Panel lateral** al tocar un nombre: resumen y alertas, transferencias con comprobante (verificar/rechazar), veredas, **historial campo por campo** (quién, qué valor antes y después, a qué hora) y acciones (aprobar, devolver, anular, reabrir, otra línea, imprimir).
- **Excusas**: si un mensajero no llenó un día, se le pone excusa (no laboró, descanso, incapacidad, permiso, vacaciones, calamidad, otro), incluso para varios días seguidos. Los días con excusa no cuentan como “sin llenar”.
- **🗓 Historial**: cada día con su estado (cerrado, faltan, por revisar), avance de aprobación y totales; clic para abrir la hoja de ese día; web o Excel por día y por rango.
- **📊 Informe**: KPIs de dinero (efectivo a recibir, pagos, transferencias), operación (paquetes, extras, veredas), cumplimiento (llenadas vs. esperadas, a tiempo, sin llenar, excusas, por liquidador, alertas, rechazos), gráfica día a día, por operador, por canal, por mensajero y alertas más frecuentes. Exportable como web/PDF o Excel.
- **👤 Seguimiento**: cumplimiento de cada mensajero, días sin llenar (avisa rachas), tarde, alertas y dinero; calendario por mensajero para poner excusas o abrir cualquier día.
- **⚙️ Configuración** en secciones simples:
  - **Sedes**: tarjeta por sede con su interruptor “la llenan los mensajeros / la llena el liquidador” y un resumen de su formulario.
  - **Formulario**: qué se pide en cada sede (operadores, devueltos, dobles, dejados, domicilios, cuotas, transferencias, foto obligatoria, veredas, si el mensajero elige zona), con **vista previa del celular** en vivo y barra de “guardar cambios”.
  - **Campos propios**: crea los tuyos (número, dinero, texto o sí/no), obligatorios o no, para todas las zonas o solo algunas; los de dinero pueden **sumar o restar a lo que se le paga** (ej. peajes suma, préstamo resta). Salen en el celular, en la hoja, en el panel lateral, en el historial y en el Excel.
  - **Zonas**: tarjetas con el mínimo de paquetes y botones − / + que guardan solos; cada zona pertenece a **una sola sede** y puede pedir campos distintos a su sede (“como la sede / pedir / no pedir” y sus propios operadores).
  - **Tarifas**: cada sede tiene las suyas, con historial y fecha de vigencia. Antes de guardar se muestra la sede, el valor anterior, el nuevo y desde cuándo rige.
  - **Operadores**: el nombre y el código son comunes a todas las sedes (para que los Excel cuadren). Cada sede escoge cuáles usa y si para cada uno cobra dinero, lleva devueltos/dobles/dejados y tiene veredas.
  - **Horario**: la hora de corte es de cada sede.
  - Arriba de la configuración siempre se ve **qué sede se está configurando**.

**Separación por sede** (cambiar algo en una sede no afecta a otra):
- Zonas, tarifas, hora de corte, operadores y campos propios son de la sede. Los administradores de sede cambian solo sus sedes; el administrador general cambia todas.
- **Crear una sede** permite empezar vacía o **copiar la configuración de otra sede**: antes de crear se muestra qué se copia (zonas, tarifas con su historial, operadores, campos propios y hora de corte). No se copian mensajeros ni liquidaciones.
- **No se puede activar** la liquidación de una sede sin zonas, sin tarifas o sin operadores: el sistema dice qué falta.
- Migración `9` (no modifica las anteriores): copia las zonas, tarifas, hora de corte y campos de la configuración compartida a cada sede; las liquidaciones, mensajeros y campos propios quedan conectados a la zona de su sede. Las liquidaciones aprobadas no cambian ni un peso (se verificó comparando todos los totales antes y después).

**Mensajero**: si su sede la tiene encendida, ve 💰 Liquidación junto a la inspección, solo con los campos de su sede; autoguardado, funciona sin señal y muestra en vivo cuánto le pagan y cuánto entrega.

**Control**: validaciones que impiden enviar o aprobar (falta zona, transferencia sin foto o referencia, dobles + dejados mayores que la planilla, dinero sin paquetes, veredas de más, transferencia rechazada) y alertas (comprobante repetido por huella del archivo, referencia repetida incluso en otros días, la empresa le debe, recaudo fuera de lo normal, transferencias > 60 %, más de 20 extras, cambio de zona, devoluciones > 15 %, enviada tarde, no llegó al mínimo, paquetes sin recaudo). Las fotos de comprobantes no se borran a los 4 meses (son soporte contable).

Pruebas del motor: `GOLDEN_DIR=<carpeta con jornada-*.json> npm test` (los datos reales no se suben al repositorio).

## Reglas de negocio (tomadas del formato)

| Resultado | Cuándo |
|---|---|
| **No apto** | Al menos un ítem crítico en "No cumple" (licencia, SOAT, tecnomecánica, luz delantera, llantas, freno delantero/trasero, casco, cierre del casco) **o** hallazgo marcado como crítico |
| **Apto con observaciones** | Algún ítem no crítico en "No cumple" o hallazgo menor |
| **Apto** | Todo cumple |

- Una inspección por mensajero por día. La fecha y la hora las pone el **servidor** en hora Colombia (el mensajero no puede alterarlas).
- **Tardía**: enviada después de la hora límite de su sede (por defecto 08:00, configurable).
- Días esperados: los configurados (por defecto lunes a sábado), excluyendo **festivos de Colombia** (se calculan solos con la Ley Emiliani) y las fechas extra que defina el admin.
- Toda inspección que no sea "Apto" crea automáticamente un **hallazgo** (Resumen de hallazgos). Compromiso: el mismo día si es crítico, +3 días si es menor (configurable).

## Alertas

| Tipo | Severidad |
|---|---|
| Moto **no apta** | Alta |
| **Documento vencido** (licencia, SOAT, tecnomecánica según fechas del perfil) | Alta |
| Documento reportado "No cumple" en la inspección | Alta |
| **Incumplimiento reiterado** (3+ días sin diligenciar en el rango) | Alta |
| Hallazgo con fecha de compromiso vencida | Alta (crítico) / Media |
| **No diligenció** en un día laboral | Media |
| Documento por vencer (30 días, configurable) | Media |
| Diligenciamiento **tardío** | Baja |
| Documento sin fecha registrada / perfil sin placa | Baja |

## KPIs

Cumplimiento de diligenciamiento (hechas / esperadas), % a tiempo, días-mensajero sin inspección, tardías, tasa de no aptos, hallazgos abiertos y vencidos, documentos vencidos/por vencer, días promedio de cierre de hallazgos, gráfico diario, ítems que más fallan y cumplimiento por mensajero. El bloque **Hoy** muestra quién falta, con botón de llamada y WhatsApp.

---

## Despliegue en Coolify

### Opción A (recomendada): base de datos administrada por Coolify + app con Dockerfile

1. **Suba este proyecto a un repositorio Git** (GitHub, GitLab o Gitea).
2. En Coolify: **+ New → Database → PostgreSQL**, elija la versión **16**. Cuando arranque, copie la *Postgres URL (internal)*.
3. **+ New → Application →** su repositorio. *Build Pack*: **Dockerfile**. *Port*: **3000**.
4. En **Environment Variables** agregue:

   | Variable | Valor |
   |---|---|
   | `DATABASE_URL` | la URL interna de PostgreSQL del paso 2 |
   | `JWT_SECRET` | una cadena aleatoria larga (p. ej. `openssl rand -hex 32`) |
   | `ADMIN_USER` | `ADMIN` *(opcional, es el valor por defecto)* |
   | `ADMIN_PASSWORD` | `adminredpostal2025*` *(opcional, es el valor por defecto)* |

5. Asigne su dominio (Coolify emite el certificado HTTPS) y pulse **Deploy**.
6. Entre a `https://su-dominio/` con **ADMIN / adminredpostal2025\*** y cree los mensajeros en la pestaña **Mensajeros**.

Las tablas se crean solas al arrancar. El admin inicial solo se crea si no existe ningún administrador, así que cambiar `ADMIN_PASSWORD` después no modifica una cuenta ya creada: cambie la contraseña en **Ajustes**.

### Opción B: todo en uno con Docker Compose

En Coolify: **+ New → Application →** repositorio → *Build Pack*: **Docker Compose**. Usa `docker-compose.yml` (app + `postgres:16-alpine` con volumen persistente). Defina `POSTGRES_PASSWORD` y `JWT_SECRET` en las variables de entorno y asigne el dominio al servicio `app` (puerto 3000).

### Escalabilidad

- La app no guarda estado: las sesiones son JWT en cookie httpOnly. Puede subir réplicas en Coolify siempre que **todas compartan el mismo `JWT_SECRET`**.
- Las migraciones usan un *advisory lock* de PostgreSQL, así que varias réplicas pueden arrancar a la vez sin problema.
- `PG_POOL_MAX` (por defecto 10) es el número de conexiones por réplica: réplicas × `PG_POOL_MAX` debe quedar por debajo de `max_connections` de Postgres (100 por defecto).
- Hay índices sobre fecha, resultado y estado. Las alertas se calculan al consultarlas (rango máximo de 1 año).
- Respaldos: active los *Scheduled Backups* de la base de datos en Coolify.

### Desarrollo local

```bash
cp .env.example .env    # ajuste DATABASE_URL
npm install
node --env-file=.env src/server.js
# http://localhost:3000
```

## Seguridad

- Contraseñas con bcrypt; bloqueo de 15 minutos tras 8 intentos fallidos.
- Cookie `httpOnly`, `SameSite=Lax` y `Secure` detrás de HTTPS. Las escrituras exigen JSON (protección CSRF). CSP estricta.
- Al restablecer la contraseña, desactivar o borrar un mensajero, se cierran sus sesiones abiertas.
- **Borrar un mensajero** que ya tiene inspecciones conserva su historial (soporte ante auditorías del PESV) y libera el nombre de usuario. Si no tiene inspecciones, se borra por completo.
- Bitácora de acciones en la tabla `audit_log`.

## Estructura

```
src/server.js            servidor Express, rutas de páginas, salud (/healthz)
src/db.js                conexión, migraciones, admin inicial, ajustes
src/checks.js            ítems del formato y cálculo del resultado
src/time.js              hora Colombia y festivos
src/analytics.js         KPIs y alertas
src/routes-mensajero.js  API del mensajero
src/routes-admin.js      API del administrador
src/export.js            exportación a Excel
src/motos.js             motos, asignaciones y documentos por moto
src/fotos.js             subida, lectura con permisos y limpieza de fotos
src/liq/engine.js        motor de liquidación (copia exacta de Liquiminator)
src/liq/service.js       validaciones, alertas y estados de la liquidación
src/liq/export.js        Excel de liquidación
src/liq/reportes.js      hoja del día, historial, informe y seguimiento
src/routes-liq-*.js      API de liquidación (mensajero y administrador)
test/                    pruebas del motor contra jornadas reales
public/                  login, formulario móvil (m.*, liq-m.js) y panel (admin.*, liq-admin.js)
```

## Topes y tarifas por zona, con vigencia (Liquidación)

- Cada zona tiene su **tope** (paquetes mínimos) y su **tarifa por paquete extra**, guardados en `liq_zona_vigencias` con la fecha desde la que rigen. Un cambio nunca sobrescribe el valor anterior: agrega una fila.
- Al cambiar un valor se pregunta el alcance: **Desde hoy en adelante** (por defecto), **Desde otra fecha** (solo futuro) o **Solo un día** (ese día; el día siguiente vuelve al valor anterior, porque la fila tiene fecha de fin).
- Cada liquidación usa los valores vigentes en **su propia fecha**, aunque se cree o se llene días después.
- Las liquidaciones **aprobadas** no cambian. Al reabrir conservan los valores con que se aprobaron (`valores_fijos`), salvo que el liquidador pida actualizarlos con un motivo (`PUT /:id/actualizar-valores`).
- Para corregir un día pasado se cambia esa liquidación con motivo, no la zona.
- Precedencia del precio: (1) tarifa escrita a mano en esa liquidación, con motivo; (2) valor de la zona en esa fecha; (3) valor general de la sede en esa fecha. La hoja muestra el origen, p. ej. "Tarifa de Belén: $3.000".
- Desde la hoja (acción "Tope y tarifa de la zona") el alcance puede ser: solo este mensajero, toda la zona hoy, o toda la zona desde hoy / desde otra fecha. Antes de guardar se muestra cuántas liquidaciones abiertas cambian y que las aprobadas quedan iguales.
- Migración 10: crea `liq_zona_vigencias` con el valor actual de cada zona como vigencia desde 2000-01-01, y agrega a `liquidaciones` las columnas `tarifa_manual`, `tarifa_motivo`, `valores_fijos` y `valores_origen`. Las aprobadas reciben sus valores fijos. No modifica migraciones anteriores.
- Pruebas: `test/engine.golden.test.js` (motor, sin cambios de resultado) y los escenarios de vigencia (cambio hoy, ayer, mañana, día con llenado atrasado, "solo un día", cambio futuro, reabrir aprobada, otra sede, dos cambios el mismo día).

### Etapa 1: tope y tarifa siempre desde las vigencias

- `liq_zonas.paqueteo_minimo` ya no existe (migración 11). El tope y las tarifas de cada zona salen solo de `liq_zona_vigencias`, según la fecha consultada: celular, hoja, panel lateral, configuración, informe y copia entre sedes.
- La hoja de un día pasado muestra el tope y las tarifas de ese día. Un cambio programado aparece en su fecha.
- Prueba automática: `npm run test:vigencias` (requiere la base de datos del `.env` ya migrada). Cubre ayer, hoy, mañana, "solo un día", cambio futuro, un día llenado tarde, dos cambios el mismo día y una liquidación aprobada.
- La gráfica de tendencia (pantalla e informe) parte del cero y usa la misma escala que sus marcas; las etiquetas de los días van en una fila aparte.

## Ítems de servicio (Etapas 2 y 3)

- Cada sede crea sus ítems en **Configuración → Tarifas**, con nombre, forma de pago, precio y fecha desde la que rige. Nada se crea solo ni se activa por el día o los festivos; el nombre es solo texto.
- Formas de pago: **por paquete extra sobre el tope**, **por todos los paquetes** y **valor fijo por jornada**.
- El mensajero marca los ítems que hizo hoy y escribe cuántos paquetes (los de valor fijo solo se marcan). Puede escoger varios.
- Un paquete cuenta en un solo ítem. La suma de los ítems de paquete no puede pasar los paquetes gestionados. Lo que queda se paga como siempre (extras sobre el mínimo).
- El precio lo pone el servidor: el vigente en la fecha de la liquidación. El liquidador puede poner un precio a mano, con motivo. Se guarda el origen (vigente o manual).
- Cambiar un precio no toca días pasados ni liquidaciones aprobadas. Un ítem usado se desactiva, no se borra, y su forma de pago ya no cambia.
- Migración 12: `liq_conceptos`, `liq_concepto_precios` (historial de precios) y `liq_liquidacion_conceptos` (lo escogido en cada liquidación, con su precio).
- Pruebas: `npm test` (motor, incluye ítems), `npm run test:conceptos` (base de datos), `npm run smoke:servicios` (API, celular incluido).
- Pendiente: el liquidador todavía no edita los ítems desde el panel lateral (solo por la API), y el informe, el Excel y el impreso suman el total de ítems pero no muestran el detalle por ítem.
