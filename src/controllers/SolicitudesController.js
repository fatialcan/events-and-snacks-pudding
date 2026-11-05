const conexion = require('../database/db')

// Version con promesas del pool, igual que en los demas controladores
const db = conexion.promise()

const MENSAJES_OK = {
  aprobada: 'Solicitud aprobada: la comanda quedó cancelada',
  rechazada: 'Solicitud rechazada: la comanda sigue su curso'
}
const MENSAJES_ERROR = {
  noExiste: 'La solicitud no existe o ya fue resuelta por otro administrador',
  sinComentario: 'Para rechazar escribe el motivo del rechazo',
  yaNoPendiente: 'La comanda ya no estaba pendiente (cocina la empezó), por eso la solicitud se rechazó automáticamente'
}

const formatoFecha = (() => {
  try {
    return new Intl.DateTimeFormat('es-MX', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Mexico_City' })
  } catch (error) {
    return new Intl.DateTimeFormat('es-MX', { dateStyle: 'short', timeStyle: 'short' })
  }
})()
const formatoDinero = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' })

// El total de una comanda NO se guarda: se calcula sumando partidas + toppings
// (misma subconsulta que usa comandasController para "Mis ultimas ventas")
const SQL_TOTAL = `
  (SELECT COALESCE(SUM(oi.quantity * (oi.unit_price + COALESCE(
      (SELECT SUM(oit.price) FROM order_item_toppings oit WHERE oit.order_item_id = oi.id), 0))), 0)
     FROM order_items oi WHERE oi.order_id = o.id)`


// ===================== CAJERO: SOLICITAR CANCELACION (HU-16, HU-09) =====================

// POST /comandas/:id/solicitar-cancelacion   (JSON, lo llama la vista de caja con fetch)
// Llega: { motivo }
// Reglas: la comanda es de ESTE cajero, esta 'pendiente' (cocina no la ha empezado) y no
// tiene ya otra solicitud pendiente.
exports.solicitarCancelacion = async (req, res) => {
  const idComanda = Number(req.params.id)
  const motivo = String((req.body && req.body.motivo) || '').trim()

  if (!motivo) return res.status(400).json({ ok: false, errores: ['Escribe el motivo de la cancelación'] })
  if (motivo.length > 255) return res.status(400).json({ ok: false, errores: ['El motivo no puede pasar de 255 caracteres'] })

  const cx = await db.getConnection()
  try {
    await cx.beginTransaction()

    // FOR UPDATE bloquea la fila de la comanda hasta el commit. Si cocina pulsa "Empezar a
    // preparar" al mismo tiempo, uno espera al otro: o la solicitud entra antes (y cocina ya
    // no puede empezar) o cocina empieza antes (y aqui se rechaza por no estar pendiente).
    const [comandas] = await cx.query(
      `SELECT id, status FROM orders
        WHERE id = ? AND cashier_id = ? AND type IN ('aqui', 'llevar') FOR UPDATE`,
      [idComanda, req.user.id]
    )
    if (comandas.length === 0) {
      await cx.rollback()
      return res.status(404).json({ ok: false, errores: ['Esa comanda no existe o no es tuya'] })
    }
    if (comandas[0].status !== 'pendiente') {
      await cx.rollback()
      return res.status(409).json({ ok: false, errores: ['Ya no se puede cancelar: cocina ya empezó o la comanda ya cambió de estado'] })
    }

    const [abiertas] = await cx.query(
      `SELECT id FROM approval_requests WHERE order_id = ? AND status = 'pendiente'`, [idComanda]
    )
    if (abiertas.length > 0) {
      await cx.rollback()
      return res.status(409).json({ ok: false, errores: ['Esa comanda ya tiene una solicitud pendiente'] })
    }

    await cx.query(
      `INSERT INTO approval_requests (type, reason, order_id, requested_by)
       VALUES ('cancelacion_comanda', ?, ?, ?)`,
      [motivo, idComanda, req.user.id]
    )
    await cx.commit()
    return res.json({ ok: true })
  } catch (error) {
    await cx.rollback()
    console.error(error)
    return res.status(500).json({ ok: false, errores: ['Error del servidor. La solicitud no se registró.'] })
  } finally {
    cx.release()
  }
}


// ===================== ADMINISTRADOR: REVISAR SOLICITUDES (HU-10) =====================

// GET /solicitudes
exports.listar = async (req, res) => {
  const [pendientes] = await db.query(
    `SELECT ar.id, ar.type, ar.reason, ar.created_at, o.id AS comanda, o.type AS tipo_comanda,
            o.table_number, o.customer_name, o.status AS estado_comanda,
            solicitante.name AS solicitante, ${SQL_TOTAL} AS total
       FROM approval_requests ar
       JOIN orders o ON o.id = ar.order_id
       JOIN users solicitante ON solicitante.id = ar.requested_by
      WHERE ar.status = 'pendiente'
      ORDER BY ar.created_at ASC, ar.id ASC`
  )
  const [resueltas] = await db.query(
    `SELECT ar.id, ar.status, ar.reason, ar.review_comment, ar.reviewed_at,
            o.id AS comanda, solicitante.name AS solicitante, revisor.name AS revisor
       FROM approval_requests ar
       JOIN orders o ON o.id = ar.order_id
       JOIN users solicitante ON solicitante.id = ar.requested_by
       LEFT JOIN users revisor ON revisor.id = ar.reviewed_by
      WHERE ar.status <> 'pendiente'
      ORDER BY ar.reviewed_at DESC, ar.id DESC
      LIMIT 15`
  )

  const destino = (r) => (r.tipo_comanda === 'aqui' ? 'Mesa ' + r.table_number : 'Para llevar')

  res.render('solicitudes', {
    pendientes: pendientes.map((r) => ({
      id: r.id,
      comanda: r.comanda,
      destino: destino(r),
      cliente: r.customer_name,
      total: formatoDinero.format(Number(r.total)),
      motivo: r.reason,
      solicitante: r.solicitante,
      fecha: formatoFecha.format(r.created_at)
    })),
    resueltas: resueltas.map((r) => ({
      comanda: r.comanda,
      estado: r.status,
      motivo: r.reason,
      comentario: r.review_comment,
      solicitante: r.solicitante,
      revisor: r.revisor,
      fecha: r.reviewed_at ? formatoFecha.format(r.reviewed_at) : ''
    })),
    mensajeOk: MENSAJES_OK[req.query.ok] || '',
    mensajeError: MENSAJES_ERROR[req.query.error] || ''
  })
}

// Aprobar y rechazar comparten el inicio: tomar la solicitud pendiente BLOQUEADA, para que
// dos administradores no la resuelvan a la vez. Devuelve null si ya no esta pendiente.
async function tomarSolicitud(cx, id) {
  const [filas] = await cx.query(
    `SELECT id, order_id FROM approval_requests WHERE id = ? AND status = 'pendiente' FOR UPDATE`, [id]
  )
  return filas.length ? filas[0] : null
}

// POST /solicitudes/:id/aprobar   (comentario opcional)
// Aprobar = la comanda pasa a 'cancelada'. La devolucion del dinero se registra en el sprint 4.
exports.aprobar = async (req, res) => {
  const id = Number(req.params.id)
  const comentario = String(req.body.comentario || '').trim().slice(0, 255) || null

  const cx = await db.getConnection()
  try {
    await cx.beginTransaction()

    const solicitud = await tomarSolicitud(cx, id)
    if (!solicitud) {
      await cx.rollback()
      return res.redirect('/solicitudes?error=noExiste')
    }

    // UPDATE con el estado anterior en el WHERE: solo se cancela si sigue 'pendiente'
    const [cancelada] = await cx.query(
      `UPDATE orders SET status = 'cancelada', cancelled_at = NOW()
        WHERE id = ? AND status = 'pendiente'`,
      [solicitud.order_id]
    )

    if (cancelada.affectedRows === 0) {
      // Cocina alcanzo a empezarla: ya no se puede cancelar, la solicitud se cierra sola
      await cx.query(
        `UPDATE approval_requests
            SET status = 'rechazada', reviewed_by = ?, reviewed_at = NOW(),
                review_comment = 'Rechazada automáticamente: la comanda ya no estaba pendiente'
          WHERE id = ?`,
        [req.user.id, id]
      )
      await cx.commit()
      return res.redirect('/solicitudes?error=yaNoPendiente')
    }

    await cx.query(
      `UPDATE approval_requests
          SET status = 'aprobada', reviewed_by = ?, reviewed_at = NOW(), review_comment = ?
        WHERE id = ?`,
      [req.user.id, comentario, id]
    )
    await cx.commit()
    return res.redirect('/solicitudes?ok=aprobada')
  } catch (error) {
    await cx.rollback()
    throw error
  } finally {
    cx.release()
  }
}

// POST /solicitudes/:id/rechazar   (el comentario es obligatorio: queda como explicacion al cajero)
exports.rechazar = async (req, res) => {
  const id = Number(req.params.id)
  const comentario = String(req.body.comentario || '').trim().slice(0, 255)
  if (!comentario) return res.redirect('/solicitudes?error=sinComentario')

  const [resultado] = await db.query(
    `UPDATE approval_requests
        SET status = 'rechazada', reviewed_by = ?, reviewed_at = NOW(), review_comment = ?
      WHERE id = ? AND status = 'pendiente'`,
    [req.user.id, comentario, id]
  )
  if (resultado.affectedRows === 0) return res.redirect('/solicitudes?error=noExiste')
  return res.redirect('/solicitudes?ok=rechazada')
}