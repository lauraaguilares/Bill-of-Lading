/**
 * server.js
 * Backend único para la generación de documentos BMM.
 * Cada tipo de documento vive en su propia ruta /generate/{tipo}.
 * Hoy solo tiene BOL; el checklist y futuros documentos se agregan igual.
 */

// Render no soporta salida por IPv6. El flag --dns-result-order=ipv4first del Dockerfile
// arregla esto para fetch() (Google Drive), pero nodemailer/SMTP usa su propia conexión de
// bajo nivel que NO respeta ese flag — seguía intentando IPv6 para conectar a Gmail y
// tronaba con ENETUNREACH. Se intercepta dns.lookup directamente (a nivel de todo el
// proceso) para forzar IPv4 siempre, sin importar qué librería lo llame.
const dns = require('dns');
const dnsLookupOriginal = dns.lookup;
dns.lookup = (hostname, options, callback) => {
  if (typeof options === 'function') {
    callback = options;
    options = {};
  }
  return dnsLookupOriginal(hostname, { ...options, family: 4 }, callback);
};

const express = require('express');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const { execFile } = require('child_process');
const { generateBOL } = require('./generators/generateBOL');
const { readShipmentFromSource, listClientsFromSource } = require('./generators/readShipmentFromSource');
const { checkUpcomingLoadsAndSend } = require('./generators/checkUpcomingLoads');
const { nombreFuente, obtenerDatos, confirmarFila } = require('./generators/fuenteDatos');
const { generateWeekly, generateWeeklyImage, listarFiltrosDisponibles } = require('./generators/generateWeekly');
const { leerCambios, generateCambios, lunesDeLaSemana } = require('./generators/generateCambios');
const { listarClientes, datosDelCliente } = require('./generators/timelineSource');
const { WEEKLY_TIPOS } = require('./config/weeklyConfig');
const { enviarCorreo } = require('./generators/mailTransport');
const { parsearContrato } = require('./generators/contractParser');
const { generateAdditionalCostsPDF } = require('./generators/generateAdditionalCosts');
const { instalarAcceso } = require('./middleware/acceso');

const app = express();
instalarAcceso(app); // va primero: lo que se registre antes quedaría sin contraseña
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const OUTPUT_DIR = path.join(__dirname, 'output');
const UPLOADS_DIR = path.join(__dirname, 'uploads');
[OUTPUT_DIR, UPLOADS_DIR].forEach((dir) => {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
});

const upload = multer({ dest: UPLOADS_DIR });

// Healthcheck (Render lo usa para saber si el servicio sigue vivo)
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

/**
 * POST /parse-source  (multipart, campo "archivo")
 * Sube el archivo maestro (BMM Weeklies) y devuelve la lista de clientes de "PASTE HERE"
 * para poblar el selector del formulario.
 */
/**
 * GET /parse-drive
 * Lee los clientes de Teamwork (o de Drive, ver generators/fuenteDatos.js) y devuelve la lista de clientes — sin que nadie tenga que subir nada a mano.
 */
app.get('/parse-drive', async (req, res) => {
  try {
    const filePath = await obtenerDatos();
    const clientes = await listClientsFromSource(filePath);
    fs.unlink(filePath, () => {});
    res.json({ clientes, fuente: nombreFuente() });
  } catch (err) {
    console.error(err);
    res.status(400).json({ error: err.message });
  }
});

/**
 * POST /generate/bol-from-drive
 * Body JSON: { fila, segundaDireccionPickup1?, segundaDireccionPickup2? }
 * Igual que /generate/bol-from-source pero lee el archivo maestro directo de Drive.
 */
app.post('/generate/bol-from-drive', async (req, res) => {
  let filePath;
  try {
    const filaElegida = Number(req.body.fila);
    if (!filaElegida) throw new Error('Falta el número de fila del cliente seleccionado.');

    const options = { fecha: new Date() };
    if (req.body.segundaDireccionPickup1 || req.body.segundaDireccionPickup2) {
      options.segundaDireccionPickup = [
        req.body.segundaDireccionPickup1 || '',
        req.body.segundaDireccionPickup2 || '',
      ];
    }

    filePath = await obtenerDatos();
    const fila = await confirmarFila(filePath, filaElegida, req.body.cliente);
    const shipment = await readShipmentFromSource(filePath, fila, options);
    const xlsxPath = await generateBOL(shipment);

    if (req.query.format === 'pdf') {
      const pdfPath = await convertToPDF(xlsxPath);
      return res.download(pdfPath);
    }
    return res.download(xlsxPath);
  } catch (err) {
    console.error(err);
    return res.status(400).json({ error: err.message });
  } finally {
    if (filePath) fs.unlink(filePath, () => {});
  }
});

/**
 * POST /parse-source (subir archivo a mano — se conserva como opción alterna)
 */
app.post('/parse-source', upload.single('archivo'), async (req, res) => {
  try {
    if (!req.file) throw new Error('No se recibió ningún archivo.');
    const clientes = await listClientsFromSource(req.file.path);
    res.json({ clientes, archivoTemporal: req.file.filename });
  } catch (err) {
    console.error(err);
    res.status(400).json({ error: err.message });
  } finally {
    // El archivo se vuelve a subir en /generate/bol-from-source, así que no hace falta
    // conservar este; se limpia para no acumular uploads.
    if (req.file) fs.unlink(req.file.path, () => {});
  }
});

/**
 * POST /generate/bol-from-source  (multipart, campo "archivo" + campos de texto: fila,
 * segundaDireccionPickup1/2 opcionales)
 * Lee la fila indicada de "PASTE HERE" y genera el BOL (xlsx o pdf según ?format=).
 */
app.post('/generate/bol-from-source', upload.single('archivo'), async (req, res) => {
  try {
    if (!req.file) throw new Error('No se recibió ningún archivo.');
    const fila = Number(req.body.fila);
    if (!fila) throw new Error('Falta el número de fila del cliente seleccionado.');

    const options = { fecha: new Date() };
    if (req.body.segundaDireccionPickup1 || req.body.segundaDireccionPickup2) {
      options.segundaDireccionPickup = [
        req.body.segundaDireccionPickup1 || '',
        req.body.segundaDireccionPickup2 || '',
      ];
    }

    const shipment = await readShipmentFromSource(req.file.path, fila, options);
    const xlsxPath = await generateBOL(shipment);

    if (req.query.format === 'pdf') {
      const pdfPath = await convertToPDF(xlsxPath);
      return res.download(pdfPath);
    }
    return res.download(xlsxPath);
  } catch (err) {
    console.error(err);
    return res.status(400).json({ error: err.message });
  } finally {
    if (req.file) fs.unlink(req.file.path, () => {});
  }
});

/**
 * POST /generate/bol
 * Body: ver forma de "shipment" documentada en generators/generateBOL.js
 * Query param opcional: ?format=pdf (default: xlsx)
 * (Generación manual, sin pasar por el archivo maestro — útil para pruebas o casos especiales.)
 */
app.post('/generate/bol', async (req, res) => {
  try {
    const shipment = normalizeShipmentPayload(req.body);
    const xlsxPath = await generateBOL(shipment);

    if (req.query.format === 'pdf') {
      const pdfPath = await convertToPDF(xlsxPath);
      return res.download(pdfPath);
    }

    return res.download(xlsxPath);
  } catch (err) {
    console.error(err);
    return res.status(400).json({ error: err.message });
  }
});

/**
 * GET /cron/check-upcoming-loads?secret=...
 * Pensado para ser llamado 1 vez al día por un disparador externo (GitHub Actions).
 * Revisa el archivo maestro (Dropbox), genera y envía por correo el BOL de cualquier
 * embarque que cargue en exactamente 7 días.
 *
 * Variables de entorno requeridas en Render:
 *   CRON_SECRET          - clave para que nadie más pueda llamar este endpoint
 *   DROPBOX_MASTER_URL   - link de descarga directa del archivo maestro (termina en dl=1)
 *   GMAIL_USER           - cuenta de Gmail que envía los correos
 *   GMAIL_APP_PASSWORD   - contraseña de aplicación de esa cuenta (no la contraseña normal)
 */
app.get('/cron/check-upcoming-loads', async (req, res) => {
  if (!process.env.CRON_SECRET || req.query.secret !== process.env.CRON_SECRET) {
    return res.status(401).json({ error: 'No autorizado.' });
  }
  try {
    const resumen = await checkUpcomingLoadsAndSend({
      obtenerDatos,
      gmailUser: process.env.GMAIL_USER,
    });
    console.log('[cron/check-upcoming-loads]', JSON.stringify(resumen));
    res.json(resumen);
  } catch (err) {
    console.error('[cron/check-upcoming-loads] ERROR:', err);
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /weekly/filtros?tipo=transportista
 * Devuelve la lista de valores disponibles (ej. transportistas con embarques activos)
 * para poblar el selector del formulario, leyendo el archivo maestro desde Drive.
 */
app.get('/weekly/filtros', async (req, res) => {
  let filePath;
  try {
    const tipo = req.query.tipo;
    if (!WEEKLY_TIPOS[tipo]) throw new Error(`Tipo de weekly desconocido: "${tipo}"`);

    filePath = await obtenerDatos();
    const filtros = await listarFiltrosDisponibles(tipo, filePath);
    res.json({
      filtros,
      formatoSalida: WEEKLY_TIPOS[tipo].formatoSalida,
      sinFiltro: !!WEEKLY_TIPOS[tipo].sinFiltro,
    });
  } catch (err) {
    console.error(err);
    res.status(400).json({ error: err.message });
  } finally {
    if (filePath) fs.unlink(filePath, () => {});
  }
});

/**
 * POST /generate/weekly
 * Body JSON: { tipo, filtroValor }
 * Genera la weekly correspondiente (Excel para transportista/agenteAduanal, imagen para
 * crew) leyendo el archivo maestro directo de Drive, y la devuelve para descargar.
 */
app.post('/generate/weekly', async (req, res) => {
  let filePath;
  try {
    const { tipo, filtroValor } = req.body;
    if (!WEEKLY_TIPOS[tipo]) throw new Error(`Tipo de weekly desconocido: "${tipo}"`);
    if (!filtroValor) throw new Error('Falta el valor a filtrar (transportista/broker/crew).');

    filePath = await obtenerDatos();

    if (WEEKLY_TIPOS[tipo].formatoSalida === 'imagen') {
      const { pngPath } = await generateWeeklyImage(tipo, filtroValor, filePath);
      return res.download(pngPath);
    }
    const { outPath } = await generateWeekly(tipo, filtroValor, filePath);
    return res.download(outPath);
  } catch (err) {
    console.error(err);
    return res.status(400).json({ error: err.message });
  } finally {
    if (filePath) fs.unlink(filePath, () => {});
  }
});

/**
 * Moving Timeline (public/timeline.html): lista de clientes activos y los datos de uno.
 * Solo lectura, y solo proyectos de las categorías activas.
 */
app.get('/timeline/clientes', async (req, res) => {
  try {
    res.json({ clientes: await listarClientes() });
  } catch (err) {
    console.error(err);
    res.status(502).json({ error: err.message });
  }
});

app.get('/timeline/cliente/:id', async (req, res) => {
  try {
    const datos = await datosDelCliente(req.params.id);
    if (!datos) return res.status(404).json({ error: 'Ese cliente no está entre los clientes activos.' });
    return res.json(datos);
  } catch (err) {
    console.error(err);
    return res.status(502).json({ error: err.message });
  }
});

/**
 * GET /cambios?desde=AAAA-MM-DD[&format=xlsx]
 * Lo que se capturó o cambió en Teamwork desde esa fecha (por defecto, el último lunes).
 */
app.get('/cambios', async (req, res) => {
  let filePath;
  try {
    const desde = req.query.desde || lunesDeLaSemana();
    filePath = await obtenerDatos();
    if (req.query.format === 'xlsx') return res.download((await generateCambios(filePath, desde)).outPath);
    return res.json({ desde, cambios: await leerCambios(filePath, desde) });
  } catch (err) {
    console.error(err);
    return res.status(400).json({ error: err.message });
  } finally {
    if (filePath) fs.unlink(filePath, () => {});
  }
});

/**
 * GET /cron/send-weeklies?secret=...
 * Pensado para correr 1 vez cada lunes. Genera TODAS las weeklies (todos los
 * transportistas, brokers y crews con embarques activos) y se las manda a Laura en un
 * solo correo, para que ella las reenvíe a cada quien.
 */
// Candado simple: evita que dos generaciones corran al mismo tiempo (dos clics del link
// de prueba, un doble disparo del cron, etc.). Sin esto, ambas corridas escriben archivos
// con el mismo nombre en /app/output y se pisan entre sí — eso causaba los "No such file
// or directory" intermitentes en los weeklies de crew.
let weekliesEnProceso = false;

app.get('/cron/send-weeklies', async (req, res) => {
  if (!process.env.CRON_SECRET || req.query.secret !== process.env.CRON_SECRET) {
    return res.status(401).json({ error: 'No autorizado.' });
  }

  if (weekliesEnProceso) {
    return res.status(409).json({
      error: 'Ya hay una generación de weeklies en curso. Espera a que termine (revisa los Logs) antes de disparar otra.',
    });
  }

  // Responde de inmediato: generar todas las weeklies (varios transportistas + brokers +
  // ~10 crews en imagen) tarda varios minutos, y Render corta la conexión HTTP antes de que
  // termine si se espera aquí. El trabajo real sigue en segundo plano después de responder.
  res.json({ iniciado: true, mensaje: 'Generación en curso, llegará un correo cuando termine.' });
  weekliesEnProceso = true;
  generarYEnviarTodasLasWeeklies()
    .catch((err) => {
      console.error('[cron/send-weeklies] ERROR de fondo:', err);
    })
    .finally(() => {
      weekliesEnProceso = false;
    });
});

async function generarYEnviarTodasLasWeeklies() {
  console.log('[cron/send-weeklies] Arrancando...');
  let filePath;
  try {
    filePath = await obtenerDatos();
    console.log('[cron/send-weeklies] Datos leídos de', nombreFuente(), '->', filePath);

    const adjuntos = [];
    const resumen = { generadas: [], errores: [] };

    for (const tipo of Object.keys(WEEKLY_TIPOS)) {
      const filtros = await listarFiltrosDisponibles(tipo, filePath);
      console.log(`[cron/send-weeklies] ${tipo}: ${filtros.length} opciones ->`, filtros.join(', '));
      for (const filtroValor of filtros) {
        try {
          if (WEEKLY_TIPOS[tipo].formatoSalida === 'imagen') {
            const { pngPath } = await generateWeeklyImage(tipo, filtroValor, filePath);
            adjuntos.push({ filename: path.basename(pngPath), path: pngPath });
          } else {
            const { outPath } = await generateWeekly(tipo, filtroValor, filePath);
            adjuntos.push({ filename: path.basename(outPath), path: outPath });
          }
          resumen.generadas.push(`${tipo}: ${filtroValor}`);
          console.log(`[cron/send-weeklies] OK ${tipo}: ${filtroValor} (${resumen.generadas.length} generadas hasta ahora)`);
        } catch (err) {
          resumen.errores.push(`${tipo}: ${filtroValor} -> ${err.message}`);
          console.error(`[cron/send-weeklies] FALLÓ ${tipo}: ${filtroValor} ->`, err.message);
        }
      }
    }

    // Cambios desde el lunes anterior. Si falla, las weeklies salen de todos modos.
    let textoCambios = '';
    if (nombreFuente() === 'Teamwork') {
      try {
        const r = await generateCambios(filePath, lunesDeLaSemana(1));
        adjuntos.push({ filename: path.basename(r.outPath), path: r.outPath });
        textoCambios = `\n\nCambios en Teamwork desde el ${r.desde}: ${r.total} (ver el archivo adjunto).`;
      } catch (err) {
        resumen.errores.push(`cambios -> ${err.message}`);
      }
    }

    console.log('[cron/send-weeklies] Generación terminada, armando correo con', adjuntos.length, 'adjuntos...');
    // WEEKLIES_RECIPIENTS: lista de correos separados por coma. Si no está configurada,
    // cae de vuelta a GMAIL_USER (comportamiento anterior) para no romper nada.
    const destinatarios = process.env.WEEKLIES_RECIPIENTS
      ? process.env.WEEKLIES_RECIPIENTS.split(',').map((c) => c.trim()).filter(Boolean)
      : [process.env.GMAIL_USER];
    await enviarCorreo({
      apiKey: process.env.RESEND_API_KEY,
      from: 'onboarding@resend.dev',
      to: destinatarios,
      subject: `Weeklies del ${new Date().toLocaleDateString('en-US')} — listas para reenviar`,
      text: `Se generaron ${resumen.generadas.length} weeklies:\n\n${resumen.generadas.join('\n')}${textoCambios}` +
        (resumen.errores.length ? `\n\nCon errores:\n${resumen.errores.join('\n')}` : ''),
      attachments: adjuntos,
    });

    console.log('[cron/send-weeklies] Correo enviado. Resumen:', JSON.stringify(resumen));
  } catch (err) {
    console.error('[cron/send-weeklies] ERROR:', err);
    throw err;
  } finally {
    if (filePath) fs.unlink(filePath, () => {});
  }
}

// Por si algo se cae de forma silenciosa fuera de los try/catch de arriba (ej. dentro de
// una promesa que no se esperó bien) — sin esto, un error así no deja NINGÚN rastro en logs.
process.on('unhandledRejection', (err) => {
  console.error('[unhandledRejection]', err);
});
process.on('uncaughtException', (err) => {
  console.error('[uncaughtException]', err);
});

function normalizeShipmentPayload(body) {
  // El body llega como JSON desde el formulario; 'fecha' viaja como string ISO.
  if (!body.fecha) throw new Error('Falta el campo "fecha"');
  return { ...body, fecha: new Date(body.fecha) };
}

/**
 * Convierte un .xlsx a .pdf usando LibreOffice headless (instalado en la imagen Docker).
 */
function convertToPDF(xlsxPath) {
  return new Promise((resolve, reject) => {
    execFile(
      'soffice',
      ['--headless', '--convert-to', 'pdf', '--outdir', OUTPUT_DIR, xlsxPath],
      (error, stdout, stderr) => {
        if (error) return reject(new Error(`Fallo la conversión a PDF: ${stderr || error.message}`));
        const pdfPath = xlsxPath.replace(/\.xlsx$/, '.pdf').replace(path.dirname(xlsxPath), OUTPUT_DIR);
        resolve(pdfPath);
      }
    );
  });
}

/**
 * POST /additional-costs/parse (multipart, campo "contrato")
 * Lee el contrato PDF y devuelve los datos extraídos, para que Laura los confirme con un
 * vistazo ANTES de generar el documento final (el parser depende de que el contrato
 * mantenga la redacción de la plantilla — si cambia, puede fallar en algún campo).
 */
app.post('/additional-costs/parse', upload.single('contrato'), async (req, res) => {
  try {
    if (!req.file) throw new Error('No se recibió ningún contrato.');
    const datos = await parsearContrato(req.file.path);
    res.json({ datos });
  } catch (err) {
    console.error(err);
    res.status(400).json({ error: err.message });
  } finally {
    if (req.file) fs.unlink(req.file.path, () => {});
  }
});

/**
 * POST /additional-costs/generate (multipart, campo "contrato")
 * Genera "Understanding Additional Costs for Larger Shipments" a partir del contrato.
 * Por ahora solo soporta Southbound (origen EE.UU. → destino México) en 26/28/53 ft.
 */
app.post('/additional-costs/generate', upload.single('contrato'), async (req, res) => {
  try {
    if (!req.file) throw new Error('No se recibió ningún contrato.');
    const { pdfPath } = await generateAdditionalCostsPDF(req.file.path);
    res.download(pdfPath);
  } catch (err) {
    console.error(err);
    res.status(400).json({ error: err.message });
  } finally {
    if (req.file) fs.unlink(req.file.path, () => {});
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`BMM Docs escuchando en puerto ${PORT}`));
