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

## Liquidación diaria (pestaña 💰 Liquidación)

Módulo para cuadrar al final del día cuánto efectivo entrega cada mensajero y cuánto se le paga. El cálculo es una copia exacta del motor de Liquiminator (reglas R-04 a R-14) y está probado contra las jornadas reales del Excel: da el mismo resultado al peso.

- **Encendido por sede.** Viene **apagado**. Mientras esté apagado, los mensajeros no ven nada y el liquidador llena las liquidaciones desde el panel. Al encenderlo en una sede (Liquidación → ⚙️ Configuración), sus mensajeros ven una pestaña **💰 Liquidación** en la misma pantalla de la inspección.
- **Lo que llena el mensajero** (todo en una pantalla, con autoguardado y funciona sin señal):
  1. Su zona (solo la primera vez; luego queda la de su última jornada).
  2. Paquetes de la planilla por operador: total, devueltos, dobles, dejados en oficina.
  3. Dinero cobrado: domicilios (todo, incluidas transferencias) y cuotas moderadoras.
  4. Transferencias: valor, canal (Nequi, Daviplata…), referencia, hora y **foto obligatoria del comprobante**.
  5. Entregas en vereda (foto opcional).
  6. Ve en vivo cuánto se le paga y **cuánto debe entregar**, y envía.
- **Quién liquida:** los administradores de la sede del mensajero (el administrador general, todas).
- **Consola del día:** semáforo por liquidación (🔴 alertas rojas, 🟡 revisar, 🟢 limpia), totales del día, “aprobar las limpias” en lote, mensajeros que no han empezado (“llenarla yo” o “no laboró”).
- **Revisión:** cambiar jornada, zona, mínimo especial (con motivo) y otros pagos; corregir la planilla; verificar o rechazar transferencias viendo el comprobante; devolver al mensajero con una nota; aprobar, anular o reabrir. Todo queda en el historial.
- **Validaciones que impiden enviar:** transferencia sin foto o sin referencia, dobles + dejados mayores que la planilla, dinero sin paquetes, veredas de más, transferencia rechazada, negativos.
- **Alertas para el liquidador:** comprobante repetido (misma foto, detectado por huella del archivo), referencia repetida (también contra días anteriores), la empresa le debe al mensajero, recaudo fuera de lo normal (±3 desviaciones, con 10 jornadas o más), transferencias > 60 %, más de 20 extras, cambio de zona, devoluciones > 15 %, enviada después de la hora de corte, no llegó al mínimo, paquetes sin recaudo.
- **Configuración:** operadores (Helpharma, Diswifarma, Evediza), 27 zonas con su mínimo, tarifas con fecha de vigencia (las aprobadas nunca cambian), hora de corte.
- **Excel:** del día y por fechas (resumen por mensajero, detalle con columnas por operador y hoja de transferencias). **Impresión** del comprobante de liquidación en tamaño carta con firmas.
- Las fotos de comprobantes no se borran a los 4 meses (son soporte contable).
- Pruebas del motor: `GOLDEN_DIR=<carpeta con jornada-*.json> node --test test/engine.golden.test.js` (los datos reales no se suben al repositorio).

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
src/routes-liq-*.js      API de liquidación (mensajero y administrador)
test/                    pruebas del motor contra jornadas reales
public/                  login, formulario móvil (m.*, liq-m.js) y panel (admin.*, liq-admin.js)
```
