'use strict';
process.env.TZ = process.env.TZ || 'America/Bogota';
const path = require('path');
const express = require('express');
const compression = require('compression');
const cookieParser = require('cookie-parser');
const { migrate, pool } = require('./db');
const { requireRole, loadUser, login, logout } = require('./auth');
const fotos = require('./fotos');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1); // Coolify / Traefik
app.use(compression());
app.use(cookieParser());
app.use(express.json({ limit: '100kb' }));

// Cabeceras de seguridad básicas
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'");
  next();
});

// Protección CSRF: toda escritura debe ser JSON (los formularios de otros sitios no pueden enviarlo)
app.use('/api', (req, res, next) => {
  // Las fotos se suben como imagen binaria (un formulario de otro sitio tampoco puede enviar ese tipo)
  const isPhoto = req.method === 'POST' && req.path === '/fotos' && req.is(['image/*', 'application/octet-stream']);
  if (['POST', 'PUT', 'PATCH'].includes(req.method) && !isPhoto && !req.is('application/json'))
    return res.status(415).json({ error: 'Content-Type debe ser application/json' });
  res.setHeader('Cache-Control', 'no-store');
  next();
});

app.get('/healthz', async (req, res) => {
  try { await pool.query('SELECT 1'); res.json({ ok: true }); }
  catch { res.status(503).json({ ok: false }); }
});

app.post('/api/login', login);
app.post('/api/logout', logout);
app.use('/api/fotos', fotos.router(requireRole(null)));
app.use('/api/admin', requireRole('admin'), require('./routes-admin'));
app.use('/api/liq', requireRole('mensajero'), require('./routes-liq-mensajero'));
app.use('/api', requireRole('mensajero'), require('./routes-mensajero'));

// Páginas
const PUB = path.join(__dirname, '..', 'public');
const page = name => (req, res) => { res.setHeader('Cache-Control', 'no-cache'); res.sendFile(path.join(PUB, name)); };
app.get('/', async (req, res) => {
  const u = await loadUser(req).catch(() => null);
  res.redirect(u ? (u.role === 'admin' ? '/admin' : '/m') : '/login');
});
app.get('/login', page('login.html'));
app.get('/m', page('m.html'));
app.get('/admin', page('admin.html'));
app.get('/imprimir', page('print.html'));
app.use(express.static(PUB, { maxAge: '7d', index: false }));

app.use('/api', (req, res) => res.status(404).json({ error: 'No encontrado' }));
app.use((err, req, res, next) => {
  console.error('[error]', req.method, req.originalUrl, err);
  if (res.headersSent) return next(err);
  res.status(err.status || 500).json({ error: err.expose ? err.message : 'Error interno. Intenta de nuevo.' });
});

const PORT = Number(process.env.PORT || 3000);
(async () => {
  if (!process.env.DATABASE_URL) { console.error('Falta DATABASE_URL'); process.exit(1); }
  for (let i = 1; ; i++) {
    try { await migrate(); break; }
    catch (e) {
      if (i >= 15) { console.error('[db] no fue posible conectar/migrar', e); process.exit(1); }
      console.warn(`[db] esperando base de datos (${i})… ${e.message}`);
      await new Promise(r => setTimeout(r, 2000));
    }
  }
  const server = app.listen(PORT, () => console.log(`Servidor en puerto ${PORT}`));
  // Limpieza de fotos sin usar (y antiguas, si se configuró) cada 6 horas
  setTimeout(fotos.cleanup, 60e3);
  const cleanTimer = setInterval(fotos.cleanup, 6 * 3600e3);
  cleanTimer.unref();
  const stop = () => server.close(() => pool.end().then(() => process.exit(0)));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
})();
