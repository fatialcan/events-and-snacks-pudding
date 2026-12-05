const conexion = require('../database/db')
const { aCentavos, resumenSesion } = require('../utils/caja')
const { hoyMexico, sumarDias } = require('../utils/fechas')

// Version con promesas del pool, igual que en los demas controladores
const db = conexion.promise()

const formatoFecha = (() => {
  try {
    return new Intl.DateTimeFormat('es-MX', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Mexico_City' })
  } catch (error) {
    return new Intl.DateTimeFormat('es-MX', { dateStyle: 'short', timeStyle: 'short' })
  }
})()
const formatoDinero = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' })
// AAAA-MM-DD en hora de Mexico (para el filtro por fechas del navegador)
const formatoDia = (() => {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit' })
  } catch (error) {
    return new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' })
  }
})()

// =====================================================================================
// GARANTIAS DE SALONES (sprint 7, HU-32)
// Pestaña "Salones" de Garantias y devoluciones (solo administrador).
//
// Cuando el cajero recibe un salon LIMPIO Y SIN DANOS (cierreEventosController.recibir) se crea una
// solicitud 'devolucion_garantia_evento'. Aqui el administrador:
//   - APRUEBA: se registra la devolucion de la garantia por el MISMO medio con que se cobro, en la
//     caja ABIERTA que elige (el cliente se presenta en la caja de algun cajero), y events.deposit_result
//     pasa a 'devuelta';
//   - RECHAZA (con motivo obligatorio): la garantia no se devuelve, deposit_result = 'retenida'.
//
// Los errores y avisos usan los mismos codigos que garantiasController (?error=sinCaja, ?ok=...),
// porque las dos pantallas son la misma: /garantias.
// =====================================================================================


// Datos de la pestaña: garantias por devolver y ultimas resueltas.
// Los usa garantiasController.mostrar (que arma toda la pantalla). 'cx' puede ser el pool.
async function datosPestana(cx) {
  const [pendientes] = await cx.query(
    `SELECT ar.id, ar.amount, ar.created_at,
            e.id AS evento, DATE_FORMAT(e.event_date, '%d/%m/%Y') AS fecha_evento,
            s.name AS salon, c.name AS responsable, u.name AS solicitante,
            (SELECT p.method FROM payments p
              WHERE p.event_id = e.id AND p.concept = 'garantia' AND p.kind = 'cobro'
              ORDER BY p.id LIMIT 1) AS metodo_pago
       FROM approval_requests ar
       JOIN events e    ON e.id = ar.event_id
       JOIN spaces s    ON s.id = e.space_id
       JOIN customers c ON c.id = e.customer_id
       JOIN users u     ON u.id = ar.requested_by
      WHERE ar.type = 'devolucion_garantia_evento' AND ar.status = 'pendiente'
      ORDER BY ar.created_at ASC, ar.id ASC`
  )

  // Resueltas: la caja y el medio salen del pago de la devolucion (payments.approval_request_id) y de su sesion
  const [resueltas] = await cx.query(
    `SELECT ar.id, ar.status, ar.amount, ar.review_comment, ar.reviewed_at,
            e.id AS evento, s.name AS salon, c.name AS responsable, revisor.name AS revisor,
            (SELECT p.method FROM payments p WHERE p.approval_request_id = ar.id LIMIT 1) AS metodo,
            (SELECT u2.name FROM payments p
               JOIN cash_sessions cs ON cs.id = p.cash_session_id
               JOIN users u2 ON u2.id = cs.user_id
              WHERE p.approval_request_id = ar.id LIMIT 1) AS caja
       FROM approval_requests ar
       JOIN events e    ON e.id = ar.event_id
       JOIN spaces s    ON s.id = e.space_id
       JOIN customers c ON c.id = e.customer_id
       LEFT JOIN users revisor ON revisor.id = ar.reviewed_by
      WHERE ar.type = 'devolucion_garantia_evento' AND ar.status <> 'pendiente'
        AND ar.reviewed_at >= ?
      ORDER BY ar.reviewed_at DESC, ar.id DESC
      LIMIT 2000`,
    [sumarDias(hoyMexico(), -365)]   // historico: ultimos 365 dias (se filtra por fechas en el navegador)
  )

  return {
    pendientes: pendientes.map((s) => ({
      id: s.id,
      evento: s.evento,
      salon: s.salon,
      responsable: s.responsable,
      fechaEvento: s.fecha_evento,
      monto: formatoDinero.format(Number(s.amount)),
      metodo: s.metodo_pago,
      solicitante: s.solicitante,
      fecha: formatoFecha.format(s.created_at)
    })),
    resueltas: resueltas.map((r) => ({
      id: r.id,
      dia: r.reviewed_at ? formatoDia.format(r.reviewed_at) : '',
      evento: r.evento,
      salon: r.salon,
      responsable: r.responsable,
      aprobada: r.status === 'aprobada',
      monto: formatoDinero.format(Number(r.amount)),
      metodo: r.metodo || '',
      caja: r.caja || '',
      comentario: r.review_comment || '',
      revisor: r.revisor || '',
      fecha: r.reviewed_at ? formatoFecha.format(r.reviewed_at) : ''
    }))
  }
}


// POST /garantias/salones/:id/aprobar     (llega: sesion = id de la caja elegida, comentario opcional)
// Misma mecanica que la garantia de un brincolin (garantiasController.aprobar), pero ligada al EVENTO:
// una transaccion con la solicitud y la caja bloqueadas. Sin aprobacion no hay devolucion
// (payments.approval_request_id es obligatorio en toda devolucion).
async function aprobar(req, res) {
  const id = Number(req.params.id)
  const sesionElegida = Number(req.body.sesion)
  const comentario = String(req.body.comentario || '').trim().slice(0, 255) || null

  const cx = await db.getConnection()
  try {
    await cx.beginTransaction()

    // La solicitud pendiente, bloqueada: dos administradores no la resuelven a la vez
    const [solicitudes] = await cx.query(
      `SELECT id, event_id FROM approval_requests
        WHERE id = ? AND type = 'devolucion_garantia_evento' AND status = 'pendiente' FOR UPDATE`,
      [id]
    )
    if (solicitudes.length === 0) {
      await cx.rollback()
      return res.redirect('/garantias?error=noExiste')
    }
    const eventoId = solicitudes[0].event_id

    // La caja elegida debe seguir ABIERTA y ser de un cajero
    const [cajas] = await cx.query(
      `SELECT cs.id FROM cash_sessions cs
         JOIN users u ON u.id = cs.user_id
         JOIN roles ro ON ro.id = u.role_id
        WHERE cs.id = ? AND cs.closed_at IS NULL AND ro.name = 'cajero' FOR UPDATE`,
      [sesionElegida]
    )
    if (cajas.length === 0) {
      await cx.rollback()
      return res.redirect('/garantias?error=sinCaja')
    }

    // El cobro original de la garantia: de ahi salen el medio de pago y el monto
    const [cobros] = await cx.query(
      `SELECT method, amount FROM payments
        WHERE event_id = ? AND concept = 'garantia' AND kind = 'cobro' ORDER BY id LIMIT 1`,
      [eventoId]
    )
    if (cobros.length === 0) {
      await cx.rollback()
      return res.redirect('/garantias?error=sinCobro')
    }
    const cobro = cobros[0]

    // Una garantia no se devuelve dos veces
    const [yaDevueltas] = await cx.query(
      `SELECT id FROM payments WHERE event_id = ? AND concept = 'garantia' AND kind = 'devolucion'`,
      [eventoId]
    )
    if (yaDevueltas.length > 0) {
      await cx.rollback()
      return res.redirect('/garantias?error=yaDevuelta')
    }

    // Si se devuelve en efectivo, ese efectivo tiene que estar en el cajon de la caja elegida
    if (cobro.method === 'efectivo') {
      const resumen = await resumenSesion(cx, sesionElegida)
      if (aCentavos(cobro.amount) > resumen.saldo) {
        await cx.rollback()
        return res.redirect('/garantias?error=sinEfectivo')
      }
    }

    await cx.query(
      `INSERT INTO payments (cash_session_id, kind, concept, method, amount, event_id, approval_request_id)
       VALUES (?, 'devolucion', 'garantia', ?, ?, ?, ?)`,
      [sesionElegida, cobro.method, cobro.amount, eventoId, id]
    )
    await cx.query(
      `UPDATE approval_requests
          SET status = 'aprobada', reviewed_by = ?, reviewed_at = NOW(), review_comment = ?
        WHERE id = ?`,
      [req.user.id, comentario, id]
    )
    await cx.query("UPDATE events SET deposit_result = 'devuelta' WHERE id = ?", [eventoId])

    await cx.commit()
    return res.redirect('/garantias?ok=salonDevuelta')
  } catch (error) {
    await cx.rollback()
    throw error
  } finally {
    cx.release()
  }
}


// POST /garantias/salones/:id/rechazar     (el comentario es obligatorio)
// La garantia NO se devuelve: el evento queda con deposit_result = 'retenida'. El cajero ve el motivo
// en el resumen del evento.
async function rechazar(req, res) {
  const id = Number(req.params.id)
  const comentario = String(req.body.comentario || '').trim().slice(0, 255)
  if (!comentario) return res.redirect('/garantias?error=sinComentario')

  const cx = await db.getConnection()
  try {
    await cx.beginTransaction()

    const [solicitudes] = await cx.query(
      `SELECT id, event_id FROM approval_requests
        WHERE id = ? AND type = 'devolucion_garantia_evento' AND status = 'pendiente' FOR UPDATE`,
      [id]
    )
    if (solicitudes.length === 0) {
      await cx.rollback()
      return res.redirect('/garantias?error=noExiste')
    }

    await cx.query(
      `UPDATE approval_requests
          SET status = 'rechazada', reviewed_by = ?, reviewed_at = NOW(), review_comment = ?
        WHERE id = ?`,
      [req.user.id, comentario, id]
    )
    await cx.query("UPDATE events SET deposit_result = 'retenida' WHERE id = ?", [solicitudes[0].event_id])

    await cx.commit()
    return res.redirect('/garantias?ok=salonRechazada')
  } catch (error) {
    await cx.rollback()
    throw error
  } finally {
    cx.release()
  }
}

module.exports = { datosPestana, aprobar, rechazar }