const conexion = require('../database/db')

// Version con promesas del pool, igual que en los demas controladores
const db = conexion.promise()

const MENSAJES_OK = {
  entregada: 'Comanda entregada'
}
const MENSAJES_ERROR = {
  noDisponible: 'Esa comanda ya no está lista para entregar (otro mesero la entregó o fue cancelada). Se actualizó la lista.'
}

// La BD guarda la hora en UTC; el negocio esta en Mexico (mismo criterio que cocinaController)
function crearFormatoHora() {
  try {
    return new Intl.DateTimeFormat('es-MX', { timeStyle: 'short', timeZone: 'America/Mexico_City' })
  } catch (error) {
    return new Intl.DateTimeFormat('es-MX', { timeStyle: 'short' })
  }
}
const formatoHora = crearFormatoHora()


// ===================== PANTALLA DEL MESERO (HU-15) =====================

// GET /entregas
// Muestra las comandas 'lista' (cocina ya termino). Se ordenan por ready_at: la que lleva
// mas tiempo esperando en el pase de cocina va primero, para que no se enfrie la comida.
exports.mostrar = async (req, res) => {
  const [comandas] = await db.query(
    `SELECT o.id, o.type, o.customer_name, o.table_number, o.ready_at
       FROM orders o
      WHERE o.status = 'lista'
      ORDER BY o.ready_at ASC, o.id ASC`
  )

  // Cuantas comandas siguen en cocina (solo informativo para el mesero)
  const [[cocina]] = await db.query(
    `SELECT COUNT(*) AS total FROM orders WHERE status IN ('pendiente', 'en_preparacion')`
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
  const [toppings] = await db.query(
    `SELECT t.order_item_id, tp.name
       FROM order_item_toppings t JOIN toppings tp ON tp.id = t.topping_id
      WHERE t.order_item_id IN (?) ORDER BY tp.name`,
    [idsItems]
  )

  const ahora = Date.now()
  const lista = comandas.map((c) => ({
    id: c.id,
    // Para el mesero lo importante es A DONDE va: mesa (llevarla) o mostrador (entregarla al cliente)
    esMesa: c.type === 'aqui',
    destino: c.type === 'aqui' ? 'Mesa ' + c.table_number : c.type === 'llevar' ? 'Para llevar' : 'Evento',
    cliente: c.customer_name || 'Evento',
    lista: formatoHora.format(c.ready_at),
    esperaMin: Math.max(0, Math.floor((ahora - c.ready_at.getTime()) / 60000)),
    partidas: items
      .filter((i) => i.order_id === c.id)
      .map((i) => ({
        cantidad: i.quantity,
        nombre: i.name,
        toppings: toppings.filter((t) => t.order_item_id === i.id).map((t) => t.name)
      }))
  }))

  res.render('entregas', {
    comandas: lista,
    enCocina: Number(cocina.total),
    mensajeOk: MENSAJES_OK[req.query.ok] || '',
    mensajeError: MENSAJES_ERROR[req.query.error] || ''
  })
}


// ===================== ENTREGAR (HU-15) =====================

// POST /entregas/:id/entregar   lista -> entregada
// Un solo UPDATE con el estado anterior en el WHERE (igual que en cocina): si dos meseros
// pulsan a la vez, solo el primero cambia la fila. Guarda quien entrego (waiter_id) y cuando.
// Aplica igual para comida en mesa y para llevar: con 'entregada' el servicio termina.
exports.entregar = async (req, res) => {
  const [resultado] = await db.query(
    `UPDATE orders SET status = 'entregada', waiter_id = ?, delivered_at = NOW()
      WHERE id = ? AND status = 'lista'`,
    [req.user.id, Number(req.params.id)]
  )
  if (resultado.affectedRows === 0) return res.redirect('/entregas?error=noDisponible')
  return res.redirect('/entregas?ok=entregada')
}