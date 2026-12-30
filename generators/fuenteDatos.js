/**
 * fuenteDatos.js
 * Decide de dónde salen los datos: Teamwork si está configurado; si no, el archivo de Drive.
 * Para volver a Drive sin tocar código: FUENTE_DATOS=drive en Render.
 * Si Teamwork falla se avisa con un error; NO se usa Drive en silencio, porque el archivo
 * podría tener datos viejos y nadie se daría cuenta.
 */
const { descargarArchivoMaestro } = require('./checkUpcomingLoads');
const { descargarDesdeTeamwork } = require('./teamworkSource');
const { listClientsFromSource } = require('./readShipmentFromSource');

function nombreFuente() {
  if (String(process.env.FUENTE_DATOS || '').trim().toLowerCase() === 'drive') return 'Drive';
  return process.env.TEAMWORK_API_KEY && process.env.TEAMWORK_SITE ? 'Teamwork' : 'Drive';
}

/** Devuelve la ruta de un .xlsx temporal con la hoja "PASTE HERE". Quien lo pide lo borra. */
async function obtenerDatos() {
  if (nombreFuente() === 'Teamwork') return descargarDesdeTeamwork();
  if (!process.env.DROPBOX_MASTER_URL) throw new Error('No hay una fuente de datos configurada en el servidor (Teamwork o Drive).');
  return descargarArchivoMaestro(process.env.DROPBOX_MASTER_URL);
}

/**
 * Confirma que la fila siga siendo la del cliente elegido. Los datos se vuelven a leer al
 * generar, y si alguien agregó o quitó un cliente mientras tanto, las filas se recorren:
 * sin esto saldría el documento de otra persona.
 */
async function confirmarFila(filePath, fila, cliente) {
  if (!cliente) return fila;
  const iguales = (await listClientsFromSource(filePath)).filter((c) => c.clientName === cliente);
  if (iguales.some((c) => c.row === fila)) return fila;
  if (iguales.length === 1) return iguales[0].row;
  throw new Error('La lista de clientes cambió. Recarga la página y vuelve a elegir el cliente.');
}

module.exports = { nombreFuente, obtenerDatos, confirmarFila };
