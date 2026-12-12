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
