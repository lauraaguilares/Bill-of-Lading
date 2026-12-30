/**
 * teamworkSource.js
 * Lee los clientes activos directo de Teamwork y arma un .xlsx temporal con la misma hoja
 * "PASTE HERE" del archivo maestro. Así el BOL y las weeklies usan exactamente el mismo
 * código de siempre, sin importar de dónde vengan los datos. SOLO LEE: nunca escribe en Teamwork.
 *
 * Variables de entorno en Render:
 *   TEAMWORK_API_KEY - clave de un usuario de Teamwork
 *   TEAMWORK_SITE    - https://bestmexicomovers.eu.teamwork.com
 */
const ExcelJS = require('exceljs');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { CATEGORIAS, COLUMNAS, CLIENTE_NUEVO } = require('../config/teamworkConfig');

const TEMP_DIR = path.join(__dirname, '..', 'uploads');
const DIAS_DE_CAMBIOS = 60; // cuántos días atrás se guardan los cambios
const EN_PARALELO = 5; // para no pasar el límite de solicitudes por minuto de Teamwork
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

function sitio() {
  let url;
  try {
    url = new URL(String(process.env.TEAMWORK_SITE || '').trim());
  } catch {
    throw new Error('TEAMWORK_SITE no es una dirección válida. Debe ser como https://tuempresa.eu.teamwork.com');
  }
  if (url.protocol !== 'https:' && url.hostname !== 'localhost') throw new Error('TEAMWORK_SITE debe empezar con https://');
  return url.origin;
}

async function pedir(ruta, params = {}, intento = 1) {
  const url = `${sitio()}/projects/api/v3/${ruta}?${new URLSearchParams(params)}`;
  const reintentar = async (ms) => {
    await esperar(ms);
    return pedir(ruta, params, intento + 1);
  };
  let res;
  try {
    res = await fetch(url, {
      headers: {
        Authorization: `Basic ${Buffer.from(`${process.env.TEAMWORK_API_KEY.trim()}:x`).toString('base64')}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(30000),
    });
  } catch (err) {
    if (intento < 3) return reintentar(2000);
    throw new Error(`No se pudo conectar con Teamwork: ${err.message}`);
  }
  if ((res.status === 429 || res.status >= 500) && intento < 3) {
    return reintentar(Math.min(Number(res.headers.get('retry-after')) || 3 * intento, 30) * 1000);
  }
  if (res.status === 401 || res.status === 403) {
    throw new Error('Teamwork no aceptó la clave. Revisa TEAMWORK_API_KEY y TEAMWORK_SITE en Render.');
  }
  if (!res.ok) throw new Error(`Teamwork respondió con un error (HTTP ${res.status}).`);
  return res.json();
}

async function pedirTodo(ruta, lista, params = {}) {
  const todo = [];
  for (let page = 1; page <= 50; page += 1) {
    const r = await pedir(ruta, { ...params, page, pageSize: 200 });
    todo.push(...(r[lista] || []));
    if (!r.meta?.page?.hasMore) break;
  }
  return todo;
}

/** "2027-01-26" o "2027-01-26T00:00:00Z" -> "01/26/2027" */
function formatoFecha(valor) {
  const m = String(valor).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[2]}/${m[3]}/${m[1]}` : String(valor);
}

/** Proyectos de las categorías activas (ver config/teamworkConfig.js). */
async function proyectosActivos() {
  const ids = Object.keys(CATEGORIAS);
  const respuesta = await pedirTodo('projects.json', 'projects', { projectCategoryIds: ids.join(','), projectStatuses: 'active' });
  // Se vuelve a filtrar aquí: si Teamwork ignorara el filtro, entrarían cientos de clientes viejos.
  const proyectos = respuesta.filter((p) => ids.includes(String(p.category?.id)));
  if (!proyectos.length) throw new Error('Teamwork no devolvió ningún cliente activo. Revisa que el usuario de la clave tenga acceso a los proyectos.');
  return proyectos;
}

/**
 * Devuelve { filas, cambios }.
 *   filas: { columna: valor } por cliente, en orden alfabético.
 *   cambios: { cliente, columna, valor, cuando, quien } de los últimos DIAS_DE_CAMBIOS días.
 * Teamwork guarda cuándo se capturó cada valor y quién lo hizo, pero NO el valor anterior,
 * y no guarda fecha para tags, categoría ni dueño: esos cambios no aparecen aquí.
 */
async function leerClientesDeTeamwork() {
  const [proyectos, tags] = await Promise.all([
    proyectosActivos(),
    pedirTodo('tags.json', 'tags', { itemType: 'PROJECT' }),
  ]);

  const nombreTag = new Map(tags.map((t) => [t.id, t.name]));
  const personas = new Map(); // guarda la promesa, para pedir a cada persona una sola vez
  const nombreDe = (id) => {
    if (!id) return Promise.resolve('');
    if (!personas.has(id)) {
      personas.set(id, pedir(`people/${id}.json`).then(({ person }) => `${person.firstName} ${person.lastName}`.trim()));
    }
    return personas.get(id);
  };
  // Quien hizo un cambio puede ya no existir en Teamwork: eso no debe tirar toda la lectura.
  const autor = (id) => nombreDe(id).catch(() => '');
  const limite = new Date(Date.now() - DIAS_DE_CAMBIOS * 86400000).toISOString();
  const cambios = [];

  const filas = new Array(proyectos.length);
  let siguiente = 0;
  const trabajador = async () => {
    while (siguiente < proyectos.length) {
      const i = siguiente;
      siguiente += 1;
      const p = proyectos[i];
      const valores = await pedirTodo(`projects/${p.id}/customfields.json`, 'customfieldProjects');
      const campo = new Map(valores.map((v) => [v.customfieldId ?? v.customfield?.id, v.value]));
      const captura = new Map(valores.map((v) => [v.customfieldId ?? v.customfield?.id, v]));
      const proyecto = {
        nombre: String(p.name).trim(),
        // Un tag que no se encuentra podría ser "Northbound" y cambiar todo el BOL: mejor fallar.
        tags: (p.tags || []).map((t) => {
          if (!nombreTag.has(t.id)) throw new Error(`No se pudo leer un tag de ${p.name} en Teamwork.`);
          return nombreTag.get(t.id);
        }).join(', '),
        pma: await nombreDe(p.projectOwner?.id),
        categoria: CATEGORIAS[p.category.id],
      };
      filas[i] = Object.fromEntries(COLUMNAS.map((c) => {
        const v = c.de ? proyecto[c.de] : campo.get(c.campo);
        if (v === null || v === undefined || v === '') return [c.col, null];
        return [c.col, c.fecha ? formatoFecha(v) : String(v)];
      }));

      const cliente = proyecto.nombre;
      const creado = String(p.createdAt || '');
      if (creado > limite) cambios.push({ cliente, columna: CLIENTE_NUEVO, valor: '', cuando: creado, quien: await autor(p.createdBy) });
      for (const c of COLUMNAS) {
        const v = captura.get(c.campo);
        const cuando = String(v?.updatedAt || v?.createdAt || '');
        // Un campo vacío desde que se creó el proyecto no es un cambio; vaciarlo después sí.
        const vacioDeOrigen = v && !v.value && creado && Date.parse(cuando) - Date.parse(creado) < 3600000;
        if (c.campo && cuando > limite && !vacioDeOrigen) {
          cambios.push({ cliente, columna: c.col, valor: filas[i][c.col] || '(vacío)', cuando, quien: await autor(v.updatedBy || v.createdBy) });
        }
      }
    }
  };
  await Promise.all(Array.from({ length: EN_PARALELO }, trabajador));
  return { filas: filas.sort((a, b) => a.CLIENT.localeCompare(b.CLIENT)), cambios };
}

// Un minuto de memoria: cambiar de pestaña o generar justo después de elegir no repite unas 25
// solicitudes a Teamwork (que limita cuántas acepta por minuto). Los errores no se guardan.
const MEMORIA_MS = 60000;
let memoria = null;
function leerConMemoria() {
  if (!memoria || Date.now() - memoria.desde > MEMORIA_MS) {
    const esta = { desde: Date.now(), datos: leerClientesDeTeamwork() };
    memoria = esta;
    esta.datos.catch(() => {
      if (memoria === esta) memoria = null;
    });
  }
  return memoria.datos;
}

/** Escribe las hojas "PASTE HERE" y "CAMBIOS" en un .xlsx temporal y devuelve su ruta. */
async function descargarDesdeTeamwork() {
  const { filas, cambios } = await leerConMemoria();
  const workbook = new ExcelJS.Workbook();
  const ws = workbook.addWorksheet('PASTE HERE');
  ws.addRow(COLUMNAS.map((c) => c.col));
  filas.forEach((f) => ws.addRow(COLUMNAS.map((c) => f[c.col])));
  const hoja = workbook.addWorksheet('CAMBIOS');
  hoja.addRow(['cliente', 'columna', 'valor', 'cuando', 'quien']);
  cambios.forEach((c) => hoja.addRow([c.cliente, c.columna, c.valor, c.cuando, c.quien]));
  if (!fs.existsSync(TEMP_DIR)) fs.mkdirSync(TEMP_DIR, { recursive: true });
  const filePath = path.join(TEMP_DIR, `teamwork-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.xlsx`);
  await workbook.xlsx.writeFile(filePath);
  console.log(`[teamworkSource] ${filas.length} clientes leídos de Teamwork`);
  return filePath;
}

module.exports = { pedir, pedirTodo, proyectosActivos, descargarDesdeTeamwork, leerClientesDeTeamwork, formatoFecha };
