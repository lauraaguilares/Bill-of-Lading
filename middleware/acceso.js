/**
 * middleware/acceso.js
 * Contraseña de equipo: nadie ve la plataforma ni sus datos sin iniciar sesión.
 *
 * Variable de entorno requerida en Render:
 *   TEAM_PASSWORD - la contraseña que comparte el equipo (mínimo 12 caracteres).
 *
 * Si falta, la plataforma se queda cerrada (nunca abierta) y la pantalla de entrada lo dice.
 * Cambiar TEAM_PASSWORD en Render cierra la sesión de todos: úsalo cuando alguien deje el equipo.
 * Las rutas de RUTAS_CRON no pasan por aquí: tienen su propia clave (CRON_SECRET).
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');

const COOKIE = 'bmm_sesion';
const DIAS = 30;
const MINIMO = 12;
const MAX_INTENTOS = 10; // por dirección IP, cada 15 minutos
const VENTANA_MS = 15 * 60 * 1000;
// Lista exacta a propósito: con un prefijo, /cron/../index.html se saltaría la contraseña.
const RUTAS_CRON = new Set(['/cron/check-upcoming-loads', '/cron/send-weeklies']);
const PAGINA = fs.readFileSync(path.join(__dirname, '..', 'views', 'login.html'), 'utf8');

const clave = () => process.env.TEAM_PASSWORD || '';
const configurada = () => clave().length >= MINIMO;
const hash = (texto) => crypto.createHash('sha256').update(String(texto)).digest();
// Compara sin revelar, por el tiempo que tarda, qué tan cerca estuvo el intento.
const iguales = (a, b) => crypto.timingSafeEqual(hash(a), hash(b));
const firmar = (vence) => crypto.createHmac('sha256', `bmm-sesion:${clave()}`).update(String(vence)).digest('hex');

function sesionValida(req) {
  if (!configurada()) return false;
  const par = (req.headers.cookie || '').split(';').map((c) => c.trim()).find((c) => c.startsWith(`${COOKIE}=`));
  if (!par) return false;
  const [vence, firma] = par.slice(COOKIE.length + 1).split('.');
  return !!firma && Number(vence) > Date.now() && iguales(firma, firmar(vence));
}

function mostrarLogin(res, estado, mensaje = '') {
  res.status(estado).set('Cache-Control', 'no-store').type('html').send(PAGINA.replace('{{MENSAJE}}', mensaje));
}

const SIN_CONFIGURAR = 'Falta configurar TEAM_PASSWORD en Render (mínimo 12 caracteres).';
const intentos = new Map();

function instalarAcceso(app) {
  app.set('trust proxy', 1); // Render recibe la conexión y la pasa: así req.ip y req.secure son los reales
  const opciones = (req) => ({ httpOnly: true, sameSite: 'lax', secure: req.secure, path: '/' });

  app.get('/login', (req, res) => {
    if (sesionValida(req)) return res.redirect('/');
    return mostrarLogin(res, 200, configurada() ? '' : SIN_CONFIGURAR);
  });

  app.post('/login', express.urlencoded({ extended: false, limit: '2kb' }), (req, res) => {
    if (!configurada()) return mostrarLogin(res, 503, SIN_CONFIGURAR);

    const ahora = Date.now();
    for (const [ip, i] of intentos) if (i.hasta < ahora) intentos.delete(ip);
    const intento = intentos.get(req.ip) || { cuenta: 0, hasta: ahora + VENTANA_MS };
    if (intento.cuenta >= MAX_INTENTOS) {
      return mostrarLogin(res, 429, 'Demasiados intentos. Espera 15 minutos y vuelve a probar.');
    }
    const recibida = req.body && typeof req.body.password === 'string' ? req.body.password : '';
    if (!iguales(recibida, clave())) {
      intento.cuenta += 1;
      intentos.set(req.ip, intento);
      return mostrarLogin(res, 401, 'La contraseña no es correcta.');
    }
    intentos.delete(req.ip);
    const duracion = DIAS * 24 * 60 * 60 * 1000;
    const vence = ahora + duracion;
    res.cookie(COOKIE, `${vence}.${firmar(vence)}`, { ...opciones(req), maxAge: duracion });
    return res.redirect(303, '/');
  });

  app.get('/logout', (req, res) => {
    res.clearCookie(COOKIE, opciones(req));
    res.redirect('/login');
  });

  // Todo lo que se registre después de esto queda protegido.
  app.use((req, res, next) => {
    if (RUTAS_CRON.has(req.path)) return next();
    if (sesionValida(req)) {
      res.set('Cache-Control', 'private, no-store');
      return next();
    }
    // Abrir una página lleva a la entrada; los datos que pide la página reciben un 401.
    const esPagina = req.path === '/' || req.path.toLowerCase().endsWith('.html');
    if (req.method === 'GET' && esPagina) return res.redirect('/login');
    return res.status(401).json({ error: 'Tu sesión terminó. Recarga la página para volver a entrar.' });
  });
}

module.exports = { instalarAcceso };
