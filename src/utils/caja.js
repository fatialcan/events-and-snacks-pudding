// Funciones compartidas de la CAJA de cada cajero (sprint 4).
// Las usan: cajaController (abrir caja, entradas y salidas), comandasController (cobrar)
// y, en los siguientes pasos, el corte del dia y la consulta del administrador.
//
// DINERO EN CENTAVOS: igual que en comandasController, todas las sumas se hacen con enteros
// (centavos) para evitar errores de redondeo de JavaScript (0.1 + 0.2 no es 0.3).

const aCentavos = (valor) => Math.round(Number(valor) * 100)

// Lee un monto capturado en un formulario ("150", "150.5", "150.50").
// Devuelve los CENTAVOS (entero) o null si no es valido.
// Reglas: maximo 2 decimales, tope de $999,999.99 y mayor a cero (salvo permitirCero = true,
// para el fondo inicial y el efectivo contado, que si pueden ser $0).
function leerMonto(valor, permitirCero = false) {
  const texto = String(valor == null ? '' : valor).trim()
  if (!/^\d+(\.\d{1,2})?$/.test(texto)) return null
  const centavos = aCentavos(texto)
  if (centavos > 99999999) return null
  if (centavos === 0 && !permitirCero) return null
  return centavos
}

// Busca la sesion de caja ABIERTA de un cajero (closed_at IS NULL). Devuelve su id o null.
// 'cx' puede ser el pool (db) o una conexion con transaccion abierta.
// Con bloquear = true agrega FOR UPDATE: nadie mas puede tocar esa fila hasta el commit.
// Se usa dentro de transacciones para que cobrar, registrar un movimiento y hacer el
// corte no se pisen entre si.
async function sesionAbierta(cx, userId, bloquear = false) {
  const [filas] = await cx.query(
    `SELECT id FROM cash_sessions
      WHERE user_id = ? AND closed_at IS NULL
      ORDER BY id DESC LIMIT 1 ${bloquear ? 'FOR UPDATE' : ''}`,
    [userId]
  )
  return filas.length ? filas[0].id : null
}

// LA formula del efectivo en caja. La usan resumenSesion (una sesion) y listarCortes (muchas),
// para que el saldo se calcule igual en todas las pantallas.
function calcularSaldo(r) {
  return r.fondo + r.cobros - r.devoluciones + r.entradas - r.salidas
}

// Cuentas de una sesion de caja. Todo en centavos.
//   saldo = fondo + cobros en efectivo - devoluciones en efectivo + entradas - salidas
// Solo el EFECTIVO mueve el cajon: lo cobrado con tarjeta o transferencia no se suma al saldo
// (ese dinero no esta en la caja). Por eso se filtra method = 'efectivo'.
async function resumenSesion(cx, sesionId) {
  const [filas] = await cx.query(
    `SELECT cs.opening_amount AS fondo,
            COALESCE((SELECT SUM(p.amount) FROM payments p
                       WHERE p.cash_session_id = cs.id AND p.method = 'efectivo' AND p.kind = 'cobro'), 0) AS cobros,
            COALESCE((SELECT SUM(p.amount) FROM payments p
                       WHERE p.cash_session_id = cs.id AND p.method = 'efectivo' AND p.kind = 'devolucion'), 0) AS devoluciones,
            COALESCE((SELECT SUM(m.amount) FROM cash_movements m
                       WHERE m.cash_session_id = cs.id AND m.type = 'entrada'), 0) AS entradas,
            COALESCE((SELECT SUM(m.amount) FROM cash_movements m
                       WHERE m.cash_session_id = cs.id AND m.type = 'salida'), 0) AS salidas
       FROM cash_sessions cs
      WHERE cs.id = ?`,
    [sesionId]
  )
  const f = filas[0]
  const resumen = {
    fondo: aCentavos(f.fondo),
    cobros: aCentavos(f.cobros),
    devoluciones: aCentavos(f.devoluciones),
    entradas: aCentavos(f.entradas),
    salidas: aCentavos(f.salidas)
  }
  resumen.saldo = calcularSaldo(resumen)
  return resumen
}


// Lo COBRADO en la sesion por forma de pago (efectivo, tarjeta, transferencia), en centavos.
// Es informativo: solo el efectivo mueve el cajon, pero el cajero y el administrador
// necesitan ver cuanto se vendio con cada forma de pago.
async function ventasPorMetodo(cx, sesionId) {
  const [filas] = await cx.query(
    `SELECT method, SUM(amount) AS total
       FROM payments
      WHERE cash_session_id = ? AND kind = 'cobro'
      GROUP BY method`,
    [sesionId]
  )
  const ventas = { efectivo: 0, tarjeta: 0, transferencia: 0 }
  filas.forEach((f) => { ventas[f.method] = aCentavos(f.total) })
  return ventas
}

// Todo lo que lleva el CORTE DEL DIA de una sesion (en centavos):
//   caja           -> fondo, cobros/devoluciones en efectivo, entradas, salidas y saldo (efectivo esperado)
//   cobros         -> por area y forma de pago, con totales
//   devoluciones   -> cuantas y cuanto dinero salio por devoluciones (cualquier forma de pago)
//   cancelaciones  -> comandas cobradas en esta sesion que luego se cancelaron
// El AREA no es una columna de payments: se deduce de cual columna esta llena
// (order_id = comida rapida, rental_id = brincolines, event_id = espacios).
const AREAS = ['comida_rapida', 'brincolines', 'espacios']
const METODOS = ['efectivo', 'tarjeta', 'transferencia']

async function detalleCorte(cx, sesionId) {
  const caja = await resumenSesion(cx, sesionId)

  const [pagos] = await cx.query(
    `SELECT CASE WHEN p.order_id IS NOT NULL THEN 'comida_rapida'
                 WHEN p.rental_id IS NOT NULL THEN 'brincolines'
                 ELSE 'espacios' END AS area,
            p.kind, p.method, COUNT(*) AS n, SUM(p.amount) AS total
       FROM payments p
      WHERE p.cash_session_id = ?
      GROUP BY area, p.kind, p.method`,
    [sesionId]
  )

  // Se arma la tabla area x metodo con ceros, para que la vista siempre tenga las 3 columnas
  const cobros = { areas: {}, metodos: { efectivo: 0, tarjeta: 0, transferencia: 0 }, total: 0 }
  AREAS.forEach((a) => { cobros.areas[a] = { efectivo: 0, tarjeta: 0, transferencia: 0, total: 0 } })
  const devoluciones = { n: 0, total: 0 }

  pagos.forEach((p) => {
    const centavos = aCentavos(p.total)
    if (p.kind === 'cobro') {
      cobros.areas[p.area][p.method] += centavos
      cobros.areas[p.area].total += centavos
      cobros.metodos[p.method] += centavos
      cobros.total += centavos
    } else {
      devoluciones.n += Number(p.n)
      devoluciones.total += centavos
    }
  })

  const [[canc]] = await cx.query(
    `SELECT COUNT(DISTINCT o.id) AS n, COALESCE(SUM(p.amount), 0) AS total
       FROM payments p
       JOIN orders o ON o.id = p.order_id
      WHERE p.cash_session_id = ? AND p.kind = 'cobro' AND o.status = 'cancelada'`,
    [sesionId]
  )
  const cancelaciones = { n: Number(canc.n), total: aCentavos(canc.total) }

  return { caja, cobros, devoluciones, cancelaciones }
}

// DETALLE de las devoluciones de una sesion: una fila por devolucion, con el area, el cliente,
// el motivo y quien la pidio y la autorizo (viene de la solicitud de aprobacion). Dinero en centavos.
async function listarDevoluciones(cx, sesionId) {
  const [filas] = await cx.query(
    `SELECT p.id, p.created_at, p.amount, p.method, p.concept, p.order_id, p.rental_id, p.event_id,
            CASE WHEN p.order_id IS NOT NULL THEN 'comida_rapida'
                 WHEN p.rental_id IS NOT NULL THEN 'brincolines'
                 ELSE 'espacios' END AS area,
            COALESCE(o.customer_name, cr.name, ce.name) AS cliente,
            ar.reason AS motivo, ar.type AS tipo_solicitud, ur.name AS solicito, ua.name AS autorizo
       FROM payments p
       LEFT JOIN approval_requests ar ON ar.id = p.approval_request_id
       LEFT JOIN users ur ON ur.id = ar.requested_by
       LEFT JOIN users ua ON ua.id = ar.reviewed_by
       LEFT JOIN orders o ON o.id = p.order_id
       LEFT JOIN bouncer_rentals br ON br.id = p.rental_id
       LEFT JOIN customers cr ON cr.id = br.customer_id
       LEFT JOIN events ev ON ev.id = p.event_id
       LEFT JOIN customers ce ON ce.id = ev.customer_id
      WHERE p.cash_session_id = ? AND p.kind = 'devolucion'
      ORDER BY p.id`,
    [sesionId]
  )
  return filas.map((f) => ({
    id: f.id,
    hora: f.created_at,
    area: f.area,
    concepto: f.concept,
    metodo: f.method,
    folio: f.order_id ? 'Comanda #' + f.order_id : f.rental_id ? 'Renta #' + f.rental_id : 'Evento #' + f.event_id,
    cliente: f.cliente || null,
    motivo: f.motivo || null,
    tipoSolicitud: f.tipo_solicitud || null, // por que se hizo la devolucion (cancelacion de renta, de evento...)
    solicito: f.solicito || null,
    autorizo: f.autorizo || null,
    monto: aCentavos(f.amount)
  }))
}

// DETALLE de las cancelaciones de una sesion: comandas COBRADAS en esta caja que luego se cancelaron.
// "cobrado" es lo que se cobro en ESTA sesion por esa comanda; el motivo sale de la solicitud aprobada.
async function listarCancelaciones(cx, sesionId) {
  const [filas] = await cx.query(
    `SELECT o.id, o.type, o.customer_name, o.table_number, o.cancelled_at,
            (SELECT SUM(p2.amount) FROM payments p2
              WHERE p2.order_id = o.id AND p2.cash_session_id = ? AND p2.kind = 'cobro') AS cobrado,
            MAX(ar.reason) AS motivo, MAX(ur.name) AS solicito, MAX(ua.name) AS autorizo
       FROM orders o
       LEFT JOIN approval_requests ar ON ar.order_id = o.id AND ar.status = 'aprobada'
            AND ar.type IN ('cancelacion_comanda', 'cancelacion_alimentos_evento')
       LEFT JOIN users ur ON ur.id = ar.requested_by
       LEFT JOIN users ua ON ua.id = ar.reviewed_by
      WHERE o.status = 'cancelada'
        AND EXISTS (SELECT 1 FROM payments p
                     WHERE p.order_id = o.id AND p.cash_session_id = ? AND p.kind = 'cobro')
      GROUP BY o.id, o.type, o.customer_name, o.table_number, o.cancelled_at
      ORDER BY o.id`,
    [sesionId, sesionId]
  )
  return filas.map((f) => ({
    id: f.id,
    hora: f.cancelled_at,
    folio: 'Comanda #' + f.id,
    tipo: f.type === 'aqui' ? 'Mesa ' + f.table_number : f.type === 'llevar' ? 'Para llevar' : 'Alimentos de evento',
    cliente: f.customer_name || null,
    motivo: f.motivo || null,
    solicito: f.solicito || null,
    autorizo: f.autorizo || null,
    monto: aCentavos(f.cobrado)
  }))
}

// Listado de cortes (cajas abiertas y cerradas) para el administrador (HU-18).
// filtros: { cajeroId, desde, hasta } -- todos opcionales. desde/hasta son fechas AAAA-MM-DD
// y se comparan contra el DIA DE APERTURA en hora de Mexico: la BD guarda UTC, y Mexico es
// UTC-6 todo el año (ya no hay horario de verano), por eso CONVERT_TZ con desfase fijo.
// Una sola consulta trae los totales de todas las cajas (en lugar de una consulta por caja).
async function listarCortes(cx, { cajeroId, desde, hasta, limite = 100 } = {}) {
  const condiciones = []
  const params = []
  const diaApertura = "DATE(CONVERT_TZ(cs.opened_at, '+00:00', '-06:00'))"
  if (cajeroId) { condiciones.push('cs.user_id = ?'); params.push(cajeroId) }
  if (desde) { condiciones.push(`${diaApertura} >= ?`); params.push(desde) }
  if (hasta) { condiciones.push(`${diaApertura} <= ?`); params.push(hasta) }

  const [filas] = await cx.query(
    `SELECT cs.id, cs.user_id, u.name AS cajero, cs.opened_at, cs.closed_at, cs.counted_cash,
            cs.opening_amount AS fondo,
            COALESCE((SELECT SUM(p.amount) FROM payments p
                       WHERE p.cash_session_id = cs.id AND p.method = 'efectivo' AND p.kind = 'cobro'), 0) AS cobros,
            COALESCE((SELECT SUM(p.amount) FROM payments p
                       WHERE p.cash_session_id = cs.id AND p.method = 'efectivo' AND p.kind = 'devolucion'), 0) AS devoluciones,
            COALESCE((SELECT SUM(m.amount) FROM cash_movements m
                       WHERE m.cash_session_id = cs.id AND m.type = 'entrada'), 0) AS entradas,
            COALESCE((SELECT SUM(m.amount) FROM cash_movements m
                       WHERE m.cash_session_id = cs.id AND m.type = 'salida'), 0) AS salidas,
            COALESCE((SELECT SUM(p.amount) FROM payments p
                       WHERE p.cash_session_id = cs.id AND p.kind = 'cobro'), 0) AS cobros_total
       FROM cash_sessions cs
       JOIN users u ON u.id = cs.user_id
      ${condiciones.length ? 'WHERE ' + condiciones.join(' AND ') : ''}
      ORDER BY cs.id DESC
      LIMIT ?`,
    [...params, limite]
  )

  return filas.map((f) => {
    const saldo = calcularSaldo({
      fondo: aCentavos(f.fondo), cobros: aCentavos(f.cobros), devoluciones: aCentavos(f.devoluciones),
      entradas: aCentavos(f.entradas), salidas: aCentavos(f.salidas)
    })
    return {
      id: f.id,
      cajero: f.cajero,
      abierta: f.opened_at,
      cerrada: f.closed_at,
      esperado: saldo,
      contado: f.counted_cash === null ? null : aCentavos(f.counted_cash),
      cobrosTotal: aCentavos(f.cobros_total)
    }
  })
}

module.exports = { aCentavos, leerMonto, sesionAbierta, resumenSesion, ventasPorMetodo, detalleCorte, listarDevoluciones, listarCancelaciones, listarCortes, AREAS, METODOS }