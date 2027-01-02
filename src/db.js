'use strict';
const { Pool, types } = require('pg');
const bcrypt = require('bcryptjs');

// DATE -> string 'YYYY-MM-DD' (evita desfases de zona horaria en JS)
types.setTypeParser(1082, v => v);
// BIGINT/COUNT -> number
types.setTypeParser(20, v => Number(v));
types.setTypeParser(1700, v => Number(v));

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: Number(process.env.PG_POOL_MAX || 10),
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
  ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: false } : undefined,
  options: '-c timezone=America/Bogota',
});
pool.on('error', err => console.error('[pg] error inesperado en cliente inactivo', err.message));

const q = (text, params) => pool.query(text, params);

const DEFAULT_SETTINGS = {
  empresa: '',                   // nombre que aparece en las impresiones
  hora_limite: '08:00',          // hora Colombia
  dias_laborales: [1, 2, 3, 4, 5, 6], // 0=domingo … 6=sábado
  usar_festivos: true,           // excluir festivos colombianos
  dias_no_laborales: [],         // fechas adicionales sin operación
  dias_aviso_docs: 30,           // aviso de documentos por vencer
  dias_compromiso_menor: 3,      // plazo por defecto para hallazgos menores
  foto_moto_obligatoria: true,   // la inspección exige foto de la moto
  selfie_obligatoria: true,      // la inspección exige foto del mensajero
  meses_fotos: 4,                // borrar fotos de inspecciones más viejas que N meses (0 = nunca)
  liq_hora_corte: '20:00',       // liquidación: enviada después de esta hora = alerta A-11
};

// Migraciones versionadas. Agregue nuevas al final, nunca edite las existentes.
const MIGRATIONS = [
  `CREATE TABLE users (
     id            SERIAL PRIMARY KEY,
     username      TEXT NOT NULL,
     password_hash TEXT NOT NULL,
     role          TEXT NOT NULL CHECK (role IN ('admin','mensajero')),
     full_name     TEXT NOT NULL,
     documento     TEXT,
     telefono      TEXT,
     area          TEXT,
     placa         TEXT,
     marca         TEXT,
     modelo        TEXT,
     responsable   TEXT,
     licencia_vence DATE,
     soat_vence     DATE,
     tecno_vence    DATE,
     active        BOOLEAN NOT NULL DEFAULT TRUE,
     token_version INTEGER NOT NULL DEFAULT 0,
     deleted_at    TIMESTAMPTZ,
     last_login_at TIMESTAMPTZ,
     created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
     updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
   );
   CREATE UNIQUE INDEX users_username_uq ON users (lower(username)) WHERE deleted_at IS NULL;
   CREATE INDEX users_role_active_idx ON users (role, active) WHERE deleted_at IS NULL;

   CREATE TABLE inspections (
     id            BIGSERIAL PRIMARY KEY,
     user_id       INTEGER NOT NULL REFERENCES users(id),
     fecha         DATE NOT NULL,
     hora_local    TEXT NOT NULL,
     submitted_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
     tarde         BOOLEAN NOT NULL DEFAULT FALSE,
     full_name     TEXT NOT NULL,
     area          TEXT,
     placa         TEXT NOT NULL,
     marca         TEXT,
     modelo        TEXT,
     checks        JSONB NOT NULL,
     fallas        TEXT[] NOT NULL DEFAULT '{}',
     criticas      TEXT[] NOT NULL DEFAULT '{}',
     hallazgo      TEXT,
     tipo_hallazgo TEXT NOT NULL,
     resultado     TEXT NOT NULL,
     alerta        TEXT,
     observaciones TEXT,
     responsable   TEXT,
     client_id     TEXT,
     CONSTRAINT inspections_user_fecha_uq UNIQUE (user_id, fecha)
   );
   CREATE INDEX inspections_fecha_idx ON inspections (fecha);
   CREATE INDEX inspections_resultado_idx ON inspections (resultado, fecha);

   CREATE TABLE hallazgos (
     id               BIGSERIAL PRIMARY KEY,
     inspection_id    BIGINT REFERENCES inspections(id) ON DELETE CASCADE,
     user_id          INTEGER NOT NULL REFERENCES users(id),
     fecha            DATE NOT NULL,
     placa            TEXT,
     descripcion      TEXT NOT NULL,
     tipo             TEXT NOT NULL,
     accion_requerida TEXT,
     responsable      TEXT,
     fecha_compromiso DATE,
     estado           TEXT NOT NULL DEFAULT 'Abierto' CHECK (estado IN ('Abierto','En proceso','Cerrado')),
     cerrado_at       TIMESTAMPTZ,
     created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
     updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
   );
   CREATE INDEX hallazgos_estado_idx ON hallazgos (estado, fecha_compromiso);
   CREATE INDEX hallazgos_user_idx ON hallazgos (user_id);

   CREATE TABLE settings (
     key   TEXT PRIMARY KEY,
     value JSONB NOT NULL,
     updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
   );

   CREATE TABLE audit_log (
     id         BIGSERIAL PRIMARY KEY,
     user_id    INTEGER,
     action     TEXT NOT NULL,
     detail     JSONB,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now()
   );
   CREATE INDEX audit_log_created_idx ON audit_log (created_at);`,

  // 2. Sedes: cada mensajero pertenece a una sede; los admins pueden tener una o varias.
  `CREATE TABLE sedes (
     id          SERIAL PRIMARY KEY,
     nombre      TEXT NOT NULL,
     codigo      TEXT,
     ciudad      TEXT,
     direccion   TEXT,
     telefono    TEXT,
     email       TEXT,
     responsable TEXT,
     hora_limite TEXT,
     active      BOOLEAN NOT NULL DEFAULT TRUE,
     created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
     updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
   );
   CREATE UNIQUE INDEX sedes_nombre_uq ON sedes (lower(nombre));
   CREATE TABLE admin_sedes (
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     sede_id INTEGER NOT NULL REFERENCES sedes(id) ON DELETE CASCADE,
     PRIMARY KEY (user_id, sede_id)
   );
   ALTER TABLE users ADD COLUMN sede_id INTEGER REFERENCES sedes(id);
   ALTER TABLE users ADD COLUMN super_admin BOOLEAN NOT NULL DEFAULT FALSE;
   ALTER TABLE inspections ADD COLUMN sede_id INTEGER REFERENCES sedes(id);
   ALTER TABLE hallazgos ADD COLUMN sede_id INTEGER REFERENCES sedes(id);
   INSERT INTO sedes (nombre) VALUES ('Sede principal');
   UPDATE users SET sede_id = (SELECT min(id) FROM sedes) WHERE role = 'mensajero';
   UPDATE users SET super_admin = TRUE WHERE role = 'admin';
   UPDATE inspections SET sede_id = (SELECT min(id) FROM sedes);
   UPDATE hallazgos SET sede_id = (SELECT min(id) FROM sedes);
   CREATE INDEX users_sede_idx ON users (sede_id);
   CREATE INDEX inspections_sede_fecha_idx ON inspections (sede_id, fecha);
   CREATE INDEX hallazgos_sede_idx ON hallazgos (sede_id);`,

  // 3. Fotos, motos y asignaciones (un mensajero puede tener varias motos, fijas o temporales/alquiladas)
  `CREATE TABLE fotos (
     id         BIGSERIAL PRIMARY KEY,
     mime       TEXT NOT NULL,
     data       BYTEA NOT NULL,
     bytes      INTEGER NOT NULL,
     tipo       TEXT NOT NULL,            -- moto | selfie | dano | perfil | moto_registro
     user_id    INTEGER,                  -- quién la subió
     sede_id    INTEGER,                  -- para permisos de lectura
     created_at TIMESTAMPTZ NOT NULL DEFAULT now()
   );
   CREATE INDEX fotos_user_idx ON fotos (user_id, created_at);
   CREATE INDEX fotos_created_idx ON fotos (created_at);

   CREATE TABLE motos (
     id          SERIAL PRIMARY KEY,
     placa       TEXT NOT NULL,
     marca       TEXT,
     modelo      TEXT,
     color       TEXT,
     propiedad   TEXT NOT NULL DEFAULT 'propia' CHECK (propiedad IN ('propia','empresa','alquilada')),
     propietario TEXT,
     soat_vence  DATE,
     tecno_vence DATE,
     foto_id     BIGINT REFERENCES fotos(id) ON DELETE SET NULL,
     sede_id     INTEGER REFERENCES sedes(id),
     notas       TEXT,
     por_revisar BOOLEAN NOT NULL DEFAULT FALSE, -- registrada por un mensajero, falta que el admin la complete
     active      BOOLEAN NOT NULL DEFAULT TRUE,
     created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
     updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
   );
   CREATE UNIQUE INDEX motos_placa_uq ON motos (upper(placa));
   CREATE INDEX motos_sede_idx ON motos (sede_id);

   CREATE TABLE asignaciones (
     id         SERIAL PRIMARY KEY,
     user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     moto_id    INTEGER NOT NULL REFERENCES motos(id) ON DELETE CASCADE,
     tipo       TEXT NOT NULL DEFAULT 'fija' CHECK (tipo IN ('fija','temporal')),
     desde      DATE,
     hasta      DATE,
     principal  BOOLEAN NOT NULL DEFAULT FALSE,
     notas      TEXT,
     created_by INTEGER,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now()
   );
   CREATE INDEX asignaciones_user_idx ON asignaciones (user_id);
   CREATE INDEX asignaciones_moto_idx ON asignaciones (moto_id);

   ALTER TABLE users ADD COLUMN foto_id BIGINT REFERENCES fotos(id) ON DELETE SET NULL;
   ALTER TABLE inspections ADD COLUMN moto_id INTEGER REFERENCES motos(id);
   ALTER TABLE inspections ADD COLUMN moto_origen TEXT;          -- fija | temporal | otra
   ALTER TABLE inspections ADD COLUMN foto_moto_id BIGINT REFERENCES fotos(id) ON DELETE SET NULL;
   ALTER TABLE inspections ADD COLUMN foto_selfie_id BIGINT REFERENCES fotos(id) ON DELETE SET NULL;
   ALTER TABLE inspections ADD COLUMN fotos_dano BIGINT[] NOT NULL DEFAULT '{}';
   CREATE INDEX inspections_moto_idx ON inspections (moto_id);

   -- Pasar las motos que estaban en el perfil de cada mensajero a la nueva tabla
   INSERT INTO motos (placa, marca, modelo, soat_vence, tecno_vence, sede_id)
     SELECT DISTINCT ON (upper(placa)) upper(placa), marca, modelo, soat_vence, tecno_vence, sede_id
     FROM users WHERE role='mensajero' AND placa IS NOT NULL AND deleted_at IS NULL
     ORDER BY upper(placa), id DESC;
   INSERT INTO asignaciones (user_id, moto_id, tipo, principal)
     SELECT u.id, m.id, 'fija', TRUE FROM users u JOIN motos m ON upper(m.placa)=upper(u.placa)
     WHERE u.role='mensajero' AND u.deleted_at IS NULL;
   UPDATE inspections i SET moto_id=m.id, moto_origen='fija' FROM motos m WHERE upper(m.placa)=upper(i.placa);`,

  // 4. Fotos optimizadas con sharp (WebP + miniatura) y borrado automático a los 4 meses
  `ALTER TABLE fotos ADD COLUMN thumb BYTEA;
   ALTER TABLE fotos ADD COLUMN ancho INTEGER;
   ALTER TABLE fotos ADD COLUMN alto INTEGER;
   ALTER TABLE fotos ADD COLUMN bytes_original INTEGER;
   ALTER TABLE fotos ADD COLUMN optimizada BOOLEAN NOT NULL DEFAULT FALSE;
   CREATE INDEX fotos_pendientes_idx ON fotos (id) WHERE NOT optimizada;
   UPDATE settings SET value = jsonb_set(value, '{meses_fotos}', '4') WHERE key='general';`,

  // 5. Módulo de liquidación diaria (núcleo de Liquiminator). Apagado por defecto en todas las sedes.
  `ALTER TABLE sedes ADD COLUMN liquidacion_activa BOOLEAN NOT NULL DEFAULT FALSE;
   ALTER TABLE fotos ADD COLUMN sha256 TEXT;
   CREATE INDEX fotos_sha_idx ON fotos (sha256);

   CREATE TABLE liq_operadores (
     id             SERIAL PRIMARY KEY,
     codigo         TEXT NOT NULL,
     nombre         TEXT NOT NULL,
     maneja_recaudo BOOLEAN NOT NULL DEFAULT TRUE,  -- efectivo, cuotas y transferencias
     maneja_desglose BOOLEAN NOT NULL DEFAULT TRUE, -- planilla con devoluciones/dobles/dejados; si no, solo gestionados
     maneja_veredas BOOLEAN NOT NULL DEFAULT TRUE,
     orden          INTEGER NOT NULL DEFAULT 0,
     active         BOOLEAN NOT NULL DEFAULT TRUE
   );
   CREATE UNIQUE INDEX liq_operadores_codigo_uq ON liq_operadores (upper(codigo));

   CREATE TABLE liq_zonas (
     id              SERIAL PRIMARY KEY,
     nombre          TEXT NOT NULL,
     sede_id         INTEGER REFERENCES sedes(id),  -- NULL = zona compartida por todas las sedes
     paqueteo_minimo INTEGER NOT NULL CHECK (paqueteo_minimo >= 0),
     active          BOOLEAN NOT NULL DEFAULT TRUE,
     updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
   );
   CREATE UNIQUE INDEX liq_zonas_nombre_uq ON liq_zonas (upper(nombre), COALESCE(sede_id, 0));

   CREATE TABLE liq_tarifas (
     id            SERIAL PRIMARY KEY,
     codigo        TEXT NOT NULL CHECK (codigo IN ('EXTRA_ESTANDAR','EXTRA_PRIORITARIO','VEREDA','EXTERNO_RUTA','EXTERNO_PRIORITARIO')),
     valor         INTEGER NOT NULL CHECK (valor >= 0),
     vigente_desde DATE NOT NULL,
     created_by    INTEGER,
     created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
     UNIQUE (codigo, vigente_desde)
   );

   ALTER TABLE users ADD COLUMN liq_zona_id INTEGER REFERENCES liq_zonas(id);
   ALTER TABLE users ADD COLUMN liq_esquema TEXT;

   CREATE TABLE liquidaciones (
     id               BIGSERIAL PRIMARY KEY,
     user_id          INTEGER NOT NULL REFERENCES users(id),
     sede_id          INTEGER REFERENCES sedes(id),
     fecha            DATE NOT NULL,
     linea            SMALLINT NOT NULL DEFAULT 1,
     esquema          TEXT NOT NULL CHECK (esquema IN ('RUTA_ESTANDAR','PRIORITARIO','APOYO_EXTERNO_RUTA','APOYO_EXTERNO_PRIORITARIO','NO_LABORO')),
     zona_id          INTEGER REFERENCES liq_zonas(id),
     zona_nombre      TEXT,
     paqueteo_minimo  INTEGER NOT NULL DEFAULT 0,   -- congelado al asignar la zona (R-03)
     minimo_motivo    TEXT,                         -- mínimo especial puesto por el liquidador
     tarifas          JSONB,                        -- congeladas al aprobar (R-15)
     otros_pagos      INTEGER NOT NULL DEFAULT 0,
     otros_motivo     TEXT,
     estado           TEXT NOT NULL DEFAULT 'EN_DILIGENCIAMIENTO'
                      CHECK (estado IN ('EN_DILIGENCIAMIENTO','ENVIADA','OBSERVADA','APROBADA','ANULADA')),
     resultado        JSONB,
     engine_version   TEXT,
     bloqueantes      JSONB NOT NULL DEFAULT '[]',
     alertas          JSONB NOT NULL DEFAULT '[]',
     semaforo         TEXT,                         -- ROJA | AMARILLA | LIMPIA
     nota             TEXT,                         -- observación del liquidador o motivo de anulación
     enviada_at       TIMESTAMPTZ,
     aprobada_at      TIMESTAMPTZ,
     aprobada_por     INTEGER,
     created_by       INTEGER,
     created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
     updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
     UNIQUE (user_id, fecha, linea)
   );
   CREATE INDEX liquidaciones_fecha_idx ON liquidaciones (fecha, sede_id);
   CREATE INDEX liquidaciones_estado_idx ON liquidaciones (estado);

   CREATE TABLE liq_lineas (
     liquidacion_id      BIGINT NOT NULL REFERENCES liquidaciones(id) ON DELETE CASCADE,
     operador_id         INTEGER NOT NULL REFERENCES liq_operadores(id),
     total_planilla      INTEGER NOT NULL DEFAULT 0 CHECK (total_planilla >= 0),
     devoluciones        INTEGER NOT NULL DEFAULT 0 CHECK (devoluciones >= 0),
     dobles              INTEGER NOT NULL DEFAULT 0 CHECK (dobles >= 0),
     dejados_oficina     INTEGER NOT NULL DEFAULT 0 CHECK (dejados_oficina >= 0),
     efectivo_domicilios INTEGER NOT NULL DEFAULT 0 CHECK (efectivo_domicilios >= 0),
     efectivo_cuotas     INTEGER NOT NULL DEFAULT 0 CHECK (efectivo_cuotas >= 0),
     PRIMARY KEY (liquidacion_id, operador_id)
   );

   CREATE TABLE liq_transferencias (
     id             BIGSERIAL PRIMARY KEY,
     liquidacion_id BIGINT NOT NULL REFERENCES liquidaciones(id) ON DELETE CASCADE,
     operador_id    INTEGER NOT NULL REFERENCES liq_operadores(id),
     monto          INTEGER NOT NULL CHECK (monto > 0),
     canal          TEXT NOT NULL CHECK (canal IN ('NEQUI','DAVIPLATA','BANCOLOMBIA','TRANSFIYA','PSE','OTRO')),
     referencia     TEXT NOT NULL,
     hora           TEXT,                          -- HH:MM del comprobante (la fecha es la de la jornada)
     titular        TEXT,
     foto_id        BIGINT REFERENCES fotos(id) ON DELETE SET NULL,
     verificacion   TEXT NOT NULL DEFAULT 'PENDIENTE' CHECK (verificacion IN ('PENDIENTE','VERIFICADA','RECHAZADA')),
     nota           TEXT,
     created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
   );
   CREATE INDEX liq_transferencias_liq_idx ON liq_transferencias (liquidacion_id);
   CREATE INDEX liq_transferencias_ref_idx ON liq_transferencias (canal, upper(referencia));

   CREATE TABLE liq_veredas (
     id             BIGSERIAL PRIMARY KEY,
     liquidacion_id BIGINT NOT NULL REFERENCES liquidaciones(id) ON DELETE CASCADE,
     operador_id    INTEGER NOT NULL REFERENCES liq_operadores(id),
     municipio      TEXT NOT NULL,
     direccion      TEXT,
     paciente       TEXT,
     foto_id        BIGINT REFERENCES fotos(id) ON DELETE SET NULL,
     created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
   );
   CREATE INDEX liq_veredas_liq_idx ON liq_veredas (liquidacion_id);

   -- Configuración inicial tomada de Liquiminator (formato.xlsx, hoja BASE)
   INSERT INTO liq_operadores (codigo, nombre, maneja_recaudo, maneja_desglose, maneja_veredas, orden) VALUES
     ('HELPHARMA','Helpharma',TRUE,TRUE,TRUE,1), ('DISWIFARMA','Diswifarma',TRUE,TRUE,TRUE,2), ('EVEDIZA','Evediza',FALSE,FALSE,FALSE,3);
   INSERT INTO liq_zonas (nombre, paqueteo_minimo) VALUES
     ('NORTE (COPACABANA - GIRARDOTA - BARBOSA)',45), ('NIQUIA',50), ('CABAÑAS - BELLO',50), ('CASTILLA',50), ('ROBLEDO',50),
     ('COLORES - CALAZANS - SAN CRISTOBAL',45), ('LA FLORESTA - SAN JAVIER',50), ('CONQUISTADORES - LAURELES',50), ('BELEN',50),
     ('GUAYABAL',50), ('ITAGUI 1',50), ('ITAGUI 2',50), ('PRADO - ESTRELLA',45), ('CALDAS',45), ('SABANETA',50), ('ENVIGADO 1',50),
     ('ENVIGADO 2',50), ('ENVIGADO - POBLADO',50), ('POBLADO SUR',50), ('POBLADO NORTE',50), ('BUENOS AIRES',50),
     ('CAICEDO VILLA HERMOSA',50), ('POPULARES',50), ('CENTRO',45), ('PRIORITARIO',20), ('RIONEGRO ADMINISTRATIVO',30), ('RIONEGRO',35);
   INSERT INTO liq_tarifas (codigo, valor, vigente_desde) VALUES
     ('EXTRA_ESTANDAR',2000,'2026-01-01'), ('EXTRA_PRIORITARIO',3000,'2026-01-01'), ('VEREDA',3300,'2026-01-01'),
     ('EXTERNO_RUTA',3000,'2026-01-01'), ('EXTERNO_PRIORITARIO',8800,'2026-01-01');`,

  // 6. Liquidación por sede: campos configurables, excusas (novedades) e historial de cambios campo por campo.
  `ALTER TABLE sedes ADD COLUMN liq_campos JSONB;
   CREATE TABLE liq_novedades (
     id SERIAL PRIMARY KEY,
     user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     sede_id INT REFERENCES sedes(id),
     fecha DATE NOT NULL,
     tipo TEXT NOT NULL CHECK (tipo IN ('NO_LABORO','DESCANSO','INCAPACIDAD','PERMISO','VACACIONES','CALAMIDAD','OTRO')),
     nota TEXT,
     created_by INT REFERENCES users(id),
     created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     UNIQUE (user_id, fecha)
   );
   CREATE INDEX liq_novedades_fecha_idx ON liq_novedades (sede_id, fecha);
   CREATE TABLE liq_cambios (
     id BIGSERIAL PRIMARY KEY,
     liquidacion_id BIGINT NOT NULL REFERENCES liquidaciones(id) ON DELETE CASCADE,
     operador_id INT REFERENCES liq_operadores(id),
     campo TEXT NOT NULL,
     antes TEXT,
     despues TEXT,
     user_id INT REFERENCES users(id),
     origen TEXT NOT NULL CHECK (origen IN ('mensajero','admin','sistema')),
     created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
   );
   CREATE INDEX liq_cambios_liq_idx ON liq_cambios (liquidacion_id, created_at);
   CREATE INDEX liquidaciones_sede_fecha_idx ON liquidaciones (sede_id, fecha);`,

  // 7. Campos de liquidación por zona (ajustes sobre los de la sede) y campos personalizados.
  `ALTER TABLE liq_zonas ADD COLUMN campos JSONB;
   CREATE TABLE liq_campos_extra (
     id SERIAL PRIMARY KEY,
     sede_id INT REFERENCES sedes(id) ON DELETE CASCADE,
     nombre TEXT NOT NULL,
     tipo TEXT NOT NULL CHECK (tipo IN ('numero','dinero','texto','sino')),
     efecto TEXT NOT NULL DEFAULT 'informativo' CHECK (efecto IN ('informativo','suma_pago','resta_pago')),
     obligatorio BOOLEAN NOT NULL DEFAULT FALSE,
     ayuda TEXT,
     zonas INT[],
     orden INT NOT NULL DEFAULT 0,
     active BOOLEAN NOT NULL DEFAULT TRUE,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now()
   );
   CREATE TABLE liq_valores_extra (
     liquidacion_id BIGINT NOT NULL REFERENCES liquidaciones(id) ON DELETE CASCADE,
     campo_id INT NOT NULL REFERENCES liq_campos_extra(id) ON DELETE CASCADE,
     valor TEXT,
     PRIMARY KEY (liquidacion_id, campo_id)
   );`,
  `ALTER TABLE inspections ADD COLUMN revisada_por INTEGER REFERENCES users(id);
   ALTER TABLE inspections ADD COLUMN revisada_at TIMESTAMPTZ;`,
`-- Liquidación por sede: zonas, tarifas, hora de corte y operadores son de cada sede. Nada es compartido.
   ALTER TABLE sedes ADD COLUMN liq_hora_corte TEXT NOT NULL DEFAULT '20:00' CHECK (liq_hora_corte ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
   UPDATE sedes SET liq_hora_corte = COALESCE((SELECT value->>'liq_hora_corte' FROM settings WHERE key='general'), '20:00');

   -- Tarifas: cada sede tiene su historial completo (se copia el de hoy a cada sede)
   ALTER TABLE liq_tarifas ADD COLUMN sede_id INTEGER REFERENCES sedes(id);
   ALTER TABLE liq_tarifas DROP CONSTRAINT IF EXISTS liq_tarifas_codigo_vigente_desde_key;
   CREATE UNIQUE INDEX liq_tarifas_sede_codigo_desde_uq ON liq_tarifas (sede_id, codigo, vigente_desde);
   INSERT INTO liq_tarifas (sede_id, codigo, valor, vigente_desde, created_by, created_at)
     SELECT s.id, t.codigo, t.valor, t.vigente_desde, t.created_by, t.created_at FROM liq_tarifas t CROSS JOIN sedes s WHERE t.sede_id IS NULL;
   DELETE FROM liq_tarifas WHERE sede_id IS NULL;
   ALTER TABLE liq_tarifas ALTER COLUMN sede_id SET NOT NULL;

   -- Zonas compartidas: se copian a cada sede (si la sede ya tiene una zona con ese nombre, se usa esa) y se apagan
   CREATE TEMP TABLE liq_mapa_zonas (old_id INT, sede_id INT, new_id INT) ON COMMIT DROP;
   CREATE TEMP TABLE liq_mapa_extras (old_id INT, sede_id INT, new_id INT) ON COMMIT DROP;
   DO $mig$
   DECLARE z RECORD; e RECORD; s RECORD; nuevo INT; nuevo_e INT; zs INT[];
   BEGIN
     FOR z IN SELECT * FROM liq_zonas WHERE sede_id IS NULL ORDER BY id LOOP
       FOR s IN SELECT id FROM sedes ORDER BY id LOOP
         nuevo := NULL;
         SELECT id INTO nuevo FROM liq_zonas WHERE sede_id = s.id AND upper(nombre) = upper(z.nombre);
         IF nuevo IS NULL THEN
           INSERT INTO liq_zonas (nombre, sede_id, paqueteo_minimo, active, campos, updated_at)
             VALUES (z.nombre, s.id, z.paqueteo_minimo, z.active, z.campos, now()) RETURNING id INTO nuevo;
         END IF;
         INSERT INTO liq_mapa_zonas (old_id, sede_id, new_id) VALUES (z.id, s.id, nuevo);
         UPDATE users SET liq_zona_id = nuevo WHERE liq_zona_id = z.id AND sede_id = s.id;
         UPDATE liquidaciones SET zona_id = nuevo WHERE zona_id = z.id AND sede_id = s.id;
       END LOOP;
       UPDATE liq_zonas SET active = FALSE WHERE id = z.id;
     END LOOP;

     -- Campos extra compartidos: una copia por sede, con sus zonas traducidas a las de esa sede
     FOR e IN SELECT * FROM liq_campos_extra WHERE sede_id IS NULL ORDER BY id LOOP
       FOR s IN SELECT id FROM sedes ORDER BY id LOOP
         IF e.zonas IS NULL THEN zs := NULL;
         ELSE
           zs := ARRAY(SELECT x FROM (SELECT COALESCE((SELECT m.new_id FROM liq_mapa_zonas m WHERE m.old_id = zid AND m.sede_id = s.id), zid) AS x
                      FROM unnest(e.zonas) AS zid) q
                      WHERE x IN (SELECT id FROM liq_zonas WHERE sede_id = s.id));
         END IF;
         INSERT INTO liq_campos_extra (sede_id, nombre, tipo, efecto, obligatorio, ayuda, zonas, orden, active)
           VALUES (s.id, e.nombre, e.tipo, e.efecto, e.obligatorio, e.ayuda, zs, e.orden, e.active AND (zs IS NULL OR cardinality(zs) > 0))
           RETURNING id INTO nuevo_e;
         INSERT INTO liq_mapa_extras (old_id, sede_id, new_id) VALUES (e.id, s.id, nuevo_e);
       END LOOP;
       UPDATE liq_campos_extra SET active = FALSE WHERE id = e.id;
     END LOOP;
   END
   $mig$;
   -- Campos de una sede que ya tenían zonas de otra sede: sus zonas pasan a las de su sede
   UPDATE liq_campos_extra x SET zonas = ARRAY(SELECT COALESCE((SELECT m.new_id FROM liq_mapa_zonas m WHERE m.old_id = zid AND m.sede_id = x.sede_id), zid) FROM unnest(x.zonas) AS zid)
     WHERE x.sede_id IS NOT NULL AND x.zonas IS NOT NULL;
   UPDATE liq_valores_extra v SET campo_id = m.new_id FROM liquidaciones l, liq_mapa_extras m
     WHERE v.liquidacion_id = l.id AND v.campo_id = m.old_id AND m.sede_id = l.sede_id;
   UPDATE users SET liq_zona_id = NULL WHERE liq_zona_id IN (SELECT id FROM liq_zonas WHERE sede_id IS NULL);
   UPDATE liquidaciones SET zona_id = NULL WHERE zona_id IN (SELECT id FROM liq_zonas WHERE sede_id IS NULL);

   -- Operadores: el nombre y el código son comunes; cada sede elige cuáles usa y qué maneja
   CREATE TABLE liq_sede_operadores (
     sede_id         INTEGER NOT NULL REFERENCES sedes(id),
     operador_id     INTEGER NOT NULL REFERENCES liq_operadores(id),
     activo          BOOLEAN NOT NULL DEFAULT TRUE,
     maneja_recaudo  BOOLEAN NOT NULL DEFAULT TRUE,
     maneja_desglose BOOLEAN NOT NULL DEFAULT TRUE,
     maneja_veredas  BOOLEAN NOT NULL DEFAULT TRUE,
     PRIMARY KEY (sede_id, operador_id)
   );
   INSERT INTO liq_sede_operadores (sede_id, operador_id, activo, maneja_recaudo, maneja_desglose, maneja_veredas)
     SELECT s.id, o.id,
       o.active AND (jsonb_typeof(s.liq_campos->'operadores') IS DISTINCT FROM 'array'
         OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(s.liq_campos->'operadores') x WHERE x::int = o.id)),
       o.maneja_recaudo, o.maneja_desglose, o.maneja_veredas
     FROM sedes s CROSS JOIN liq_operadores o;
   -- Zonas que quedaron sin sede (instalación sin sedes): no se usan; cada zona es de una sede
        UPDATE liq_zonas SET active = FALSE WHERE sede_id IS NULL;
        UPDATE sedes SET liq_campos = liq_campos - 'operadores' WHERE liq_campos ? 'operadores';`,
  // 10. Topes y tarifas por zona con vigencia. Cada cambio es una fila nueva (nunca se sobrescribe).
  // Un cambio de un solo día tiene hasta = ese día: al siguiente vuelve el valor anterior.
  `CREATE TABLE liq_zona_vigencias (
     id                 SERIAL PRIMARY KEY,
     zona_id            INTEGER NOT NULL REFERENCES liq_zonas(id),
     vigente_desde      DATE NOT NULL,
     hasta              DATE,
     paqueteo_minimo    INTEGER NOT NULL CHECK (paqueteo_minimo >= 0),
     tarifa_estandar    INTEGER CHECK (tarifa_estandar IS NULL OR tarifa_estandar >= 0),
     tarifa_prioritario INTEGER CHECK (tarifa_prioritario IS NULL OR tarifa_prioritario >= 0),
     motivo             TEXT,
     created_by         INTEGER REFERENCES users(id),
     created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
   );
   CREATE INDEX liq_zona_vigencias_zona_idx ON liq_zona_vigencias (zona_id, vigente_desde, id);
   INSERT INTO liq_zona_vigencias (zona_id, vigente_desde, paqueteo_minimo, motivo)
     SELECT id, DATE '2000-01-01', paqueteo_minimo, 'Valor inicial' FROM liq_zonas;
   ALTER TABLE liquidaciones ADD COLUMN tarifa_manual INTEGER CHECK (tarifa_manual IS NULL OR tarifa_manual >= 0),
     ADD COLUMN tarifa_motivo TEXT, ADD COLUMN valores_fijos JSONB, ADD COLUMN valores_origen JSONB;
   -- Las aprobadas conservan lo que se les liquidó: al reabrirlas no cambian
   UPDATE liquidaciones SET valores_fijos = jsonb_build_object('minimo', paqueteo_minimo,
       'tarifa_estandar', (tarifas->>'extraEstandar')::int, 'tarifa_prioritario', (tarifas->>'extraPrioritario')::int)
     WHERE estado = 'APROBADA' AND tarifas IS NOT NULL;`,
  // Migración 11: el tope y la tarifa de cada zona salen solo de liq_zona_vigencias. La copia en liq_zonas se quita.
  `ALTER TABLE liq_zonas DROP COLUMN paqueteo_minimo;`,
  // Migración 12: ítems de servicio que crea cada sede. Precio con vigencia; cada uso queda guardado en la liquidación.
  `CREATE TABLE liq_conceptos (
     id         SERIAL PRIMARY KEY,
     sede_id    INTEGER NOT NULL REFERENCES sedes(id),
     nombre     TEXT NOT NULL CHECK (length(trim(nombre)) > 0),
     forma      TEXT NOT NULL CHECK (forma IN ('EXTRA_SOBRE_TOPE','TODOS_PAQUETES','FIJA_JORNADA')),
     active     BOOLEAN NOT NULL DEFAULT TRUE,
     created_by INTEGER REFERENCES users(id),
     created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
   );
   CREATE UNIQUE INDEX liq_conceptos_nombre_uq ON liq_conceptos (sede_id, upper(nombre));
   CREATE TABLE liq_concepto_precios (
     id            SERIAL PRIMARY KEY,
     concepto_id   INTEGER NOT NULL REFERENCES liq_conceptos(id),
     valor         INTEGER NOT NULL CHECK (valor >= 0),
     vigente_desde DATE NOT NULL,
     motivo        TEXT,
     created_by    INTEGER REFERENCES users(id),
     created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
   );
   CREATE INDEX liq_concepto_precios_idx ON liq_concepto_precios (concepto_id, vigente_desde, id);
   CREATE TABLE liq_liquidacion_conceptos (
     id             SERIAL PRIMARY KEY,
     liquidacion_id INTEGER NOT NULL REFERENCES liquidaciones(id) ON DELETE CASCADE,
     concepto_id    INTEGER NOT NULL REFERENCES liq_conceptos(id),
     cantidad       INTEGER NOT NULL CHECK (cantidad >= 0),
     precio         INTEGER NOT NULL CHECK (precio >= 0),
     origen         TEXT NOT NULL CHECK (origen IN ('vigente','manual')),
     motivo         TEXT,
     UNIQUE (liquidacion_id, concepto_id)
   );`,
];

async function migrate() {
  const client = await pool.connect();
  try {
    // Bloqueo para que varias réplicas no migren a la vez
    await client.query('SELECT pg_advisory_lock(727001)');
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
    const { rows } = await client.query('SELECT COALESCE(MAX(version),0) AS v FROM schema_migrations');
    for (let i = rows[0].v; i < MIGRATIONS.length; i++) {
      await client.query('BEGIN');
      try {
        await client.query(MIGRATIONS[i]);
        await client.query('INSERT INTO schema_migrations(version) VALUES ($1)', [i + 1]);
        await client.query('COMMIT');
        console.log(`[db] migración ${i + 1} aplicada`);
      } catch (e) {
        await client.query('ROLLBACK');
        throw e;
      }
    }
    await client.query(
      `INSERT INTO settings(key, value) VALUES ('general', $1) ON CONFLICT (key) DO NOTHING`,
      [JSON.stringify(DEFAULT_SETTINGS)]
    );
    // Administrador inicial (solo si no existe ningún admin)
    const admins = await client.query(`SELECT 1 FROM users WHERE role='admin' AND deleted_at IS NULL LIMIT 1`);
    await client.query(`UPDATE users SET super_admin=TRUE WHERE id=(SELECT min(id) FROM users WHERE role='admin' AND deleted_at IS NULL)
      AND NOT EXISTS (SELECT 1 FROM users WHERE role='admin' AND super_admin AND active AND deleted_at IS NULL)`);
    if (!admins.rowCount) {
      const user = process.env.ADMIN_USER || 'ADMIN';
      const pass = process.env.ADMIN_PASSWORD || 'adminredpostal2025*';
      await client.query(
        `INSERT INTO users(username, password_hash, role, full_name, super_admin) VALUES ($1,$2,'admin','Administrador', TRUE)`,
        [user, await bcrypt.hash(pass, 10)]
      );
      console.log(`[db] administrador inicial creado: ${user}`);
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock(727001)').catch(() => {});
    client.release();
  }
}

let settingsCache = null, settingsAt = 0;
async function getSettings() {
  if (settingsCache && Date.now() - settingsAt < 30000) return settingsCache;
  const { rows } = await q(`SELECT value FROM settings WHERE key='general'`);
  settingsCache = { ...DEFAULT_SETTINGS, ...(rows[0] ? rows[0].value : {}) };
  settingsAt = Date.now();
  return settingsCache;
}
async function saveSettings(value) {
  await q(`UPDATE settings SET value=$1, updated_at=now() WHERE key='general'`, [JSON.stringify(value)]);
  settingsCache = null;
}

const audit = (userId, action, detail) =>
  q('INSERT INTO audit_log(user_id, action, detail) VALUES ($1,$2,$3)', [userId, action, detail ? JSON.stringify(detail) : null])
    .catch(e => console.error('[audit]', e.message));

module.exports = { pool, q, migrate, getSettings, saveSettings, audit, DEFAULT_SETTINGS };
