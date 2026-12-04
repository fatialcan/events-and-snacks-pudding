const conexion = require('../database/db')
const { hoyMexico, sumarDias } = require('../utils/fechas')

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
const formatoFechaHora = new Intl.DateTimeFormat('es-MX', {
  dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Mexico_City'
})

// Dia (AAAA-MM-DD) en Mexico de un momento de la BD: sirve para decir "Hoy" o "Mañana"
function diaMexico(momento) {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit'
    }).format(momento)
  } catch (error) {
    return new Date(momento).toISOString().slice(0, 10)
  }
}


// ===================== PANTALLA DEL MESERO (HU-15) =====================

// GET /entregas
// Muestra las comandas NORMALES 'lista' (cocina ya termino), ordenadas por ready_at: la que lleva
// mas tiempo esperando en el pase de cocina va primero, para que no se enfrie la comida.
// Los pedidos de EVENTO tienen su propia pantalla (/entregas/eventos), ordenados por la hora a la
// que hay que entregarlos. Para un evento el mesero necesita saber A QUE SALON va, quien es el
// responsable y para cuando.
exports.mostrar = (req, res) => pantalla(req, res, false)

// GET /entregas/eventos
// Lo mismo, pero SOLO los pedidos de comida de eventos (van en su propia pantalla).
exports.eventos = (req, res) => pantalla(req, res, true)

// Las dos pantallas son iguales; solo cambia si se piden comandas normales o de evento.
// 'filtroTipo' es texto fijo escrito aqui (no viene del navegador), por eso es seguro en el SQL.
async function pantalla(req, res, esPantallaEventos) {
  const filtroTipo = esPantallaEventos ? "o.type = 'evento'" : "o.type <> 'evento'"

  const [comandas] = await db.query(
    `SELECT o.id, o.type, o.customer_name, o.table_number, o.ready_at, o.deliver_at, o.notes,
            s.name AS salon, cliente.name AS responsable
       FROM orders o
       LEFT JOIN events e ON e.id = o.event_id
       LEFT JOIN spaces s ON s.id = e.space_id
       LEFT JOIN customers cliente ON cliente.id = e.customer_id
      WHERE o.status = 'lista' AND ${filtroTipo}
      ORDER BY COALESCE(o.deliver_at, o.ready_at) ASC, o.id ASC`
  )

  // Cuantas comandas siguen en cocina (solo informativo para el mesero)
  const [[cocina]] = await db.query(
    `SELECT COUNT(*) AS total FROM orders o
      WHERE o.status IN ('pendiente', 'en_preparacion') AND ${filtroTipo}`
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
  const hoy = hoyMexico()
  const manana = sumarDias(hoy, 1)
  const lista = comandas.map((c) => ({
    id: c.id,
    esEvento: c.type === 'evento',
    // Para el mesero lo importante es A DONDE va: mesa (llevarla) o mostrador (entregarla al cliente)
    esMesa: c.type === 'aqui',
    destino: c.type === 'aqui' ? 'Mesa ' + c.table_number
           : c.type === 'llevar' ? 'Para llevar'
           : 'Evento' + (c.salon ? ' · Salón ' + c.salon : ''),
    cliente: c.type === 'evento' ? (c.responsable || 'Evento') : (c.customer_name || 'Evento'),
    // Solo eventos: hora a la que hay que entregar los alimentos, y si es hoy o mañana
    entregaEvento: c.deliver_at ? formatoFechaHora.format(c.deliver_at) : null,
    diaEntrega: !c.deliver_at ? '' : diaMexico(c.deliver_at) === hoy ? 'Hoy' : diaMexico(c.deliver_at) === manana ? 'Mañana' : '',
    notas: c.notes || '',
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
    esPantallaEventos,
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
  // Los formularios de la pantalla de eventos mandan 'volver' = 'eventos'
  const pantalla = req.body && req.body.volver === 'eventos' ? '/entregas/eventos' : '/entregas'
  if (resultado.affectedRows === 0) return res.redirect(pantalla + '?error=noDisponible')
  return res.redirect(pantalla + '?ok=entregada')
}