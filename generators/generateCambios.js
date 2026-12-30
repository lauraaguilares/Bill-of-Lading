/**
 * generateCambios.js
 * Reporte interno de lo que se capturó o cambió en Teamwork desde una fecha. Sale de la hoja
 * "CAMBIOS" que arma teamworkSource.js.
 */
const ExcelJS = require('exceljs');
const path = require('path');
const { WEEKLY_TIPOS } = require('../config/weeklyConfig');
const { CLIENTE_NUEVO } = require('../config/teamworkConfig');
const { leerPasteHere, normalizar, EXCLUSIONES_POR_TIPO } = require('./generateWeekly');

const OUTPUT_DIR = path.join(__dirname, '..', 'output');
const ZONA = 'America/Mexico_City';

/** Lunes de esta semana en hora de México, "AAAA-MM-DD". atras = cuántas semanas antes. */
function lunesDeLaSemana(atras = 0, ahora = new Date()) {
  const d = new Date(`${ahora.toLocaleDateString('en-CA', { timeZone: ZONA })}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) - 7 * atras);
  return d.toISOString().slice(0, 10);
}

/** A quién le llega ese dato en su weekly (transportista, broker y crew del cliente). */
function aQuienAvisar(fila, columna) {
  const nombres = ['transportista', 'agenteAduanal', 'crew']
    .filter((t) => columna === CLIENTE_NUEVO || WEEKLY_TIPOS[t].columnas.some((c) => c.col === columna))
    .map((t) => {
      const nombre = String(fila?.[WEEKLY_TIPOS[t].filtroColumna] || '').trim();
      return (EXCLUSIONES_POR_TIPO[t] || []).some((x) => normalizar(nombre).includes(x)) ? '' : nombre;
    });
  return [...new Set(nombres.filter(Boolean))].join(', ');
}

async function leerCambios(filePath, desde) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(desde) || Number.isNaN(Date.parse(desde))) throw new Error('La fecha no es válida.');
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(filePath);
  const ws = workbook.getWorksheet('CAMBIOS');
  if (!ws) throw new Error('Los cambios solo están disponibles cuando los datos vienen de Teamwork.');

  const filas = new Map((await leerPasteHere(filePath)).map((f) => [String(f.CLIENT), f]));
  const inicio = Date.parse(`${desde}T00:00:00-06:00`); // México ya no cambia de horario
  const cambios = [];
  ws.eachRow((row, n) => {
    if (n === 1) return;
    const [, cliente, columna, valor, cuando, quien] = row.values;
    if (Date.parse(cuando) < inicio) return;
    const fila = filas.get(cliente);
    cambios.push({
      cliente,
      pma: fila?.PMA || '',
      columna: String(columna).replace(/^X /, ''),
      valor: String(valor || ''),
      orden: cuando,
      cuando: new Date(cuando).toLocaleString('en-US', { timeZone: ZONA, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }),
      quien: quien || '',
      avisar: aQuienAvisar(fila, columna),
    });
  });
  const nuevos = new Set(cambios.filter((c) => c.columna === CLIENTE_NUEVO).map((c) => c.cliente));
  return cambios
    .map((c) => ({ ...c, nuevo: nuevos.has(c.cliente) }))
    .sort((a, b) => a.cliente.localeCompare(b.cliente) || a.orden.localeCompare(b.orden));
}

async function generateCambios(filePath, desde) {
  const cambios = await leerCambios(filePath, desde);
  const workbook = new ExcelJS.Workbook();
  const ws = workbook.addWorksheet('Cambios', { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = [
    { header: 'Cliente', key: 'cliente', width: 26 },
    { header: 'PMA', key: 'pma', width: 18 },
    { header: 'Dato', key: 'columna', width: 32 },
    { header: 'Valor nuevo', key: 'valor', width: 46 },
    { header: 'Cuándo', key: 'cuando', width: 18 },
    { header: 'Quién', key: 'quien', width: 18 },
    { header: 'Avisar a', key: 'avisar', width: 30 },
  ];
  cambios.forEach((c) => ws.addRow(c));
  if (!cambios.length) ws.addRow({ cliente: `Sin cambios desde ${desde}` });
  ws.eachRow((row, n) => row.eachCell((cell) => {
    cell.alignment = { wrapText: true, vertical: 'top' };
    if (n === 1) {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2F5496' } };
    }
  }));
  ws.autoFilter = { from: 'A1', to: 'G1' };
  const outPath = path.join(OUTPUT_DIR, `Cambios_desde_${desde}.xlsx`);
  await workbook.xlsx.writeFile(outPath);
  return { outPath, desde, total: cambios.length };
}

module.exports = { leerCambios, generateCambios, lunesDeLaSemana };
