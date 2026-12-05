const conexion = require('../database/db')
const { aCentavos, sesionAbierta, resumenSesion } = require('../utils/caja')
const { cuentasEvento, repartirDevolucion, fueraDePlazo, PLAZO_CANCELAR_HORAS } = require('../utils/eventos')
const { hoyMexico, sumarDias } = require('../utils/fechas')

// Version con promesas del pool, igual que en los demas controladores
const db = conexion.promise()

const MENSAJES_OK = {
  aprobada: 'Solicitud aprobada: la comanda quedó cancelada y la devolución se registró en la caja del cajero',
  rechazada: 'Solicitud rechazada: la comanda sigue su curso',
  aprobadaEvento: 'Alimentos del evento cancelados: el evento no tenía dinero de sobra, no hubo devolución',
  aprobadaEventoDevuelto: 'Alimentos del evento cancelados y dinero devuelto desde la caja elegida'
}
const MENSAJES_ERROR = {
  noExiste: 'La solicitud no existe o ya fue resuelta por otro administrador',
  sinComentario: 'Para rechazar escribe el motivo del rechazo',
  yaNoPendiente: 'La comanda ya no estaba pendiente (cocina la empezó), por eso la solicitud se rechazó automáticamente',
  sinCaja: 'No se puede aprobar: el cajero que la solicitó no tiene una caja abierta. Pídele que abra su caja y vuelve a aprobar.',
  sinEfectivo: 'No se puede aprobar: en la caja del cajero no hay suficiente efectivo para devolver. Pídele que registre una entrada de efectivo, o rechaza la solicitud.',
  cajaElegida: 'Elige la caja de un cajero que la tenga abierta para devolver el dinero al cliente. Si ya la cerró, elige otra.',
  sinEfectivoEvento: 'La caja elegida no tiene suficiente efectivo para esa devolución. Elige otra caja o pídele al cajero que registre una entrada.',
  noAlcanza: 'No se puede aprobar: lo pagado por el evento no alcanza para calcular la devolución. Revisa los cobros del evento.'
}

const formatoFecha = (() => {
  try {
    return new Intl.DateTimeFormat('es-MX', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Mexico_City' })
  } catch (error) {
    return new Intl.DateTimeFormat('es-MX', { dateStyle: 'short', timeStyle: 'short' })
  }
})()
// AAAA-MM-DD en hora de Mexico (para el filtro por fechas del navegador)
const formatoDia = (() => {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit' })
  } catch (error) {
    return new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' })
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
            o.table_number, o.customer_name, o.status AS estado_comanda, o.event_id, o.deliver_at,
            s.name AS salon, cl.name AS responsable,
            solicitante.name AS solicitante, ${SQL_TOTAL} AS total,
            (SELECT p.method FROM payments p
              WHERE p.order_id = o.id AND p.kind = 'cobro' ORDER BY p.id LIMIT 1) AS metodo_pago
       FROM approval_requests ar
       JOIN orders o ON o.id = ar.order_id
       JOIN users solicitante ON solicitante.id = ar.requested_by
       LEFT JOIN events ev ON ev.id = o.event_id
       LEFT JOIN spaces s ON s.id = ev.space_id
       LEFT JOIN customers cl ON cl.id = ev.customer_id
      WHERE ar.status = 'pendiente' AND ar.type IN ('cancelacion_comanda', 'cancelacion_alimentos_evento')
      ORDER BY ar.created_at ASC, ar.id ASC`
  )
  // Historico: ultimos 365 dias (el filtro por fechas se aplica en el navegador, como en caja)
  const [resueltas] = await db.query(
    `SELECT ar.id, ar.status, ar.reason, ar.review_comment, ar.reviewed_at,
            ar.amount, o.id AS comanda, o.type AS tipo_comanda, s.name AS salon,
            o.customer_name, cl.name AS responsable,
            solicitante.name AS solicitante, revisor.name AS revisor
       FROM approval_requests ar
       JOIN orders o ON o.id = ar.order_id
       JOIN users solicitante ON solicitante.id = ar.requested_by
       LEFT JOIN users revisor ON revisor.id = ar.reviewed_by
       LEFT JOIN events ev ON ev.id = o.event_id
       LEFT JOIN spaces s ON s.id = ev.space_id
       LEFT JOIN customers cl ON cl.id = ev.customer_id
      WHERE ar.status <> 'pendiente' AND ar.type IN ('cancelacion_comanda', 'cancelacion_alimentos_evento')
        AND ar.reviewed_at >= ?
      ORDER BY ar.reviewed_at DESC, ar.id DESC
      LIMIT 2000`,
    [sumarDias(hoyMexico(), -365)]
  )

  const destino = (r) => {
    if (r.tipo_comanda === 'evento') return 'Evento · ' + r.salon
    return r.tipo_comanda === 'aqui' ? 'Mesa ' + r.table_number : 'Para llevar'
  }

  // Alimentos de un EVENTO: se calcula cuanto dinero SOBRARIA al quitar esta comida
  // (pagado neto - nuevo total, si es positivo) y por que medios se devolveria.
  // Una comanda normal se devuelve completa por su medio, desde la caja de quien la pidio.
  const pendientesVista = []
  for (const r of pendientes) {
    const fila = {
      id: r.id,
      comanda: r.comanda,
      esEvento: r.tipo_comanda === 'evento',
      destino: destino(r),
      cliente: r.tipo_comanda === 'evento' ? r.responsable : r.customer_name,
      total: formatoDinero.format(Number(r.total)),
      metodo: r.metodo_pago,
      motivo: r.reason,
      solicitante: r.solicitante,
      fecha: formatoFecha.format(r.created_at),
      devolucion: formatoDinero.format(Number(r.total)),   // monto a devolver (texto)
      medios: r.metodo_pago || '',                          // medios de la devolucion (texto)
      pideCaja: false,
      noAlcanza: false,
      // Alimentos de evento pedidos con menos de 24 h para la entrega: el administrador decide la excepcion
      fueraPlazo: r.tipo_comanda === 'evento' && fueraDePlazo(r.deliver_at, r.created_at),
      limiteHoras: PLAZO_CANCELAR_HORAS,
      entrega: r.deliver_at ? formatoFecha.format(r.deliver_at) : ''
    }
    if (fila.esEvento) {
      const cuentas = await cuentasEvento(db, r.event_id)
      const nuevoTotal = cuentas.total - aCentavos(r.total)
      const excedente = Math.max(0, cuentas.pagado - nuevoTotal)
      fila.devolucion = formatoDinero.format(excedente / 100)
      fila.pideCaja = excedente > 0
      if (excedente > 0) {
        const partes = await repartirDevolucion(db, r.event_id, excedente)
        if (partes) fila.medios = partes.map((p) => p.method).join(' y ')
        else fila.noAlcanza = true
      } else {
        fila.medios = ''
      }
    }
    pendientesVista.push(fila)
  }

  res.render('solicitudes', {
    pendientes: pendientesVista,
    // Cajas abiertas de cajeros: de ahi sale el dinero que se devuelve en un evento
    cajas: (await db.query(
      `SELECT cs.id, u.name AS cajero, cs.opened_at
         FROM cash_sessions cs
         JOIN users u ON u.id = cs.user_id
         JOIN roles ro ON ro.id = u.role_id
        WHERE cs.closed_at IS NULL AND ro.name = 'cajero'
        ORDER BY cs.opened_at ASC`
    ))[0].map((c) => ({ id: c.id, cajero: c.cajero, abierta: formatoFecha.format(c.opened_at) })),
    resueltas: resueltas.map((r) => ({
      id: r.id,
      dia: r.reviewed_at ? formatoDia.format(r.reviewed_at) : '',
      cliente: r.tipo_comanda === 'evento' ? r.responsable : r.customer_name,
      comanda: r.comanda,
      destino: r.tipo_comanda === 'evento' ? 'Evento · ' + r.salon : '',
      monto: r.amount === null ? '' : formatoDinero.format(Number(r.amount)),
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


// GET /solicitudes/:id/detalle   (JSON: lo pide el boton "Detalles" de las resueltas)
// Resumen de la venta a la que pertenece la solicitud: quien compro, que, cuanto, como pago y
// que cajero la vendio. Sirve para pendientes y resueltas.
exports.detalle = async (req, res) => {
  const id = Number(req.params.id)
  const [filas] = await db.query(
    `SELECT ar.id, ar.status, ar.reason, ar.review_comment, ar.amount, ar.created_at AS solicitada,
            ar.reviewed_at, o.id AS comanda, o.type AS tipo_comanda, o.table_number, o.customer_name,
            o.notes, o.deliver_at, o.created_at AS vendida, o.event_id,
            s.name AS salon, cl.name AS responsable,
            cajero.name AS cajero, solicitante.name AS solicitante, revisor.name AS revisor,
            ${SQL_TOTAL} AS total
       FROM approval_requests ar
       JOIN orders o ON o.id = ar.order_id
       JOIN users cajero ON cajero.id = o.cashier_id
       JOIN users solicitante ON solicitante.id = ar.requested_by
       LEFT JOIN users revisor ON revisor.id = ar.reviewed_by
       LEFT JOIN events ev ON ev.id = o.event_id
       LEFT JOIN spaces s ON s.id = ev.space_id
       LEFT JOIN customers cl ON cl.id = ev.customer_id
      WHERE ar.id = ? AND ar.type IN ('cancelacion_comanda', 'cancelacion_alimentos_evento')`,
    [id]
  )
  if (filas.length === 0) return res.status(404).json({ ok: false, error: 'La solicitud no existe' })
  const r = filas[0]

  const [partidas] = await db.query(
    `SELECT oi.quantity, oi.unit_price, p.name,
            (SELECT COALESCE(SUM(oit.price), 0) FROM order_item_toppings oit WHERE oit.order_item_id = oi.id) AS extras,
            (SELECT GROUP_CONCAT(t.name ORDER BY t.name SEPARATOR ', ')
               FROM order_item_toppings oit JOIN toppings t ON t.id = oit.topping_id
              WHERE oit.order_item_id = oi.id) AS toppings,
            (SELECT GROUP_CONCAT(i.name ORDER BY i.name SEPARATOR ', ')
               FROM order_item_removed_ingredients rem JOIN ingredients i ON i.id = rem.ingredient_id
              WHERE rem.order_item_id = oi.id) AS sin
       FROM order_items oi JOIN products p ON p.id = oi.product_id
      WHERE oi.order_id = ? ORDER BY oi.id`,
    [r.comanda]
  )

  // Cobro y devoluciones ligados a esta venta (los alimentos de evento se pagan con el evento)
  const [cobros] = await db.query(
    `SELECT method, amount FROM payments WHERE order_id = ? AND kind = 'cobro' ORDER BY id`, [r.comanda]
  )
  const [devoluciones] = await db.query(
    `SELECT method, amount FROM payments WHERE approval_request_id = ? AND kind = 'devolucion' ORDER BY id`, [id]
  )

  const esEvento = r.tipo_comanda === 'evento'
  const datos = [
    ['Comanda', '#' + String(r.comanda).padStart(6, '0')],
    ['Destino', esEvento ? 'Evento · ' + r.salon : (r.tipo_comanda === 'aqui' ? 'Mesa ' + r.table_number : 'Para llevar')],
    [esEvento ? 'Responsable del evento' : 'Cliente', (esEvento ? r.responsable : r.customer_name) || '—'],
    ['Vendió (cajero)', r.cajero],
    ['Fecha de venta', formatoFecha.format(r.vendida)]
  ]
  if (esEvento && r.deliver_at) datos.push(['Entrega de alimentos', formatoFecha.format(r.deliver_at)])
  if (r.notes) datos.push(['Nota del pedido', r.notes])
  datos.push(['Solicitó la cancelación', r.solicitante + ' · ' + formatoFecha.format(r.solicitada)])
  datos.push(['Motivo', r.reason])
  datos.push(['Resultado', r.status === 'pendiente' ? 'Pendiente'
    : (r.status === 'aprobada' ? 'Aprobada' : 'Rechazada') + (r.revisor ? ' por ' + r.revisor : '')
      + (r.reviewed_at ? ' · ' + formatoFecha.format(r.reviewed_at) : '')])
  if (r.review_comment) datos.push(['Comentario del administrador', r.review_comment])

  const pagos = cobros.map((c) => 'Cobro ' + c.method + ' · ' + formatoDinero.format(Number(c.amount)))
  if (esEvento && cobros.length === 0) pagos.push('Se paga junto con el evento (no tiene cobro propio)')
  devoluciones.forEach((d) => pagos.push('Devolución ' + d.method + ' · ' + formatoDinero.format(Number(d.amount))))

  return res.json({
    ok: true,
    titulo: 'Detalles de la venta',
    datos,
    partidas: partidas.map((p) => {
      const extra = []
      if (p.toppings) extra.push('Extras: ' + p.toppings)
      if (p.sin) extra.push('Sin: ' + p.sin)
      return {
        nombre: p.name,
        cantidad: p.quantity,
        detalle: extra.join(' · '),
        importe: formatoDinero.format(p.quantity * (Number(p.unit_price) + Number(p.extras)))
      }
    }),
    total: formatoDinero.format(Number(r.total)),
    pagos
  })
}

// Aprobar y rechazar comparten el inicio: tomar la solicitud pendiente BLOQUEADA, para que
// dos administradores no la resuelvan a la vez. Devuelve null si ya no esta pendiente.
async function tomarSolicitud(cx, id) {
  // Solo solicitudes de comandas o de alimentos de evento (las de brincolines y salones tienen su pantalla)
  const [filas] = await cx.query(
    `SELECT ar.id, ar.order_id, ar.requested_by, o.event_id
       FROM approval_requests ar JOIN orders o ON o.id = ar.order_id
      WHERE ar.id = ? AND ar.status = 'pendiente'
        AND ar.type IN ('cancelacion_comanda', 'cancelacion_alimentos_evento') FOR UPDATE`, [id]
  )
  return filas.length ? filas[0] : null
}

// POST /solicitudes/:id/aprobar   (comentario opcional)
// Aprobar = la comanda pasa a 'cancelada' Y se registra la DEVOLUCION del dinero (sprint 4):
//   - por el mismo medio de pago con que se cobro,
//   - en la caja ABIERTA del cajero que pidio la cancelacion (de ahi sale el dinero),
//   - ligada a esta solicitud (payments.approval_request_id): sin aprobacion no hay devolucion.
// Todo va en una sola transaccion: si no se puede devolver, la comanda tampoco se cancela.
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

    // Alimentos de un evento: se bloquea el evento (los cobros del salon esperan) antes de tocar dinero
    if (solicitud.event_id) {
      await cx.query('SELECT id FROM events WHERE id = ? FOR UPDATE', [solicitud.event_id])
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

    // ---- Alimentos de un EVENTO ----
    // El dinero no se devuelve completo: solo lo que SOBRA al quitar la comida (lo pagado, neto de
    // devoluciones, menos el nuevo total del evento). Si no sobra nada, no se devuelve nada.
    // El administrador elige la caja abierta de un cajero (el cliente se presenta en alguna) y la
    // devolucion se parte por los medios con que se pago el evento (utils/eventos.repartirDevolucion).
    if (solicitud.event_id) {
      const cuentas = await cuentasEvento(cx, solicitud.event_id) // ya sin esta comida: la cancelacion va en la misma transaccion
      const excedente = Math.max(0, -cuentas.saldo)

      if (excedente > 0) {
        const sesionElegida = Number(req.body.sesion)
        const [cajas] = await cx.query(
          `SELECT cs.id FROM cash_sessions cs
             JOIN users u ON u.id = cs.user_id
             JOIN roles ro ON ro.id = u.role_id
            WHERE cs.id = ? AND cs.closed_at IS NULL AND ro.name = 'cajero' FOR UPDATE`,
          [sesionElegida]
        )
        if (cajas.length === 0) {
          await cx.rollback() // deshace tambien la cancelacion
          return res.redirect('/solicitudes?error=cajaElegida')
        }

        const partes = await repartirDevolucion(cx, solicitud.event_id, excedente)
        if (!partes) {
          await cx.rollback()
          return res.redirect('/solicitudes?error=noAlcanza')
        }

        const enEfectivo = partes.filter((p) => p.method === 'efectivo').reduce((t, p) => t + p.centavos, 0)
        if (enEfectivo > 0) {
          const resumen = await resumenSesion(cx, sesionElegida)
          if (enEfectivo > resumen.saldo) {
            await cx.rollback()
            return res.redirect('/solicitudes?error=sinEfectivoEvento')
          }
        }

        for (const parte of partes) {
          await cx.query(
            `INSERT INTO payments (cash_session_id, kind, concept, method, amount, event_id, approval_request_id)
             VALUES (?, 'devolucion', ?, ?, ?, ?, ?)`,
            [sesionElegida, parte.concept, parte.method, parte.centavos / 100, solicitud.event_id, id]
          )
        }
      }

      await cx.query(
        `UPDATE approval_requests
            SET status = 'aprobada', reviewed_by = ?, reviewed_at = NOW(), review_comment = ?, amount = ?
          WHERE id = ?`,
        [req.user.id, comentario, excedente > 0 ? excedente / 100 : null, id]
      )
      await cx.commit()
      return res.redirect('/solicitudes?ok=' + (excedente > 0 ? 'aprobadaEventoDevuelto' : 'aprobadaEvento'))
    }

    // ---- Devolucion del dinero (comanda normal) ----
    // El pago original de la comanda (el cobro): de ahi salen el medio de pago y el monto.
    const [cobros] = await cx.query(
      `SELECT id, method, amount FROM payments
        WHERE order_id = ? AND kind = 'cobro' ORDER BY id LIMIT 1`,
      [solicitud.order_id]
    )
    const cobro = cobros[0]

    if (cobro) {
      // El dinero sale de la caja abierta del cajero que lo solicito. FOR UPDATE (true): si en
      // otra pestaña esta cobrando o haciendo su corte, esta operacion espera su turno.
      const sesionId = await sesionAbierta(cx, solicitud.requested_by, true)
      if (!sesionId) {
        await cx.rollback() // deshace tambien la cancelacion de la comanda
        return res.redirect('/solicitudes?error=sinCaja')
      }

      // Si se devuelve en efectivo, ese efectivo tiene que estar en el cajon
      if (cobro.method === 'efectivo') {
        const resumen = await resumenSesion(cx, sesionId)
        if (aCentavos(cobro.amount) > resumen.saldo) {
          await cx.rollback()
          return res.redirect('/solicitudes?error=sinEfectivo')
        }
      }

      await cx.query(
        `INSERT INTO payments (cash_session_id, kind, concept, method, amount, order_id, approval_request_id)
         VALUES (?, 'devolucion', 'comanda', ?, ?, ?, ?)`,
        [sesionId, cobro.method, cobro.amount, solicitud.order_id, id]
      )
    }

    // payment_id y amount dejan en la solicitud QUE pago se devolvio y cuanto
    await cx.query(
      `UPDATE approval_requests
          SET status = 'aprobada', reviewed_by = ?, reviewed_at = NOW(), review_comment = ?,
              payment_id = ?, amount = ?
        WHERE id = ?`,
      [req.user.id, comentario, cobro ? cobro.id : null, cobro ? cobro.amount : null, id]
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