// Cuentas de un EVENTO en salon, en un solo lugar (sprint 7).
// Las usan: rentaEspaciosController (resumen, saldos y contrato), cierreEventosController (entregar
// el salon solo con saldo liquidado) y SolicitudesController (al cancelar los alimentos, cuanto
// dinero sobra y por que medio se devuelve).
//
// DINERO EN CENTAVOS (enteros), igual que utils/caja.js.
//
// NADA del dinero del evento se guarda como total: se CALCULA (3FN):
//   total  = precio del salon + alimentos que NO se cancelaron
//   pagado = lo cobrado (anticipo, saldo, pago total) MENOS lo devuelto de esos mismos conceptos
//   saldo  = total - pagado
// La garantia NO cuenta en el total: se devuelve o se retiene al recibir el salon.
const { aCentavos } = require('./caja')

// Plazo para pedir la cancelacion de los alimentos de un evento: hasta 24 horas ANTES de la hora de entrega
// (los insumos ya se compraron). Despues del plazo la solicitud igual se puede enviar, pero va marcada
// "fuera de plazo" y el administrador decide si la acepta como excepcion. No se guarda: se calcula
// comparando la hora de entrega (orders.deliver_at) con el momento de la solicitud.
const PLAZO_CANCELAR_HORAS = 24

// true si faltan menos de PLAZO_CANCELAR_HORAS entre 'desde' (ahora, o cuando se pidio) y la entrega
function fueraDePlazo(entrega, desde = new Date()) {
  if (!entrega) return false
  return new Date(entrega).getTime() - new Date(desde).getTime() < PLAZO_CANCELAR_HORAS * 3600 * 1000
}

// Conceptos de payments que cuentan como PAGO del evento (la 'garantia' va aparte)
const CONCEPTOS_PAGO = ['anticipo_evento', 'saldo_evento', 'pago_total_evento']

// Cuentas del evento (todo en centavos). 'cx' puede ser el pool o una conexion con transaccion.
// Devuelve null si el evento no existe.
//   saldo > 0  -> falta pagar;  saldo = 0 -> liquidado;  saldo < 0 -> se pago de mas (sobra dinero a devolver)
async function cuentasEvento(cx, eventoId) {
  const [filas] = await cx.query(
    `SELECT e.space_price,
            COALESCE((SELECT SUM(oi.quantity * oi.unit_price)
                        FROM orders o JOIN order_items oi ON oi.order_id = o.id
                       WHERE o.event_id = e.id AND o.status <> 'cancelada'), 0) AS comida,
            COALESCE((SELECT SUM(CASE p.kind WHEN 'cobro' THEN p.amount ELSE -p.amount END)
                        FROM payments p
                       WHERE p.event_id = e.id AND p.concept IN (?)), 0) AS pagado,
            COALESCE((SELECT SUM(p.amount) FROM payments p
                       WHERE p.event_id = e.id AND p.concept = 'garantia' AND p.kind = 'cobro'), 0) AS garantia_cobrada,
            COALESCE((SELECT SUM(p.amount) FROM payments p
                       WHERE p.event_id = e.id AND p.concept = 'garantia' AND p.kind = 'devolucion'), 0) AS garantia_devuelta
       FROM events e
      WHERE e.id = ?`,
    [CONCEPTOS_PAGO, eventoId]
  )
  if (filas.length === 0) return null

  const f = filas[0]
  const renta = aCentavos(f.space_price)
  const comida = aCentavos(f.comida)
  const total = renta + comida
  const pagado = aCentavos(f.pagado)
  return {
    renta, comida, total, pagado,
    saldo: total - pagado,
    garantiaCobrada: aCentavos(f.garantia_cobrada),
    garantiaDevuelta: aCentavos(f.garantia_devuelta)
  }
}

// Reparte una devolucion de 'centavos' entre los MEDIOS con que se pago el evento.
// Regla del negocio: la devolucion sale por el MISMO medio de pago. Si se pago con dos medios
// (ej. anticipo con tarjeta y saldo en efectivo), se devuelve primero por el medio del pago
// MAS RECIENTE y, si no alcanza, se sigue con el anterior.
//
// Devuelve un arreglo [{ method, concept, centavos }], un renglon por medio, o null si lo pagado
// no alcanza para devolver tanto (no deberia pasar: antes se calcula que sobra dinero).
// 'concept' es el concepto del cobro mas reciente de ese medio: asi, al restar las devoluciones
// en cuentasEvento, esa devolucion SI baja lo pagado.
async function repartirDevolucion(cx, eventoId, centavos) {
  const [pagos] = await cx.query(
    `SELECT id, kind, concept, method, amount
       FROM payments
      WHERE event_id = ? AND concept IN (?)
      ORDER BY id`,
    [eventoId, CONCEPTOS_PAGO]
  )

  // Por cada medio: cuanto queda disponible (cobros - devoluciones) y cual fue su cobro mas reciente
  const porMedio = new Map()
  pagos.forEach((p) => {
    if (!porMedio.has(p.method)) porMedio.set(p.method, { method: p.method, disponible: 0, ultimoId: 0, concept: p.concept })
    const medio = porMedio.get(p.method)
    if (p.kind === 'cobro') {
      medio.disponible += aCentavos(p.amount)
      medio.ultimoId = p.id
      medio.concept = p.concept
    } else {
      medio.disponible -= aCentavos(p.amount)
    }
  })

  const medios = [...porMedio.values()]
    .filter((m) => m.disponible > 0)
    .sort((a, b) => b.ultimoId - a.ultimoId) // el pago mas reciente primero

  const partes = []
  let falta = centavos
  for (const medio of medios) {
    if (falta <= 0) break
    const monto = Math.min(medio.disponible, falta)
    partes.push({ method: medio.method, concept: medio.concept, centavos: monto })
    falta -= monto
  }
  return falta > 0 ? null : partes
}

module.exports = { CONCEPTOS_PAGO, PLAZO_CANCELAR_HORAS, fueraDePlazo, cuentasEvento, repartirDevolucion }