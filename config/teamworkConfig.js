/**
 * teamworkConfig.js
 * De dónde sale cada dato en Teamwork. Los números son los ID de los campos del proyecto:
 * no cambian aunque se renombre el campo. Mapeo confirmado con Laura (dic 2026).
 */

// Categorías de proyecto que cuentan como clientes activos.
const CATEGORIAS = {
  30793: 'First Payment Pending',
  31507: 'Paid with Set Up pending',
  31374: 'Clients in Process',
  31493: 'In Storage',
  31376: 'On hold',
};

/**
 * Columnas con el mismo nombre y en el MISMO ORDEN que la hoja "PASTE HERE" del archivo
 * maestro: readShipmentFromSource.js las busca por letra (A, B, C...), así que no se deben
 * reordenar ni quitar. Las nuevas van al final.
 *   campo: ID del campo de Teamwork · fecha: true = se convierte a MM/DD/YYYY
 *   de: dato del proyecto en sí (nombre, tags, dueño, categoría)
 */
const COLUMNAS = [
  { col: 'CLIENT', de: 'nombre' },
  { col: 'TAGS', de: 'tags' },
  { col: 'PMA', de: 'pma' },
  { col: "Client's Phone", campo: 10456 },
  { col: 'NOB Transportation Company', campo: 10548 },
  { col: 'NOB Truck Type', campo: 10541 },
  { col: 'Order Number', campo: 10557 },
  { col: 'Trailer Number', campo: 10558 },
  { col: 'NOB Address', campo: 10574 }, // "For Truck", nunca la de Customs
  { col: 'X NOB Day for Truck to Arrive', campo: 10563, fecha: true },
  { col: 'NOB Time', campo: 10566 },
  { col: 'NOB Notes for Transportation Company', campo: 10668 },
  { col: 'NOB Crew', campo: 10552 },
  { col: 'Weight', campo: 11302 },
  { col: 'NOB Contracted Linear Feet', campo: 10570 },
  { col: 'NOB Used Linear feet', campo: 10748 },
  { col: 'Size of the Shipment', campo: 10550 },
  { col: 'SOB Contracted Truck Type (Internal Use Only)', campo: 10542 },
  { col: 'SOB Truck Type', campo: 10551 },
  { col: 'Crates', campo: 10569 },
  { col: 'Customs Broker', campo: 10540 },
  { col: 'X CUSTOMS Day for Truck to Arrive', campo: 10564, fecha: true },
  { col: 'CUSTOMS Time', campo: 10648 },
  { col: 'Visa / Menaje / Immigration Status', campo: 10549 },
  { col: 'CUSTOMS Notes', campo: 10667 },
  { col: 'X SOB Day for Truck to Arrive', campo: 10565, fecha: true },
  { col: 'X SOB Earliest Day to Receive Shipment', campo: 10883 },
  { col: 'X SOB Latest Day to Receive Shipment', campo: 10884 },
  { col: 'SOB Address', campo: 10575 }, // "For Truck", nunca la de Customs
  { col: 'SOB Contact for Driver', campo: 10567 },
  { col: 'SOB Meeting Point', campo: 10685 },
  { col: 'SOB (Un)Loading Plan', campo: 10649 },
  { col: 'SOB Shuttle', campo: 10568 },
  { col: 'SOB Notes for Crew', campo: 10684 },
  { col: 'SOB Crew', campo: 10556 },
  { col: 'Insurance', campo: 10553 },
  { col: 'Valuation', campo: 10650 },
  { col: 'Moving With', campo: 10555 },
  { col: 'NOB PMA On Site', campo: 10879 },
  { col: 'SOB PMA On Site', campo: 10880 },
  { col: 'Category', de: 'categoria' },
];

const CLIENTE_NUEVO = 'CLIENTE NUEVO'; // así se anota un proyecto recién creado en los cambios

module.exports = { CATEGORIAS, COLUMNAS, CLIENTE_NUEVO };
