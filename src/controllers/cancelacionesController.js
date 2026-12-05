const conexion = require('../database/db')
const { leerMonto, resumenSesion } = require('../utils/caja')
const { hoyMexico, sumarDias } = require('../utils/fechas')
const { pagadoNeto, repartir } = require('../utils/cancelaciones')

// Version con promesas del pool, igual que en los demas controladores
const db = conexion.promise()

// Cancelar la RENTA de un brincolin o un EVENTO en salon (punto 11).
//   - El cajero pide la cancelacion y escribe el motivo (no decide dinero).
//   - El administrador la aprueba, decide cuanto se devuelve ($0 hasta lo pagado) y de que caja sale, o la rechaza.
//   - Mientras la solicitud espera, la renta o el evento siguen vigentes.
//   - Solo se puede cancelar mientras NO se haya entregado:
//       renta  -> sigue 'agendada' y su fecha no ha pasado (las rentas no tienen estado "entregada")
//       evento -> sigue 'apartado' (todavia no se entrega el salon)
//   - Al aprobar: la renta pasa a 'cancelada' / el evento a 'cancelado' (no se borran) y sus reservas
//     (bouncer_bookings) se eliminan para que la fecha vuelva a quedar libre.

const TIPOS = ['cancelacion_renta', 'cancelacion_evento']

const MENSAJES_OK = {
  aprobada: 'Cancelación aprobada: la fecha quedó libre',
  aprobadaDevuelto: 'Cancelación aprobada: la fecha quedó libre y el dinero se devolvió desde la caja elegida',
  rechazada: 'Solicitud rechazada: la renta o el evento siguen vigentes'
}
const MENSAJES_ERROR = {
  noExiste: 'La solicitud no existe o ya fue resuelta por otro administrador',
  sinComentario: 'Para rechazar escribe el motivo del rechazo',
  monto: 'Escribe cuánto se devuelve (solo números, hasta 2 decimales; puede ser 0)',
  montoExcede: 'No se puede devolver más de lo que el cliente ha pagado',
  cajaElegida: 'Elige la caja de un cajero que la tenga abierta para devolver el dinero. Si ya la cerró, elige otra.',
  sinEfectivo: 'La caja elegida no tiene suficiente efectivo para devolver. Elige otra caja o pídele al cajero que registre una entrada.',
  yaNoVigente: 'Ya no se podía cancelar (se entregó, ya pasó la fecha o cambió de estado): la solicitud se rechazó automáticamente'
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
const CONCEPTOS = {
  renta_brincolin: 'Renta de brincolín', anticipo_evento: 'Anticipo del evento', saldo_evento: 'Saldo del evento',
  pago_total_evento: 'Pago total del evento', garantia: 'Garantía', comanda: 'Comanda'
}
const formatoDinero = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' })


// ===================== CAJERO: SOLICITAR LA CANCELACION =====================

// POST /caja/brincolines/rentas/:id/cancelar   (llega: motivo)
exports.solicitarRenta = async (req, res) => {
  const id = Number(req.params.id)
  const volver = (consulta) => res.redirect('/caja/brincolines/rentas/' + id + '?' + consulta)

  const motivo = String(req.body.motivo || '').trim()
  if (!motivo || motivo.length > 255) return volver('error=motivo')

  const cx = await db.getConnection()
  try {
    await cx.beginTransaction()

    // FOR UPDATE: si el administrador resuelve otra solicitud de esta renta al mismo tiempo, uno espera al otro
    const [rentas] = await cx.query(
      `SELECT r.id FROM bouncer_rentals r
         JOIN bouncer_bookings bk ON bk.rental_id = r.id
        WHERE r.id = ? AND r.status = 'agendada' AND r.verification_result IS NULL AND bk.booking_date >= ?
          FOR UPDATE`,
      [id, hoyMexico()]
    )
    if (rentas.length === 0) {
      await cx.rollback()
      return volver('error=noVigente')
    }

    const [abiertas] = await cx.query(
      "SELECT id FROM approval_requests WHERE rental_id = ? AND type = 'cancelacion_renta' AND status = 'pendiente'", [id]
    )
    if (abiertas.length > 0) {
      await cx.rollback()
      return volver('error=yaSolicitada')
    }

    await cx.query(
      "INSERT INTO approval_requests (type, reason, rental_id, requested_by) VALUES ('cancelacion_renta', ?, ?, ?)",
      [motivo, id, req.user.id]
    )
    await cx.commit()
    return volver('ok=cancelacion')
  } catch (error) {
    await cx.rollback()
    throw error
  } finally {
    cx.release()
  }
}

// POST /caja/espacios/eventos/:id/cancelar   (llega: motivo)
// Usa los mismos codigos de aviso que la pantalla del evento (rentaEspaciosController): motivo, noApartado, yaSolicitada
exports.solicitarEvento = async (req, res) => {
  const id = Number(req.params.id)
  const volver = (consulta) => res.redirect('/caja/espacios/eventos/' + id + '?' + consulta)

  const motivo = String(req.body.motivo || '').trim()
  if (!motivo || motivo.length > 255) return volver('error=motivo')

  const cx = await db.getConnection()
  try {
    await cx.beginTransaction()

    const [eventos] = await cx.query("SELECT id FROM events WHERE id = ? AND status = 'apartado' FOR UPDATE", [id])
    if (eventos.length === 0) {
      await cx.rollback()
      return volver('error=noApartado')
    }

    const [abiertas] = await cx.query(
      "SELECT id FROM approval_requests WHERE event_id = ? AND type = 'cancelacion_evento' AND status = 'pendiente'", [id]
    )
    if (abiertas.length > 0) {
      await cx.rollback()
      return volver('error=yaSolicitada')
    }

    await cx.query(
      "INSERT INTO approval_requests (type, reason, event_id, requested_by) VALUES ('cancelacion_evento', ?, ?, ?)",
      [motivo, id, req.user.id]
    )
    await cx.commit()
    return volver('ok=cancelacion')
  } catch (error) {
    await cx.rollback()
    throw error
  } finally {
    cx.release()
  }
}


// ===================== ADMINISTRADOR: REVISAR LAS CANCELACIONES =====================

// GET /cancelaciones
exports.listar = async (req, res) => {
  const [pendientes] = await db.query(
    `SELECT ar.id, ar.type, ar.reason, ar.created_at, ar.rental_id, ar.event_id,
            solicitante.name AS solicitante,
            COALESCE(cr.name, ce.name) AS cliente,
            b.name AS brincolin, s.name AS salon,
            COALESCE(DATE_FORMAT(bk.booking_date, '%d/%m/%Y'), DATE_FORMAT(ev.event_date, '%d/%m/%Y')) AS fecha
       FROM approval_requests ar
       JOIN users solicitante ON solicitante.id = ar.requested_by
       LEFT JOIN bouncer_rentals r  ON r.id = ar.rental_id
       LEFT JOIN customers cr       ON cr.id = r.customer_id
       LEFT JOIN bouncer_bookings bk ON bk.rental_id = r.id
       LEFT JOIN bouncers b         ON b.id = bk.bouncer_id
       LEFT JOIN events ev          ON ev.id = ar.event_id
       LEFT JOIN customers ce       ON ce.id = ev.customer_id
       LEFT JOIN spaces s           ON s.id = ev.space_id
      WHERE ar.status = 'pendiente' AND ar.type IN (?)
      ORDER BY ar.created_at ASC, ar.id ASC`,
    [TIPOS]
  )

  const filas = []
  for (const p of pendientes) {
    const esRenta = p.type === 'cancelacion_renta'
    const neto = await pagadoNeto(db, esRenta ? 'rental_id' : 'event_id', esRenta ? p.rental_id : p.event_id)
    filas.push({
      id: p.id,
      esRenta,
      folio: String(esRenta ? p.rental_id : p.event_id).padStart(6, '0'),
      detalle: esRenta ? (p.brincolin || '—') : 'Salón ' + p.salon,
      cliente: p.cliente,
      fecha: p.fecha || '—',
      motivo: p.reason,
      solicitante: p.solicitante,
      creada: formatoFecha.format(p.created_at),
      pagado: formatoDinero.format(neto.total / 100),
      pagadoCent: neto.total,
      medios: neto.medios.map((m) => m.method).join(' y ')
    })
  }

  // Historico: ultimos 365 dias (el filtro por fechas se aplica en el navegador, como en caja)
  const [resueltas] = await db.query(
    `SELECT ar.id, ar.type, ar.status, ar.reason, ar.review_comment, ar.reviewed_at, ar.amount,
            COALESCE(ar.rental_id, ar.event_id) AS folio, s.name AS salon,
            COALESCE(cr.name, ce.name) AS cliente,
            solicitante.name AS solicitante, revisor.name AS revisor
       FROM approval_requests ar
       JOIN users solicitante ON solicitante.id = ar.requested_by
       LEFT JOIN users revisor ON revisor.id = ar.reviewed_by
       LEFT JOIN bouncer_rentals r ON r.id = ar.rental_id
       LEFT JOIN customers cr ON cr.id = r.customer_id
       LEFT JOIN events ev ON ev.id = ar.event_id
       LEFT JOIN customers ce ON ce.id = ev.customer_id
       LEFT JOIN spaces s ON s.id = ev.space_id
      WHERE ar.status <> 'pendiente' AND ar.type IN (?)
        AND ar.reviewed_at >= ?
      ORDER BY ar.reviewed_at DESC, ar.id DESC
      LIMIT 2000`,
    [TIPOS, sumarDias(hoyMexico(), -365)]
  )

  const [cajas] = await db.query(
    `SELECT cs.id, u.name AS cajero, cs.opened_at
       FROM cash_sessions cs
       JOIN users u ON u.id = cs.user_id
       JOIN roles ro ON ro.id = u.role_id
      WHERE cs.closed_at IS NULL AND ro.name = 'cajero'
      ORDER BY cs.opened_at ASC`
  )

  res.render('cancelaciones', {
    pendientes: filas,
    cajas: cajas.map((c) => ({ id: c.id, cajero: c.cajero, abierta: formatoFecha.format(c.opened_at) })),
    resueltas: resueltas.map((r) => ({
      id: r.id,
      dia: r.reviewed_at ? formatoDia.format(r.reviewed_at) : '',
      cliente: r.cliente || '',
      tipo: r.type === 'cancelacion_renta' ? 'Renta de brincolín' : 'Evento · ' + r.salon,
      folio: String(r.folio).padStart(6, '0'),
      estado: r.status,
      monto: r.amount === null ? '' : formatoDinero.format(Number(r.amount)),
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

// GET /cancelaciones/:id/detalle   (JSON: lo pide el boton "Detalles" de las resueltas)
// Resumen de la venta (renta o evento) a la que pertenece la cancelacion.
exports.detalle = async (req, res) => {
  const id = Number(req.params.id)
  const [sols] = await db.query(
    `SELECT ar.id, ar.type, ar.status, ar.reason, ar.review_comment, ar.amount, ar.created_at AS solicitada,
            ar.reviewed_at, ar.rental_id, ar.event_id,
            solicitante.name AS solicitante, revisor.name AS revisor
       FROM approval_requests ar
       JOIN users solicitante ON solicitante.id = ar.requested_by
       LEFT JOIN users revisor ON revisor.id = ar.reviewed_by
      WHERE ar.id = ? AND ar.type IN (?)`,
    [id, TIPOS]
  )
  if (sols.length === 0) return res.status(404).json({ ok: false, error: 'La solicitud no existe' })
  const sol = sols[0]
  const esRenta = sol.type === 'cancelacion_renta'
  const columna = esRenta ? 'rental_id' : 'event_id'
  const objetoId = esRenta ? sol.rental_id : sol.event_id

  const datos = []
  const partidas = []
  let total = 0

  if (esRenta) {
    const [filas] = await db.query(
      `SELECT r.price, r.deposit_amount, r.delivery_address, r.status, r.created_at,
              DATE_FORMAT(COALESCE(bk.booking_date, r.cancelled_date), '%d/%m/%Y') AS fecha,
              COALESCE(b.name, bc.name) AS brincolin,
              c.name AS cliente, c.phone, cajero.name AS cajero
         FROM bouncer_rentals r
         JOIN customers c ON c.id = r.customer_id
         JOIN users cajero ON cajero.id = r.created_by
         LEFT JOIN bouncer_bookings bk ON bk.rental_id = r.id
         LEFT JOIN bouncers b ON b.id = bk.bouncer_id
         LEFT JOIN bouncers bc ON bc.id = r.cancelled_bouncer_id
        WHERE r.id = ?`, [objetoId]
    )
    if (filas.length === 0) return res.status(404).json({ ok: false, error: 'La renta ya no existe' })
    const r = filas[0]
    datos.push(['Renta', '#' + String(objetoId).padStart(6, '0')])
    datos.push(['Cliente', r.cliente + ' · ' + r.phone])
    datos.push(['Brincolín', r.brincolin || '—'])
    datos.push(['Fecha de la renta', r.fecha || '—'])
    datos.push(['Dirección de entrega', r.delivery_address])
    datos.push(['Vendió (cajero)', r.cajero])
    datos.push(['Fecha de venta', formatoFecha.format(r.created_at)])
    partidas.push({ nombre: 'Renta del brincolín', cantidad: 1, detalle: '', importe: formatoDinero.format(Number(r.price)) })
    partidas.push({ nombre: 'Garantía', cantidad: 1, detalle: '', importe: formatoDinero.format(Number(r.deposit_amount)) })
    total = Number(r.price) + Number(r.deposit_amount)
  } else {
    const [filas] = await db.query(
      `SELECT ev.space_price, ev.deposit_amount, ev.status, ev.created_at, ev.notes,
              DATE_FORMAT(ev.event_date, '%d/%m/%Y') AS fecha,
              s.name AS salon, c.name AS cliente, c.phone, cajero.name AS cajero
         FROM events ev
         JOIN customers c ON c.id = ev.customer_id
         JOIN spaces s ON s.id = ev.space_id
         JOIN users cajero ON cajero.id = ev.created_by
        WHERE ev.id = ?`, [objetoId]
    )
    if (filas.length === 0) return res.status(404).json({ ok: false, error: 'El evento ya no existe' })
    const e = filas[0]
    datos.push(['Evento', '#' + String(objetoId).padStart(6, '0')])
    datos.push(['Responsable', e.cliente + ' · ' + e.phone])
    datos.push(['Salón', e.salon])
    datos.push(['Fecha del evento', e.fecha])
    datos.push(['Vendió (cajero)', e.cajero])
    datos.push(['Fecha de venta', formatoFecha.format(e.created_at)])
    if (e.notes) datos.push(['Nota', e.notes])
    partidas.push({ nombre: 'Salón ' + e.salon, cantidad: 1, detalle: '', importe: formatoDinero.format(Number(e.space_price)) })
    partidas.push({ nombre: 'Garantía', cantidad: 1, detalle: '', importe: formatoDinero.format(Number(e.deposit_amount)) })
    total = Number(e.space_price) + Number(e.deposit_amount)
  }

  datos.push(['Solicitó la cancelación', sol.solicitante + ' · ' + formatoFecha.format(sol.solicitada)])
  datos.push(['Motivo', sol.reason])
  datos.push(['Resultado', (sol.status === 'aprobada' ? 'Aprobada' : 'Rechazada') + (sol.revisor ? ' por ' + sol.revisor : '')
    + (sol.reviewed_at ? ' · ' + formatoFecha.format(sol.reviewed_at) : '')])
  if (sol.review_comment) datos.push(['Comentario del administrador', sol.review_comment])

  // Cobros de la renta/evento y la devolucion que se hizo al aprobar esta cancelacion
  const [cobros] = await db.query(
    `SELECT concept, method, amount FROM payments WHERE ${columna} = ? AND kind = 'cobro' ORDER BY id`, [objetoId]
  )
  const [devoluciones] = await db.query(
    `SELECT concept, method, amount FROM payments WHERE approval_request_id = ? AND kind = 'devolucion' ORDER BY id`, [id]
  )
  const pagos = cobros.map((p) => (CONCEPTOS[p.concept] || p.concept) + ' · ' + p.method + ' · ' + formatoDinero.format(Number(p.amount)))
  devoluciones.forEach((p) => pagos.push('Devolución · ' + p.method + ' · ' + formatoDinero.format(Number(p.amount))))

  return res.json({
    ok: true,
    titulo: esRenta ? 'Detalles de la renta' : 'Detalles del evento',
    datos,
    encabezadoPartidas: 'Concepto',
    partidas,
    totalEtiqueta: 'Total (precio + garantía)',
    total: formatoDinero.format(total),
    pagos
  })
}

// POST /cancelaciones/:id/aprobar   (llega: monto = cuanto se devuelve, sesion = caja elegida, comentario opcional)
// Todo va en UNA transaccion: si no se puede devolver el dinero, tampoco se cancela nada.
exports.aprobar = async (req, res) => {
  const id = Number(req.params.id)
  const comentario = String(req.body.comentario || '').trim().slice(0, 255) || null

  const montoCent = leerMonto(req.body.monto, true) // puede ser $0: se cancela sin devolver nada
  if (montoCent === null) return res.redirect('/cancelaciones?error=monto')

  const cx = await db.getConnection()
  try {
    await cx.beginTransaction()

    // La solicitud, bloqueada: dos administradores no la resuelven a la vez
    const [solicitudes] = await cx.query(
      `SELECT id, type, rental_id, event_id FROM approval_requests
        WHERE id = ? AND status = 'pendiente' AND type IN (?) FOR UPDATE`,
      [id, TIPOS]
    )
    if (solicitudes.length === 0) {
      await cx.rollback()
      return res.redirect('/cancelaciones?error=noExiste')
    }
    const sol = solicitudes[0]
    const esRenta = sol.type === 'cancelacion_renta'
    const columna = esRenta ? 'rental_id' : 'event_id'
    const objetoId = esRenta ? sol.rental_id : sol.event_id

    // Sigue vigente? (entre la solicitud y la aprobacion pudo pasar la fecha o entregarse)
    const [vigente] = esRenta
      ? await cx.query(
          `SELECT r.id FROM bouncer_rentals r
             JOIN bouncer_bookings bk ON bk.rental_id = r.id
            WHERE r.id = ? AND r.status = 'agendada' AND r.verification_result IS NULL AND bk.booking_date >= ?
              FOR UPDATE`,
          [objetoId, hoyMexico()]
        )
      : await cx.query("SELECT id FROM events WHERE id = ? AND status = 'apartado' FOR UPDATE", [objetoId])
    if (vigente.length === 0) {
      await cx.query(
        `UPDATE approval_requests
            SET status = 'rechazada', reviewed_by = ?, reviewed_at = NOW(),
                review_comment = 'Rechazada automáticamente: ya no se podía cancelar'
          WHERE id = ?`,
        [req.user.id, id]
      )
      await cx.commit()
      return res.redirect('/cancelaciones?error=yaNoVigente')
    }

    // ---- Dinero: lo que el administrador decidio devolver ----
    const neto = await pagadoNeto(cx, columna, objetoId)
    if (montoCent > neto.total) {
      await cx.rollback()
      return res.redirect('/cancelaciones?error=montoExcede')
    }

    if (montoCent > 0) {
      // El cliente se presenta en la caja de ALGUN cajero: el administrador elige cual (debe estar abierta)
      const sesionElegida = Number(req.body.sesion)
      const [cajas] = await cx.query(
        `SELECT cs.id FROM cash_sessions cs
           JOIN users u ON u.id = cs.user_id
           JOIN roles ro ON ro.id = u.role_id
          WHERE cs.id = ? AND cs.closed_at IS NULL AND ro.name = 'cajero' FOR UPDATE`,
        [sesionElegida]
      )
      if (cajas.length === 0) {
        await cx.rollback()
        return res.redirect('/cancelaciones?error=cajaElegida')
      }

      const partes = repartir(neto.medios, montoCent)
      const enEfectivo = partes.filter((p) => p.method === 'efectivo').reduce((t, p) => t + p.centavos, 0)
      if (enEfectivo > 0) {
        const resumen = await resumenSesion(cx, sesionElegida)
        if (enEfectivo > resumen.saldo) {
          await cx.rollback()
          return res.redirect('/cancelaciones?error=sinEfectivo')
        }
      }

      for (const parte of partes) {
        await cx.query(
          `INSERT INTO payments (cash_session_id, kind, concept, method, amount, ${columna}, approval_request_id)
           VALUES (?, 'devolucion', ?, ?, ?, ?, ?)`,
          [sesionElegida, parte.concept, parte.method, parte.centavos / 100, objetoId, id]
        )
      }
    }

    // ---- Cancelar y liberar la fecha ----
    if (esRenta) {
      // Antes de borrar la reserva, la renta guarda el brincolin y la fecha que tenia (para el historico)
      await cx.query(
        `UPDATE bouncer_rentals r
           JOIN bouncer_bookings bk ON bk.rental_id = r.id
            SET r.status = 'cancelada', r.cancelled_bouncer_id = bk.bouncer_id, r.cancelled_date = bk.booking_date
          WHERE r.id = ?`,
        [objetoId]
      )
      await cx.query('DELETE FROM bouncer_bookings WHERE rental_id = ?', [objetoId])
    } else {
      await cx.query("UPDATE events SET status = 'cancelado' WHERE id = ?", [objetoId])
      await cx.query('DELETE FROM bouncer_bookings WHERE event_id = ?', [objetoId])
      // Los alimentos del evento tambien se cancelan, y si habia una solicitud de cancelar solo los alimentos, ya no tiene sentido
      await cx.query(
        `UPDATE approval_requests
            SET status = 'rechazada', reviewed_by = ?, reviewed_at = NOW(),
                review_comment = 'Rechazada automáticamente: se canceló todo el evento'
          WHERE status = 'pendiente' AND order_id IN (SELECT id FROM orders WHERE event_id = ?)`,
        [req.user.id, objetoId]
      )
      await cx.query(
        `UPDATE orders SET status = 'cancelada', cancelled_at = NOW()
          WHERE event_id = ? AND status NOT IN ('cancelada', 'entregada')`,
        [objetoId]
      )
    }

    await cx.query(
      `UPDATE approval_requests
          SET status = 'aprobada', reviewed_by = ?, reviewed_at = NOW(), review_comment = ?, amount = ?
        WHERE id = ?`,
      [req.user.id, comentario, montoCent / 100, id]
    )
    await cx.commit()
    return res.redirect('/cancelaciones?ok=' + (montoCent > 0 ? 'aprobadaDevuelto' : 'aprobada'))
  } catch (error) {
    await cx.rollback()
    throw error
  } finally {
    cx.release()
  }
}

// POST /cancelaciones/:id/rechazar   (el comentario es obligatorio: queda como explicacion al cajero)
exports.rechazar = async (req, res) => {
  const id = Number(req.params.id)
  const comentario = String(req.body.comentario || '').trim().slice(0, 255)
  if (!comentario) return res.redirect('/cancelaciones?error=sinComentario')

  const [resultado] = await db.query(
    `UPDATE approval_requests
        SET status = 'rechazada', reviewed_by = ?, reviewed_at = NOW(), review_comment = ?
      WHERE id = ? AND status = 'pendiente' AND type IN (?)`,
    [req.user.id, comentario, id, TIPOS]
  )
  if (resultado.affectedRows === 0) return res.redirect('/cancelaciones?error=noExiste')
  return res.redirect('/cancelaciones?ok=rechazada')
}