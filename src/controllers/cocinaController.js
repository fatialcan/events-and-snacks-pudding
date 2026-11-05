const conexion = require('../database/db')

// Version con promesas del pool, igual que en los demas controladores
const db = conexion.promise()

// Mensajes que se muestran despues de una accion (llegan en la URL: ?ok=iniciada)
const MENSAJES_OK = {
  iniciada: 'Comanda en preparación',
  lista: 'Comanda marcada como lista'
}
const MENSAJES_ERROR = {
  noDisponible: 'La comanda ya cambió de estado (la tomó otra persona o fue cancelada). Se actualizó la lista.',
  conSolicitud: 'Esa comanda tiene una solicitud de cancelación pendiente. Espera la respuesta del administrador.'
}

// La BD guarda la hora en UTC; el negocio esta en Mexico (mismo criterio que comandasController)
function crearFormatoHora() {
  try {
    return new Intl.DateTimeFormat('es-MX', { timeStyle: 'short', timeZone: 'America/Mexico_City' })
  } catch (error) {
    return new Intl.DateTimeFormat('es-MX', { timeStyle: 'short' })
  }
}
const formatoHora = crearFormatoHora()
const formatoFechaHora = new Intl.DateTimeFormat('es-MX', {
  dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Mexico_City'
})


// ===================== PANTALLA DE COCINA (HU-14) =====================

// GET /cocina
// Muestra las comandas que cocina todavia tiene que atender: 'pendiente' y 'en_preparacion'.
// ORDER BY created_at, id = "primero en llegar, primero en atender". El id desempata cuando
// dos comandas se crearon en el mismo segundo.
exports.mostrar = async (req, res) => {
  const [comandas] = await db.query(
    `SELECT o.id, o.type, o.customer_name, o.table_number, o.deliver_at, o.status,
            o.created_at, o.started_at, cocinero.name AS cocinero,
            (SELECT COUNT(*) FROM approval_requests ar
              WHERE ar.order_id = o.id AND ar.status = 'pendiente') AS solicitudes_pendientes
       FROM orders o
       LEFT JOIN users cocinero ON cocinero.id = o.cook_id
      WHERE o.status IN ('pendiente', 'en_preparacion')
      ORDER BY o.created_at ASC, o.id ASC`
  )

  // Si no hay comandas se manda [0] para que el IN (...) no quede vacio (error de SQL)
  const idsComandas = comandas.length ? comandas.map((c) => c.id) : [0]

  const [items] = await db.query(
    `SELECT oi.id, oi.order_id, oi.quantity, p.name
       FROM order_items oi JOIN products p ON p.id = oi.product_id
      WHERE oi.order_id IN (?)
      ORDER BY oi.id`,
    [idsComandas]
  )
  const idsItems = items.length ? items.map((i) => i.id) : [0]

  // Lo mas importante para cocina: lo que el cliente pidio QUITAR
  const [quitados] = await db.query(
    `SELECT r.order_item_id, i.name
       FROM order_item_removed_ingredients r JOIN ingredients i ON i.id = r.ingredient_id
      WHERE r.order_item_id IN (?) ORDER BY i.name`,
    [idsItems]
  )
  const [toppings] = await db.query(
    `SELECT t.order_item_id, tp.name
       FROM order_item_toppings t JOIN toppings tp ON tp.id = t.topping_id
      WHERE t.order_item_id IN (?) ORDER BY tp.name`,
    [idsItems]
  )

  // Se arma un objeto por comanda con sus partidas adentro (la vista solo recorre el arreglo)
  const ahora = Date.now()
  const lista = comandas.map((c) => ({
    id: c.id,
    estado: c.status,
    destino: c.type === 'aqui' ? 'Mesa ' + c.table_number
           : c.type === 'llevar' ? 'Para llevar'
           : 'Evento',
    cliente: c.customer_name,
    llegada: formatoHora.format(c.created_at),
    esperaMin: Math.max(0, Math.floor((ahora - c.created_at.getTime()) / 60000)),
    entregaEvento: c.deliver_at ? formatoFechaHora.format(c.deliver_at) : null,
    cocinero: c.cocinero,
    // Con una solicitud de cancelacion pendiente cocina NO debe empezarla (ver iniciar)
    conSolicitud: Number(c.solicitudes_pendientes) > 0,
    partidas: items
      .filter((i) => i.order_id === c.id)
      .map((i) => ({
        cantidad: i.quantity,
        nombre: i.name,
        quitados: quitados.filter((q) => q.order_item_id === i.id).map((q) => q.name),
        toppings: toppings.filter((t) => t.order_item_id === i.id).map((t) => t.name)
      }))
  }))

  res.render('cocina', {
    comandas: lista,
    pendientes: lista.filter((c) => c.estado === 'pendiente').length,
    enPreparacion: lista.filter((c) => c.estado === 'en_preparacion').length,
    mensajeOk: MENSAJES_OK[req.query.ok] || '',
    mensajeError: MENSAJES_ERROR[req.query.error] || ''
  })
}


// ===================== CAMBIOS DE ESTADO (HU-14) =====================
// Flujo de la comanda en este modulo:  pendiente -> en_preparacion -> lista
// Cada cambio es UN solo UPDATE con el estado anterior en el WHERE. Asi, si dos cocineros
// pulsan el boton al mismo tiempo, solo el primero cambia la fila (affectedRows = 1); al
// segundo le dice 0 y se le avisa. No hace falta bloquear nada a mano.

// POST /cocina/:id/iniciar   pendiente -> en_preparacion
exports.iniciar = async (req, res) => {
  const id = Number(req.params.id)

  // El NOT EXISTS impide empezar una comanda cuya cancelacion esta pendiente de aprobar:
  // la regla del negocio es que solo se cancela lo que cocina aun no ha empezado.
  const [resultado] = await db.query(
    `UPDATE orders o
        SET o.status = 'en_preparacion', o.cook_id = ?, o.started_at = NOW()
      WHERE o.id = ? AND o.status = 'pendiente'
        AND NOT EXISTS (SELECT 1 FROM approval_requests ar
                         WHERE ar.order_id = o.id AND ar.status = 'pendiente')`,
    [req.user.id, id]
  )

  if (resultado.affectedRows === 1) return res.redirect('/cocina?ok=iniciada')

  // No cambio nada: se averigua por que para dar el mensaje correcto
  const [actual] = await db.query(
    `SELECT o.status,
            (SELECT COUNT(*) FROM approval_requests ar
              WHERE ar.order_id = o.id AND ar.status = 'pendiente') AS solicitudes
       FROM orders o WHERE o.id = ?`,
    [id]
  )
  const hayPendiente = actual.length > 0 && actual[0].status === 'pendiente' && Number(actual[0].solicitudes) > 0
  return res.redirect('/cocina?error=' + (hayPendiente ? 'conSolicitud' : 'noDisponible'))
}

// POST /cocina/:id/lista   en_preparacion -> lista
// Al quedar 'lista' desaparece de cocina y aparece en la pantalla del mesero (HU-15).
exports.lista = async (req, res) => {
  const [resultado] = await db.query(
    `UPDATE orders SET status = 'lista', ready_at = NOW()
      WHERE id = ? AND status = 'en_preparacion'`,
    [Number(req.params.id)]
  )
  if (resultado.affectedRows === 0) return res.redirect('/cocina?error=noDisponible')
  return res.redirect('/cocina?ok=lista')
}