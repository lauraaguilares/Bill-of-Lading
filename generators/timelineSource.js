/**
 * timelineSource.js
 * Datos de Teamwork para el Moving Timeline. Solo lectura.
 */
const { pedir, pedirTodo, proyectosActivos } = require('./teamworkSource');
const { CONTACT_POOL } = require('../config/bolConfig');

async function listarClientes() {
  return (await proyectosActivos())
    .map((p) => ({ id: p.id, nombre: String(p.name).trim() }))
    .sort((a, b) => a.nombre.localeCompare(b.nombre));
}

/** Contacto del PMA que ve el cliente: el del equipo y, si no está ahí, el de Teamwork. */
async function contactoPMA(id) {
  if (!id) return null;
  const { person } = await pedir(`people/${id}.json`);
  const equipo = CONTACT_POOL[person.firstName];
  return {
    nombre: `${person.firstName} ${person.lastName}`.trim(),
    correo: equipo?.correo || person.email || '',
    telefono: equipo?.telefono || '',
  };
}

/** Devuelve los datos del cliente, o null si no es un cliente activo. */
async function datosDelCliente(id) {
  const proyecto = (await proyectosActivos()).find((p) => String(p.id) === String(id));
  if (!proyecto) return null;
  const base = `projects/${proyecto.id}`;
  const [valores, tareas, personas, hitos, pma] = await Promise.all([
    pedirTodo(`${base}/customfields.json`, 'customfieldProjects'),
    pedirTodo(`${base}/tasks.json`, 'tasks', { includeCompletedTasks: true, showCompletedLists: true }),
    pedirTodo(`${base}/people.json`, 'people'),
    pedirTodo(`${base}/milestones.json`, 'milestones', { includeCompleted: true }),
    contactoPMA(proyecto.projectOwner?.id).catch(() => null),
  ]);
  // Solo lo que usa la página: el resto de Teamwork no sale del servidor.
  return {
    proyecto: { id: proyecto.id, name: proyecto.name, tags: (proyecto.tags || []).map((t) => ({ id: t.id })) },
    valores: valores.map((v) => ({ customfieldId: v.customfieldId ?? v.customfield?.id, value: v.value })),
    tareas: tareas.map((t) => ({ name: String(t.name || ''), dueDate: t.dueDate, status: t.status })),
    personas: personas.map((p) => ({ firstName: p.firstName, lastName: p.lastName, title: p.title, type: p.type })),
    hitos: hitos.map((m) => ({ name: String(m.name || ''), deadline: m.deadline, completed: m.completed })),
    pma,
  };
}

module.exports = { listarClientes, datosDelCliente };
