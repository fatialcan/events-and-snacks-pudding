const conexion = require('../database/db')
const { hoyMexico, sumarDias } = require('../utils/fechas')

// Version con promesas del pool, igual que en los demas controladores
const db = conexion.promise()

// Mensajes que se muestran despues de una accion (llegan en la URL: ?ok=iniciada)
const MENSAJES_OK = {
  iniciada: 'Comanda en preparación. La encuentras en "Preparando"',
  lista: 'Comanda marcada como lista',
  unido: 'Te uniste al equipo. El pedido está en "Preparando"'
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


// ===================== CONSULTA COMUN A LAS TRES PANTALLAS =====================
// Cocina, Preparando y Eventos muestran las mismas tarjetas; solo cambia QUE comandas se piden.
// 'filtro' y 'orden' son textos fijos escritos aqui mismo (nunca vienen del navegador), por eso
// es seguro pegarlos en el SQL. Lo que si cambia (el id del usuario) va como parametro (?).
//   filtro:     condicion WHERE (puede llevar ?, sus valores van en 'parametros')
//   parametros: valores de los ? del filtro
async function cargarComandas(user, filtro, parametros, orden) {
  const [comandas] = await db.query(
    `SELECT o.id, o.type, o.customer_name, o.table_number, o.deliver_at, o.notes, o.status,
            o.created_at, o.started_at, o.cook_id, cocinero.name AS cocinero,
            s.name AS salon, cliente.name AS responsable,
            (SELECT COUNT(*) FROM approval_requests ar
              WHERE ar.order_id = o.id AND ar.status = 'pendiente') AS solicitudes_pendientes,
            (SELECT GROUP_CONCAT(u.name ORDER BY oc.joined_at, u.name SEPARATOR ', ')
               FROM order_cooks oc JOIN users u ON u.id = oc.cook_id
              WHERE oc.order_id = o.id) AS equipo,
            EXISTS(SELECT 1 FROM order_cooks oc
                    WHERE oc.order_id = o.id AND oc.cook_id = ?) AS en_equipo
       FROM orders o
       LEFT JOIN users cocinero ON cocinero.id = o.cook_id
       LEFT JOIN events e ON e.id = o.event_id
       LEFT JOIN spaces s ON s.id = e.space_id
       LEFT JOIN customers cliente ON cliente.id = e.customer_id
      WHERE ${filtro}
      ORDER BY ${orden}`,
    [user.id, ...parametros]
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
  const hoy = hoyMexico()
  const manana = sumarDias(hoy, 1)

  return comandas.map((c) => {
    const esEvento = c.type === 'evento'
    // Para eventos: el dia de la entrega dicho en palabras y si ya se paso la hora
    const dia = c.deliver_at ? diaMexico(c.deliver_at) : null
    return {
      id: c.id,
      estado: c.status,
      esEvento,
      destino: c.type === 'aqui' ? 'Mesa ' + c.table_number
             : c.type === 'llevar' ? 'Para llevar'
             : 'Evento' + (c.salon ? ' · ' + c.salon : ''),
      cliente: esEvento ? c.responsable : c.customer_name,
      llegada: formatoHora.format(c.created_at),
      esperaMin: Math.max(0, Math.floor((ahora - c.created_at.getTime()) / 60000)),
      entregaEvento: c.deliver_at ? formatoFechaHora.format(c.deliver_at) : null,
      diaEntrega: dia === hoy ? 'Hoy' : dia === manana ? 'Mañana' : '',
      atrasada: Boolean(c.deliver_at) && c.deliver_at.getTime() < ahora,
      cocinero: c.cocinero,
      equipo: c.equipo ? String(c.equipo).split(', ') : [],
      enEquipo: Number(c.en_equipo) === 1,
      // 'mia' = la prepara este usuario (por ser su comanda o por estar en el equipo del evento)
      mia: c.cook_id === user.id || Number(c.en_equipo) === 1,
      // Con una solicitud de cancelacion pendiente cocina NO debe empezarla (ver iniciar)
      conSolicitud: Number(c.solicitudes_pendientes) > 0,
      notas: c.notes || '',
      partidas: items
        .filter((i) => i.order_id === c.id)
        .map((i) => ({
          cantidad: i.quantity,
          nombre: i.name,
          quitados: quitados.filter((q) => q.order_item_id === i.id).map((q) => q.name),
          toppings: toppings.filter((t) => t.order_item_id === i.id).map((t) => t.name)
        }))
    }
  })
}

// Avisos que se muestran despues de una accion
function avisos(req) {
  return {
    mensajeOk: MENSAJES_OK[req.query.ok] || '',
    mensajeError: MENSAJES_ERROR[req.query.error] || ''
  }
}


// ===================== COCINA: COLA COMPARTIDA (HU-14) =====================

// GET /cocina
// Comandas NORMALES (en el lugar y para llevar) que nadie ha tomado. En cuanto un cocinero
// pulsa "Empezar a preparar" la comanda sale de aqui y es solo suya (ver /cocina/preparando).
// ORDER BY created_at, id = "primero en llegar, primero en atender".
exports.mostrar = async (req, res) => {
  const lista = await cargarComandas(
    req.user,
    "o.type IN ('aqui', 'llevar') AND o.status = 'pendiente'",
    [],
    'o.created_at ASC, o.id ASC'
  )

  res.render('cocina', { comandas: lista, pendientes: lista.length, ...avisos(req) })
}


// ===================== PREPARANDO: LO QUE YO ESTOY COCINANDO =====================

// GET /cocina/preparando
// El cocinero ve SOLO lo suyo: las comandas que tomo y los pedidos de evento donde esta en el
// equipo. El administrador ve todo lo que esta en preparacion (para supervisar).
exports.preparando = async (req, res) => {
  const esAdmin = req.user.role === 'administrador'
  const lista = await cargarComandas(
    req.user,
    esAdmin
      ? "o.status = 'en_preparacion'"
      : `o.status = 'en_preparacion'
         AND (o.cook_id = ? OR EXISTS (SELECT 1 FROM order_cooks oc2
                                        WHERE oc2.order_id = o.id AND oc2.cook_id = ?))`,
    esAdmin ? [] : [req.user.id, req.user.id],
    'o.started_at ASC, o.id ASC'
  )

  res.render('cocina-preparando', { comandas: lista, ...avisos(req) })
}


// ===================== EVENTOS: PEDIDOS DE ALIMENTOS DE EVENTOS =====================

// GET /cocina/eventos
// Los pedidos de comida de los eventos, visibles para TODOS los cocineros: que cocinar, para que
// fecha y hora. Se ordenan por la entrega mas proxima. Un pedido grande lo preparan varios
// cocineros (equipo): el primero lo empieza y los demas se pueden unir.
exports.eventos = async (req, res) => {
  const lista = await cargarComandas(
    req.user,
    "o.type = 'evento' AND o.status IN ('pendiente', 'en_preparacion')",
    [],
    'o.deliver_at ASC, o.id ASC'
  )

  res.render('cocina-eventos', {
    comandas: lista,
    sinTomar: lista.filter((c) => c.estado === 'pendiente').length,
    enPreparacion: lista.filter((c) => c.estado === 'en_preparacion').length,
    ...avisos(req)
  })
}


// ===================== CAMBIOS DE ESTADO (HU-14) =====================
// Flujo de la comanda:  pendiente -> en_preparacion -> lista
// Cada cambio es UN solo UPDATE con el estado anterior en el WHERE. Asi, si dos cocineros
// pulsan el boton al mismo tiempo, solo el primero cambia la fila (affectedRows = 1); al
// segundo le dice 0 y se le avisa. No hace falta bloquear nada a mano.

// Si algo falla, se regresa a la pantalla desde la que se pulso el boton
// (los formularios de Eventos mandan un campo oculto 'volver' = 'eventos')
function pantallaOrigen(req) {
  return req.body && req.body.volver === 'eventos' ? '/cocina/eventos' : '/cocina'
}

// POST /cocina/:id/iniciar   pendiente -> en_preparacion
// Quien la empieza queda como su cocinero. Si es un pedido de EVENTO, ademas entra al equipo
// (order_cooks): UPDATE + INSERT van en una transaccion para que ocurran los dos o ninguno.
exports.iniciar = async (req, res) => {
  const id = Number(req.params.id)
  const cx = await db.getConnection()

  try {
    await cx.beginTransaction()

    // El NOT EXISTS impide empezar una comanda cuya cancelacion esta pendiente de aprobar:
    // la regla del negocio es que solo se cancela lo que cocina aun no ha empezado.
    const [resultado] = await cx.query(
      `UPDATE orders o
          SET o.status = 'en_preparacion', o.cook_id = ?, o.started_at = NOW()
        WHERE o.id = ? AND o.status = 'pendiente'
          AND NOT EXISTS (SELECT 1 FROM approval_requests ar
                           WHERE ar.order_id = o.id AND ar.status = 'pendiente')`,
      [req.user.id, id]
    )

    if (resultado.affectedRows === 1) {
      // Solo inserta si la comanda es de evento (en una comanda normal el SELECT no devuelve filas)
      await cx.query(
        "INSERT INTO order_cooks (order_id, cook_id) SELECT id, ? FROM orders WHERE id = ? AND type = 'evento'",
        [req.user.id, id]
      )
      await cx.commit()
      return res.redirect('/cocina/preparando?ok=iniciada')
    }

    // No cambio nada: se averigua por que para dar el mensaje correcto
    await cx.rollback()
    const [actual] = await cx.query(
      `SELECT o.status,
              (SELECT COUNT(*) FROM approval_requests ar
                WHERE ar.order_id = o.id AND ar.status = 'pendiente') AS solicitudes
         FROM orders o WHERE o.id = ?`,
      [id]
    )
    const hayPendiente = actual.length > 0 && actual[0].status === 'pendiente' && Number(actual[0].solicitudes) > 0
    return res.redirect(pantallaOrigen(req) + '?error=' + (hayPendiente ? 'conSolicitud' : 'noDisponible'))
  } catch (error) {
    await cx.rollback()
    throw error
  } finally {
    cx.release()
  }
}

// POST /cocina/:id/unirse   (solo pedidos de evento que ya estan en preparacion)
// Agrega al cocinero al equipo. INSERT IGNORE: si ya estaba, la llave (order_id, cook_id) evita
// duplicarlo y no marca error.
exports.unirse = async (req, res) => {
  const id = Number(req.params.id)

  const [resultado] = await db.query(
    `INSERT IGNORE INTO order_cooks (order_id, cook_id)
     SELECT o.id, ? FROM orders o
      WHERE o.id = ? AND o.type = 'evento' AND o.status = 'en_preparacion'`,
    [req.user.id, id]
  )
  if (resultado.affectedRows === 1) return res.redirect('/cocina/preparando?ok=unido')

  // 0 filas: o ya estaba en el equipo, o el pedido ya no esta en preparacion
  const [yaEsta] = await db.query(
    `SELECT 1 FROM order_cooks oc JOIN orders o ON o.id = oc.order_id
      WHERE oc.order_id = ? AND oc.cook_id = ? AND o.status = 'en_preparacion'`,
    [id, req.user.id]
  )
  if (yaEsta.length > 0) return res.redirect('/cocina/preparando')
  return res.redirect('/cocina/eventos?error=noDisponible')
}

// POST /cocina/:id/lista   en_preparacion -> lista
// Solo quien la prepara puede marcarla lista: su cocinero, cualquiera del equipo (eventos) o el
// administrador. Al quedar 'lista' desaparece de cocina y aparece en la pantalla del mesero (HU-15).
exports.lista = async (req, res) => {
  const esAdmin = req.user.role === 'administrador' ? 1 : 0
  const [resultado] = await db.query(
    `UPDATE orders SET status = 'lista', ready_at = NOW()
      WHERE id = ? AND status = 'en_preparacion'
        AND (? = 1 OR cook_id = ?
             OR EXISTS (SELECT 1 FROM order_cooks oc
                         WHERE oc.order_id = orders.id AND oc.cook_id = ?))`,
    [Number(req.params.id), esAdmin, req.user.id, req.user.id]
  )
  if (resultado.affectedRows === 0) return res.redirect('/cocina/preparando?error=noDisponible')
  return res.redirect('/cocina/preparando?ok=lista')
}