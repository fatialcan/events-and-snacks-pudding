const conexion = require('../database/db')
const { aCentavos, leerMonto, resumenSesion } = require('../utils/caja')

// Version con promesas del pool, igual que en los demas controladores
const db = conexion.promise()
const { hoyMexico, sumarDias } = require('../utils/fechas')
const { reglaOfrecer } = require('../utils/brincolines')
const garantiasSalones = require('./garantiasSalonesController')

const MENSAJES_OK = {
  aprobada: 'Garantía devuelta: el movimiento quedó en la caja elegida',
  rechazada: 'Solicitud rechazada: la garantía no se devuelve',
  danoCliente: 'Daño registrado como del cliente: la garantía se retiene y la renta quedó finalizada',
  danoNegocio: 'Daño registrado como del negocio: se devolvió la garantía y la renta quedó finalizada',
  reparado: 'Brincolín marcado como reparado: ya está disponible',
  cambio: 'Brincolín cambiado: la renta quedó con el nuevo y el que falló quedó como dañado',
  cambioDiferencia: 'Brincolín cambiado, diferencia devuelta desde la caja elegida y el que falló quedó como dañado',
  reembolso: 'Pago completo devuelto: la renta se canceló y el brincolín que falló quedó como dañado',
  salonDevuelta: 'Garantía del salón devuelta: el movimiento quedó en la caja elegida',
  salonRechazada: 'Solicitud rechazada: la garantía del salón se retiene'
}
const MENSAJES_ERROR = {
  noExiste: 'La solicitud no existe o ya fue resuelta por otro administrador',
  sinComentario: 'Para rechazar escribe el motivo del rechazo',
  sinCaja: 'Elige la caja de un cajero que la tenga abierta. Si ya la cerró, elige otra.',
  sinCobro: 'No se encontró el cobro original de la garantía, por eso no se puede devolver',
  yaDevuelta: 'Esa garantía ya tiene una devolución registrada',
  opcion: 'Elige la solución: otro brincolín o devolver el pago completo',
  afectadaNoExiste: 'Esa renta ya no está agendada o su fecha ya pasó',
  brincolinNoLibre: 'Ese brincolín ya no está libre para esa fecha. Elige otro.',
  yaTieneDevolucion: 'Esa renta ya tiene una devolución registrada',
  origen: 'Elige si el daño fue del cliente o del negocio',
  costo: 'Escribe el costo del daño (solo números, hasta 2 decimales; puede ser 0)',
  danoNoExiste: 'Ese daño ya fue decidido o la renta ya no está en revisión',
  pendienteDano: 'Primero decide de quién fue el daño de ese brincolín',
  noDanado: 'Ese brincolín ya no está marcado como dañado',
  sinEfectivo: 'La caja elegida no tiene suficiente efectivo para devolver la garantía. Elige otra caja o pídele al cajero que registre una entrada.'
}

const formatoFecha = (() => {
  try {
    return new Intl.DateTimeFormat('es-MX', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Mexico_City' })
  } catch (error) {
    return new Intl.DateTimeFormat('es-MX', { dateStyle: 'short', timeStyle: 'short' })
  }
})()
const formatoDinero = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' })
// AAAA-MM-DD en hora de Mexico (para el filtro por rango de fechas del historial)
const CONCEPTOS = {
  renta_brincolin: 'Renta de brincolín', anticipo_evento: 'Anticipo del evento', saldo_evento: 'Saldo del evento',
  pago_total_evento: 'Pago total del evento', garantia: 'Garantía', comanda: 'Comanda'
}
const formatoDia = (() => {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit' })
  } catch (error) {
    return new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' })
  }
})()


// ===================== GARANTIAS Y DEVOLUCIONES (administrador) =====================

// GET /garantias
// Bloque 1: garantias por devolver. Limpieza deja el brincolin listo ("Verificado y limpio") y eso
// crea una solicitud 'devolucion_garantia'. Aqui el administrador la aprueba o la rechaza.
// El cliente se presenta en la caja de ALGUN cajero a pedir su garantia: el administrador elige
// esa caja, y de ahi se registra la devolucion. Solo se ofrecen cajas ABIERTAS de cajeros.
exports.mostrar = async (req, res) => {
  const [pendientes] = await db.query(
    `SELECT ar.id, ar.reason, ar.amount, ar.created_at,
            r.id AS renta, DATE_FORMAT(bk.booking_date, '%d/%m/%Y') AS fecha_evento,
            b.name AS brincolin, c.name AS cliente, solicitante.name AS solicitante,
            (SELECT p.method FROM payments p
              WHERE p.rental_id = r.id AND p.concept = 'garantia' AND p.kind = 'cobro'
              ORDER BY p.id LIMIT 1) AS metodo_pago
       FROM approval_requests ar
       JOIN bouncer_rentals r ON r.id = ar.rental_id
       JOIN bouncer_bookings bk ON bk.rental_id = r.id
       JOIN bouncers b ON b.id = bk.bouncer_id
       JOIN customers c ON c.id = r.customer_id
       JOIN users solicitante ON solicitante.id = ar.requested_by
      WHERE ar.type = 'devolucion_garantia' AND ar.status = 'pendiente'
      ORDER BY ar.created_at ASC, ar.id ASC`
  )

  // Cajas abiertas de cajeros: entre ellas elige el administrador
  const [cajas] = await db.query(
    `SELECT cs.id, u.name AS cajero, cs.opened_at
       FROM cash_sessions cs
       JOIN users u ON u.id = cs.user_id
       JOIN roles ro ON ro.id = u.role_id
      WHERE cs.closed_at IS NULL AND ro.name = 'cajero'
      ORDER BY u.name`
  )

  // ---------- HISTORIAL: un renglon por caso resuelto, con el detalle que le sirve al administrador ----------
  // Se arma juntando cuatro fuentes (cada una con sus datos) y se ordena por fecha:
  //  1. solicitudes de garantia y de pago completo (aprobadas o rechazadas)
  //  2. cambios de brincolin por falla del negocio (con la diferencia devuelta, si hubo)
  //  3. danos atribuidos al cliente (garantia retenida y excedente cobrado)
  // 4. garantias de salones (devueltas o retenidas)
  // Dinero y caja salen de payments / cash_movements; el cajero, de la sesion de caja (3FN).
  const PAGOS_POR_SOLICITUD = `
    LEFT JOIN (SELECT p.approval_request_id, SUM(p.amount) AS monto,
                      GROUP_CONCAT(DISTINCT p.method) AS metodos, MIN(u.name) AS cajero
                 FROM payments p
                 JOIN cash_sessions cs ON cs.id = p.cash_session_id
                 JOIN users u ON u.id = cs.user_id
                WHERE p.approval_request_id IS NOT NULL
                GROUP BY p.approval_request_id) pg ON pg.approval_request_id = ar.id`

  const [solicitudes] = await db.query(
    `SELECT ar.id, ar.type, ar.status, ar.reason, ar.amount, ar.review_comment, ar.reviewed_at,
            ar.rental_id AS renta, revisor.name AS revisor, c.name AS cliente, b.name AS brincolin,
            rd.description AS dano, pg.monto, pg.metodos, pg.cajero
       FROM approval_requests ar
       JOIN bouncer_rentals r ON r.id = ar.rental_id
       JOIN customers c ON c.id = r.customer_id
       LEFT JOIN bouncer_bookings bk ON bk.rental_id = r.id
       LEFT JOIN bouncers b ON b.id = bk.bouncer_id
       LEFT JOIN rental_damages rd ON rd.rental_id = r.id
       LEFT JOIN users revisor ON revisor.id = ar.reviewed_by
       ${PAGOS_POR_SOLICITUD}
      WHERE ar.type IN ('devolucion_garantia','devolucion_pago_completo') AND ar.status <> 'pendiente'`
  )
  const [cambios] = await db.query(
    `SELECT br.rental_id AS renta, br.created_at, admin.name AS admin, c.name AS cliente,
            bo.name AS viejo, bn.name AS nuevo, pg.monto, pg.metodos, pg.cajero
       FROM bouncer_replacements br
       JOIN bouncer_rentals r ON r.id = br.rental_id
       JOIN customers c ON c.id = r.customer_id
       JOIN bouncers bo ON bo.id = br.old_bouncer_id
       JOIN bouncers bn ON bn.id = br.new_bouncer_id
       JOIN users admin ON admin.id = br.created_by
       LEFT JOIN approval_requests ar ON ar.rental_id = br.rental_id AND ar.type = 'devolucion_diferencia'
       ${PAGOS_POR_SOLICITUD}`
  )
  const [danosCliente] = await db.query(
    `SELECT rd.rental_id AS renta, rd.description, rd.cost, rd.assessed_at, admin.name AS admin,
            c.name AS cliente, b.name AS brincolin, r.deposit_amount,
            m.amount AS excedente, m.cajero
       FROM rental_damages rd
       JOIN bouncer_rentals r ON r.id = rd.rental_id
       JOIN customers c ON c.id = r.customer_id
       LEFT JOIN bouncer_bookings bk ON bk.rental_id = r.id
       LEFT JOIN bouncers b ON b.id = bk.bouncer_id
       JOIN users admin ON admin.id = rd.assessed_by
       LEFT JOIN (SELECT mv.rental_id, mv.amount, u.name AS cajero
                    FROM cash_movements mv
                    JOIN cash_sessions cs ON cs.id = mv.cash_session_id
                    JOIN users u ON u.id = cs.user_id
                   WHERE mv.rental_id IS NOT NULL) m ON m.rental_id = rd.rental_id
      WHERE rd.origin = 'cliente'`
  )

  // Garantias de SALONES resueltas (devueltas o retenidas): tambien entran al historial general
  const [garantiasSalon] = await db.query(
    `SELECT ar.id, ar.status, ar.amount, ar.review_comment, ar.reviewed_at,
            e.id AS evento, s.name AS salon, c.name AS responsable, revisor.name AS revisor,
            (SELECT p.method FROM payments p WHERE p.approval_request_id = ar.id LIMIT 1) AS metodo,
            (SELECT u2.name FROM payments p
               JOIN cash_sessions cs ON cs.id = p.cash_session_id
               JOIN users u2 ON u2.id = cs.user_id
              WHERE p.approval_request_id = ar.id LIMIT 1) AS caja
       FROM approval_requests ar
       JOIN events e ON e.id = ar.event_id
       JOIN spaces s ON s.id = e.space_id
       JOIN customers c ON c.id = e.customer_id
       LEFT JOIN users revisor ON revisor.id = ar.reviewed_by
      WHERE ar.type = 'devolucion_garantia_evento' AND ar.status <> 'pendiente'`
  )

  const TIPOS = {
    garantia:           { etiqueta: 'Garantía devuelta',      clase: 'success' },
    garantia_salon:     { etiqueta: 'Garantía de salón devuelta', clase: 'success' },
    garantia_salon_rechazada: { etiqueta: 'Garantía de salón retenida', clase: 'danger' },
    garantia_rechazada: { etiqueta: 'Garantía rechazada',     clase: 'danger' },
    dano_negocio:       { etiqueta: 'Daño del negocio',       clase: 'info' },
    dano_cliente:       { etiqueta: 'Daño del cliente',       clase: 'warning' },
    cambio:             { etiqueta: 'Cambio de brincolín',    clase: 'primary' },
    pago_completo:      { etiqueta: 'Pago completo devuelto', clase: 'secondary' }
  }
  const historial = []
  const agregar = (tipo, fila) => historial.push({ tipo, ...TIPOS[tipo], ...fila })

  solicitudes.forEach((r) => {
    const base = {
      fechaDate: r.reviewed_at, renta: r.renta, cliente: r.cliente, brincolin: r.brincolin || '—',
      medio: r.metodos || '', caja: r.cajero || '', resolvio: r.revisor || ''
    }
    if (r.status === 'rechazada') {
      agregar('garantia_rechazada', { ...base, detalle: 'Motivo del rechazo: ' + (r.review_comment || '—'), monto: 0, sentido: 'ninguno' })
    } else if (r.type === 'devolucion_pago_completo') {
      agregar('pago_completo', { ...base, detalle: r.reason, monto: Number(r.monto || r.amount), sentido: 'devuelto' })
    } else if (/negocio/i.test(r.reason)) {
      agregar('dano_negocio', { ...base,
        detalle: 'Garantía devuelta completa; el daño no fue del cliente' + (r.dano ? '. Daño: ' + r.dano : ''),
        monto: Number(r.monto || r.amount), sentido: 'devuelto' })
    } else {
      agregar('garantia', { ...base, detalle: 'Brincolín verificado y limpio por Limpieza', monto: Number(r.monto || r.amount), sentido: 'devuelto' })
    }
  })
  cambios.forEach((r) => {
    agregar('cambio', {
      fechaDate: r.created_at, renta: r.renta, cliente: r.cliente, brincolin: r.nuevo,
      detalle: r.viejo + ' → ' + r.nuevo + ' por falla del negocio' + (r.monto ? ' (se devolvió la diferencia)' : ' (sin cargo extra)'),
      monto: Number(r.monto || 0), sentido: r.monto ? 'devuelto' : 'ninguno',
      medio: r.metodos || '', caja: r.cajero || '', resolvio: r.admin
    })
  })
  danosCliente.forEach((r) => {
    const extra = Number(r.excedente || 0)
    agregar('dano_cliente', {
      fechaDate: r.assessed_at, renta: r.renta, cliente: r.cliente, brincolin: r.brincolin || '—',
      detalle: 'Daño: ' + r.description + '. Costo ' + formatoDinero.format(Number(r.cost)) +
        '; garantía de ' + formatoDinero.format(Number(r.deposit_amount)) + ' retenida' +
        (extra > 0 ? '; excedente cobrado ' + formatoDinero.format(extra) : '; sin cobro extra'),
      monto: extra, sentido: extra > 0 ? 'cobrado' : 'ninguno',
      medio: extra > 0 ? 'efectivo' : '', caja: r.cajero || '', resolvio: r.admin
    })
  })
  garantiasSalon.forEach((r) => {
    const base = {
      fechaDate: r.reviewed_at, renta: r.evento, origen: 'Evento', cliente: r.responsable, brincolin: 'Salón ' + r.salon,
      medio: r.metodo || '', caja: r.caja || '', resolvio: r.revisor || ''
    }
    if (r.status === 'aprobada') {
      agregar('garantia_salon', { ...base, detalle: 'Garantía del salón devuelta al responsable (salón recibido limpio y sin daños)', monto: Number(r.amount), sentido: 'devuelto' })
    } else {
      agregar('garantia_salon_rechazada', { ...base, detalle: 'Motivo del rechazo: ' + (r.review_comment || '—'), monto: 0, sentido: 'ninguno' })
    }
  })
  historial.sort((x, y) => new Date(y.fechaDate) - new Date(x.fechaDate))

  // Danos que Limpieza reporto y el administrador aun no decide (origin NULL)
  const [danos] = await db.query(
    `SELECT rd.rental_id AS renta, rd.description, r.deposit_amount,
            DATE_FORMAT(bk.booking_date, '%d/%m/%Y') AS fecha_evento,
            b.name AS brincolin, c.name AS cliente,
            (SELECT p.method FROM payments p
              WHERE p.rental_id = r.id AND p.concept = 'garantia' AND p.kind = 'cobro'
              ORDER BY p.id LIMIT 1) AS metodo_pago
       FROM rental_damages rd
       JOIN bouncer_rentals r ON r.id = rd.rental_id
       JOIN bouncer_bookings bk ON bk.rental_id = r.id
       JOIN bouncers b ON b.id = bk.bouncer_id
       JOIN customers c ON c.id = r.customer_id
      WHERE rd.origin IS NULL AND r.status = 'en_verificacion'
      ORDER BY rd.rental_id`
  )

  // Brincolines dañados esperando reparacion. No se pueden marcar reparados mientras
  // quede un daño suyo sin decidir.
  const [danados] = await db.query(
    `SELECT b.id, b.name,
            (SELECT rd.description FROM rental_damages rd
               JOIN bouncer_bookings bk ON bk.rental_id = rd.rental_id
              WHERE bk.bouncer_id = b.id ORDER BY rd.rental_id DESC LIMIT 1) AS descripcion,
            EXISTS (SELECT 1 FROM rental_damages rd
                      JOIN bouncer_bookings bk ON bk.rental_id = rd.rental_id
                     WHERE bk.bouncer_id = b.id AND rd.origin IS NULL) AS pendiente,
            b.repair_notified_at AS aviso_fecha, u.name AS aviso_por
       FROM bouncers b
       LEFT JOIN users u ON u.id = b.repair_notified_by
      WHERE b.status = 'danado' AND b.active = 1
      ORDER BY (b.repair_notified_at IS NULL), b.name`
  )

  // Rentas AGENDADAS (hoy o futuras). Un brincolin que se ofrece ya esta verificado, asi que la falla
  // del negocio aparece al instalarlo o cuando el cliente avisa que dejo de funcionar: el administrador
  // busca la renta, reporta la falla y elige la solucion (otro brincolin o devolver el pago completo).
  // Las que ya se atendieron (tienen un cambio en bouncer_replacements) ya no se listan.
  const hoy = hoyMexico()
  const [afectadas] = await db.query(
    `SELECT r.id AS renta, r.price, r.deposit_amount, c.name AS cliente, c.phone AS telefono,
            DATE_FORMAT(bk.booking_date, '%Y-%m-%d') AS fecha,
            DATE_FORMAT(bk.booking_date, '%d/%m/%Y') AS fecha_texto,
            b.name AS brincolin,
            (SELECT p.method FROM payments p
              WHERE p.rental_id = r.id AND p.concept = 'renta_brincolin' AND p.kind = 'cobro'
              ORDER BY p.id LIMIT 1) AS metodo_pago
       FROM bouncer_rentals r
       JOIN bouncer_bookings bk ON bk.rental_id = r.id
       JOIN bouncers b ON b.id = bk.bouncer_id
       JOIN customers c ON c.id = r.customer_id
      WHERE r.status = 'agendada' AND bk.booking_date >= ?
        AND NOT EXISTS (SELECT 1 FROM bouncer_replacements br WHERE br.rental_id = r.id)
      ORDER BY bk.booking_date, r.id`,
    [hoy]
  )
  // Brincolines libres para la fecha de cada renta, con lo que implica el cambio:
  // si cuesta igual o mas -> sin cargo extra; si cuesta menos -> se devuelve la diferencia.
  const afectadasConOpciones = []
  const librePorFecha = {} // una consulta por fecha distinta, no por renta
  for (const a of afectadas) {
    if (!librePorFecha[a.fecha]) {
      const regla = reglaOfrecer(a.fecha, hoy)
      const [libres] = await db.query(
      `SELECT b.id, b.name, b.price FROM bouncers b
        WHERE b.active = 1 AND ${regla.sql}
          AND NOT EXISTS (SELECT 1 FROM bouncer_bookings bk WHERE bk.bouncer_id = b.id AND bk.booking_date = ?)
        ORDER BY b.name`,
      [...regla.params, a.fecha]
      )
      librePorFecha[a.fecha] = libres
    }
    const libres = librePorFecha[a.fecha].filter((l) => l.name !== a.brincolin)
    afectadasConOpciones.push({
      renta: a.renta,
      cliente: a.cliente,
      telefono: a.telefono,
      fechaTexto: a.fecha_texto,
      brincolin: a.brincolin,
      metodo: a.metodo_pago,
      garantia: Number(a.deposit_amount),
      pagado: formatoDinero.format(Number(a.price) + Number(a.deposit_amount)),
      total: Number(a.price) + Number(a.deposit_amount),
      opciones: libres.map((l) => {
        const diferencia = Math.max(0, aCentavos(a.price) - aCentavos(l.price)) / 100
        return { id: l.id, nombre: l.name, precio: formatoDinero.format(Number(l.price)), diferencia }
      })
    })
  }

  // Pestaña Salones (sprint 7): garantias de eventos por devolver y ultimas resueltas
  const salones = await garantiasSalones.datosPestana(db)

  // Historico de garantias de BRINCOLINES (devueltas o rechazadas), ultimos 365 dias
  const [resueltasBr] = await db.query(
    `SELECT ar.id, ar.status, ar.amount, ar.reason, ar.review_comment, ar.reviewed_at,
            r.id AS renta, c.name AS cliente, COALESCE(b.name, bc.name) AS brincolin, revisor.name AS revisor,
            (SELECT p.method FROM payments p WHERE p.approval_request_id = ar.id LIMIT 1) AS metodo,
            (SELECT u2.name FROM payments p
               JOIN cash_sessions cs ON cs.id = p.cash_session_id
               JOIN users u2 ON u2.id = cs.user_id
              WHERE p.approval_request_id = ar.id LIMIT 1) AS caja
       FROM approval_requests ar
       JOIN bouncer_rentals r ON r.id = ar.rental_id
       JOIN customers c ON c.id = r.customer_id
       LEFT JOIN bouncer_bookings bk ON bk.rental_id = r.id
       LEFT JOIN bouncers b ON b.id = bk.bouncer_id
       LEFT JOIN bouncers bc ON bc.id = r.cancelled_bouncer_id
       LEFT JOIN users revisor ON revisor.id = ar.reviewed_by
      WHERE ar.type = 'devolucion_garantia' AND ar.status <> 'pendiente' AND ar.reviewed_at >= ?
      ORDER BY ar.reviewed_at DESC, ar.id DESC
      LIMIT 2000`,
    [sumarDias(hoyMexico(), -365)]
  )

  res.render('garantias', {
    resueltasBr: resueltasBr.map((r) => ({
      id: r.id,
      dia: r.reviewed_at ? formatoDia.format(r.reviewed_at) : '',
      renta: r.renta,
      cliente: r.cliente,
      brincolin: r.brincolin || '—',
      aprobada: r.status === 'aprobada',
      monto: formatoDinero.format(Number(r.amount)),
      metodo: r.metodo || '',
      caja: r.caja || '',
      comentario: r.review_comment || '',
      revisor: r.revisor || '',
      fecha: r.reviewed_at ? formatoFecha.format(r.reviewed_at) : ''
    })),
    afectadas: afectadasConOpciones,
    salones,
    danos: danos.map((d) => ({
      renta: d.renta,
      brincolin: d.brincolin,
      cliente: d.cliente,
      fechaEvento: d.fecha_evento,
      descripcion: d.description,
      garantia: Number(d.deposit_amount),
      garantiaTexto: formatoDinero.format(Number(d.deposit_amount)),
      metodo: d.metodo_pago
    })),
    danados: danados.map((d) => ({
      id: d.id, nombre: d.name, descripcion: d.descripcion, pendiente: !!d.pendiente,
      // Limpieza ya aviso que quedo reparado (quien y cuando)
      avisoPor: d.aviso_fecha ? d.aviso_por : '',
      avisoFecha: d.aviso_fecha ? formatoFecha.format(d.aviso_fecha) : ''
    })),
    pendientes: pendientes.map((s) => ({
      id: s.id,
      renta: s.renta,
      brincolin: s.brincolin,
      cliente: s.cliente,
      fechaEvento: s.fecha_evento,
      monto: formatoDinero.format(Number(s.amount)),
      metodo: s.metodo_pago,
      motivo: s.reason,
      solicitante: s.solicitante,
      fecha: formatoFecha.format(s.created_at)
    })),
    cajas: cajas.map((c) => ({ id: c.id, cajero: c.cajero, abierta: formatoFecha.format(c.opened_at) })),
    // Historial: ultimos 365 dias (de ahi se filtra por rango de fechas en el navegador)
    historial: historial.filter((h) => !h.fechaDate || formatoDia.format(new Date(h.fechaDate)) >= sumarDias(hoy, -365)).slice(0, 2000).map((h) => ({
      tipo: h.tipo,
      etiqueta: h.etiqueta,
      clase: h.clase,
      renta: h.renta,
      origen: h.origen || 'Renta',
      cliente: h.cliente,
      brincolin: h.brincolin,
      detalle: h.detalle,
      monto: h.monto,
      montoTexto: h.monto > 0 ? formatoDinero.format(h.monto) : '',
      sentido: h.sentido,
      medio: h.medio,
      caja: h.caja,
      resolvio: h.resolvio,
      ts: new Date(h.fechaDate).getTime(),
      dia: h.fechaDate ? formatoDia.format(new Date(h.fechaDate)) : '',
      fecha: h.fechaDate ? formatoFecha.format(new Date(h.fechaDate)) : ''
    })),
    mensajeOk: MENSAJES_OK[req.query.ok] || '',
    mensajeError: MENSAJES_ERROR[req.query.error] || ''
  })
}

// GET /garantias/:id/detalle   (JSON: lo pide el boton "Detalles" de los historicos de garantias)
// :id = id de la solicitud (approval_requests). Sirve para garantias de brincolines y de salones.
exports.detalle = async (req, res) => {
  const id = Number(req.params.id)
  const [sols] = await db.query(
    `SELECT ar.id, ar.type, ar.status, ar.reason, ar.review_comment, ar.amount, ar.created_at AS solicitada,
            ar.reviewed_at, ar.rental_id, ar.event_id,
            solicitante.name AS solicitante, revisor.name AS revisor
       FROM approval_requests ar
       JOIN users solicitante ON solicitante.id = ar.requested_by
       LEFT JOIN users revisor ON revisor.id = ar.reviewed_by
      WHERE ar.id = ? AND ar.type IN ('devolucion_garantia', 'devolucion_garantia_evento')`,
    [id]
  )
  if (sols.length === 0) return res.status(404).json({ ok: false, error: 'La solicitud no existe' })
  const sol = sols[0]
  const esBrincolin = sol.type === 'devolucion_garantia'
  const columna = esBrincolin ? 'rental_id' : 'event_id'
  const objetoId = esBrincolin ? sol.rental_id : sol.event_id

  const datos = []
  const partidas = []
  let total = 0

  if (esBrincolin) {
    const [filas] = await db.query(
      `SELECT r.price, r.deposit_amount, r.delivery_address, r.created_at,
              DATE_FORMAT(COALESCE(bk.booking_date, r.cancelled_date), '%d/%m/%Y') AS fecha,
              COALESCE(b.name, bc.name) AS brincolin, c.name AS cliente, c.phone, cajero.name AS cajero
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
      `SELECT e.space_price, e.deposit_amount, e.created_at, DATE_FORMAT(e.event_date, '%d/%m/%Y') AS fecha,
              s.name AS salon, c.name AS cliente, c.phone, cajero.name AS cajero
         FROM events e
         JOIN customers c ON c.id = e.customer_id
         JOIN spaces s ON s.id = e.space_id
         JOIN users cajero ON cajero.id = e.created_by
        WHERE e.id = ?`, [objetoId]
    )
    if (filas.length === 0) return res.status(404).json({ ok: false, error: 'El evento ya no existe' })
    const e = filas[0]
    datos.push(['Evento', '#' + String(objetoId).padStart(6, '0')])
    datos.push(['Responsable', e.cliente + ' · ' + e.phone])
    datos.push(['Salón', e.salon])
    datos.push(['Fecha del evento', e.fecha])
    datos.push(['Vendió (cajero)', e.cajero])
    datos.push(['Fecha de venta', formatoFecha.format(e.created_at)])
    partidas.push({ nombre: 'Salón ' + e.salon, cantidad: 1, detalle: '', importe: formatoDinero.format(Number(e.space_price)) })
    partidas.push({ nombre: 'Garantía', cantidad: 1, detalle: '', importe: formatoDinero.format(Number(e.deposit_amount)) })
    total = Number(e.space_price) + Number(e.deposit_amount)
  }

  datos.push(['Garantía a devolver', formatoDinero.format(Number(sol.amount))])
  datos.push([esBrincolin ? 'Solicitó (Limpieza)' : 'Solicitó (cajero que recibió el salón)', sol.solicitante + ' · ' + formatoFecha.format(sol.solicitada)])
  if (sol.reason) datos.push(['Motivo', sol.reason])
  datos.push(['Resultado', sol.status === 'pendiente' ? 'Pendiente'
    : (sol.status === 'aprobada' ? 'Devuelta' : 'Rechazada (garantía retenida)') + (sol.revisor ? ' por ' + sol.revisor : '')
      + (sol.reviewed_at ? ' · ' + formatoFecha.format(sol.reviewed_at) : '')])
  if (sol.review_comment) datos.push(['Comentario del administrador', sol.review_comment])

  const [cobros] = await db.query(
    `SELECT concept, method, amount FROM payments WHERE ${columna} = ? AND kind = 'cobro' ORDER BY id`, [objetoId]
  )
  const [devoluciones] = await db.query(
    `SELECT p.concept, p.method, p.amount, u.name AS cajero
       FROM payments p
       JOIN cash_sessions cs ON cs.id = p.cash_session_id
       JOIN users u ON u.id = cs.user_id
      WHERE p.approval_request_id = ? AND p.kind = 'devolucion' ORDER BY p.id`, [id]
  )
  const pagos = cobros.map((p) => (CONCEPTOS[p.concept] || p.concept) + ' · ' + p.method + ' · ' + formatoDinero.format(Number(p.amount)))
  devoluciones.forEach((p) => pagos.push('Devolución · ' + p.method + ' · ' + formatoDinero.format(Number(p.amount)) + ' · caja de ' + p.cajero))

  return res.json({
    ok: true,
    titulo: esBrincolin ? 'Detalles de la garantía de la renta' : 'Detalles de la garantía del evento',
    datos,
    encabezadoPartidas: 'Concepto',
    partidas,
    totalEtiqueta: 'Total (precio + garantía)',
    total: formatoDinero.format(total),
    pagos
  })
}


// GET /garantias/rentas/:id/detalle   (JSON: boton "Detalles" de la pestaña "Falla antes o durante el evento")
// :id = id de la RENTA (aqui las filas son rentas agendadas, todavia sin solicitud). Resumen de la venta.
exports.detalleRenta = async (req, res) => {
  const id = Number(req.params.id)
  const [filas] = await db.query(
    `SELECT r.price, r.deposit_amount, r.delivery_address, r.status, r.created_at,
            DATE_FORMAT(COALESCE(bk.booking_date, r.cancelled_date), '%d/%m/%Y') AS fecha,
            COALESCE(b.name, bc.name) AS brincolin, c.name AS cliente, c.phone, cajero.name AS cajero
       FROM bouncer_rentals r
       JOIN customers c ON c.id = r.customer_id
       JOIN users cajero ON cajero.id = r.created_by
       LEFT JOIN bouncer_bookings bk ON bk.rental_id = r.id
       LEFT JOIN bouncers b ON b.id = bk.bouncer_id
       LEFT JOIN bouncers bc ON bc.id = r.cancelled_bouncer_id
      WHERE r.id = ?`, [id]
  )
  if (filas.length === 0) return res.status(404).json({ ok: false, error: 'La renta no existe' })
  const r = filas[0]

  const [cobros] = await db.query(
    `SELECT p.concept, p.method, p.amount, u.name AS cajero
       FROM payments p
       JOIN cash_sessions cs ON cs.id = p.cash_session_id
       JOIN users u ON u.id = cs.user_id
      WHERE p.rental_id = ? AND p.kind = 'cobro' ORDER BY p.id`, [id]
  )
  const [devoluciones] = await db.query(
    `SELECT concept, method, amount FROM payments WHERE rental_id = ? AND kind = 'devolucion' ORDER BY id`, [id]
  )

  const datos = [
    ['Renta', '#' + String(id).padStart(6, '0')],
    ['Cliente', r.cliente + ' · ' + r.phone],
    ['Brincolín', r.brincolin || '—'],
    ['Fecha de la renta', r.fecha || '—'],
    ['Dirección de entrega', r.delivery_address],
    ['Vendió (cajero)', r.cajero],
    ['Fecha de venta', formatoFecha.format(r.created_at)],
    ['Estado de la renta', r.status === 'agendada' ? 'Agendada' : r.status]
  ]
  const pagos = cobros.map((p) => (CONCEPTOS[p.concept] || p.concept) + ' · ' + p.method + ' · ' + formatoDinero.format(Number(p.amount)))
  devoluciones.forEach((p) => pagos.push('Devolución · ' + (CONCEPTOS[p.concept] || p.concept) + ' · ' + p.method + ' · ' + formatoDinero.format(Number(p.amount))))

  return res.json({
    ok: true,
    titulo: 'Detalles de la renta',
    datos,
    encabezadoPartidas: 'Concepto',
    partidas: [
      { nombre: 'Renta del brincolín', cantidad: 1, detalle: '', importe: formatoDinero.format(Number(r.price)) },
      { nombre: 'Garantía', cantidad: 1, detalle: '', importe: formatoDinero.format(Number(r.deposit_amount)) }
    ],
    totalEtiqueta: 'Total (precio + garantía)',
    total: formatoDinero.format(Number(r.price) + Number(r.deposit_amount)),
    pagos
  })
}

// POST /garantias/:id/aprobar     (llega: sesion = id de la caja elegida, comentario opcional)
// Aprobar = se registra la DEVOLUCION de la garantia:
//   - por el MISMO medio de pago con que se cobro la garantia,
//   - en la caja ABIERTA que eligio el administrador (de ahi sale el dinero),
//   - ligada a esta solicitud (payments.approval_request_id): sin aprobacion no hay devolucion.
// Todo en una transaccion. En la solicitud solo se llena rental_id (no payment_id): la renta ya
// determina el pago, y guardar los dos seria repetir informacion.
exports.aprobar = async (req, res) => {
  const id = Number(req.params.id)
  const sesionElegida = Number(req.body.sesion)
  const comentario = String(req.body.comentario || '').trim().slice(0, 255) || null

  const cx = await db.getConnection()
  try {
    await cx.beginTransaction()

    // La solicitud pendiente, bloqueada: dos administradores no la resuelven a la vez
    const [solicitudes] = await cx.query(
      `SELECT id, rental_id FROM approval_requests
        WHERE id = ? AND type = 'devolucion_garantia' AND status = 'pendiente' FOR UPDATE`,
      [id]
    )
    if (solicitudes.length === 0) {
      await cx.rollback()
      return res.redirect('/garantias?error=noExiste')
    }
    const rentaId = solicitudes[0].rental_id

    // La caja elegida debe seguir ABIERTA y ser de un cajero (FOR UPDATE: si ese cajero esta
    // cobrando o haciendo su corte al mismo tiempo, uno espera al otro)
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
      `SELECT id, method, amount FROM payments
        WHERE rental_id = ? AND concept = 'garantia' AND kind = 'cobro' ORDER BY id LIMIT 1`,
      [rentaId]
    )
    if (cobros.length === 0) {
      await cx.rollback()
      return res.redirect('/garantias?error=sinCobro')
    }
    const cobro = cobros[0]

    // Una garantia no se devuelve dos veces
    const [yaDevueltas] = await cx.query(
      `SELECT id FROM payments WHERE rental_id = ? AND concept = 'garantia' AND kind = 'devolucion'`,
      [rentaId]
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
      `INSERT INTO payments (cash_session_id, kind, concept, method, amount, rental_id, approval_request_id)
       VALUES (?, 'devolucion', 'garantia', ?, ?, ?, ?)`,
      [sesionElegida, cobro.method, cobro.amount, rentaId, id]
    )
    await cx.query(
      `UPDATE approval_requests
          SET status = 'aprobada', reviewed_by = ?, reviewed_at = NOW(), review_comment = ?
        WHERE id = ?`,
      [req.user.id, comentario, id]
    )

    await cx.commit()
    return res.redirect('/garantias?ok=aprobada')
  } catch (error) {
    await cx.rollback()
    throw error
  } finally {
    cx.release()
  }
}


// POST /garantias/:id/rechazar     (el comentario es obligatorio)
exports.rechazar = async (req, res) => {
  const id = Number(req.params.id)
  const comentario = String(req.body.comentario || '').trim().slice(0, 255)
  if (!comentario) return res.redirect('/garantias?error=sinComentario')

  const [resultado] = await db.query(
    `UPDATE approval_requests
        SET status = 'rechazada', reviewed_by = ?, reviewed_at = NOW(), review_comment = ?
      WHERE id = ? AND type = 'devolucion_garantia' AND status = 'pendiente'`,
    [req.user.id, comentario, id]
  )
  if (resultado.affectedRows === 0) return res.redirect('/garantias?error=noExiste')
  return res.redirect('/garantias?ok=rechazada')
}


// POST /garantias/danos/:id/decidir     (:id = id de la RENTA; llega origen, costo, sesion)
// El administrador decide de quien fue el daño que reporto Limpieza:
//
//  - CLIENTE: la garantia SE RETIENE completa (no se devuelve nada). El costo del daño se captura
//    aqui; si es mayor que la garantia, la DIFERENCIA (costo - garantia) se cobra al cliente y entra
//    a la caja elegida como cash_movements 'entrada' ligada a la renta. Si el costo es igual o menor
//    que la garantia no hay cobro y no hace falta caja. Como el excedente se calcula (3FN), solo se
//    guarda el costo total en rental_damages.
//  - NEGOCIO: el daño no es culpa del cliente, asi que se le devuelve la garantia en este mismo paso
//    (la decision cuenta como aprobacion): se crea la solicitud ya aprobada y la devolucion por el
//    mismo medio de pago, en la caja elegida. No se cobra nada.
//
// En ambos casos la renta pasa a 'finalizada'. El brincolin sigue 'danado' hasta que se marque reparado.
exports.decidirDano = async (req, res) => {
  const rentaId = Number(req.params.id)
  const origen = String(req.body.origen || '')
  const sesionElegida = Number(req.body.sesion) || null

  if (!['cliente', 'negocio'].includes(origen)) return res.redirect('/garantias?error=origen')
  let costoCent = null
  if (origen === 'cliente') {
    costoCent = leerMonto(req.body.costo, true)
    if (costoCent === null) return res.redirect('/garantias?error=costo')
  }

  const cx = await db.getConnection()
  try {
    await cx.beginTransaction()

    // La renta debe seguir en revision con daño reportado, y el daño sin decidir
    const [rentas] = await cx.query(
      `SELECT id, deposit_amount FROM bouncer_rentals
        WHERE id = ? AND status = 'en_verificacion' AND verification_result = 'danado' FOR UPDATE`,
      [rentaId]
    )
    const [danos] = await cx.query(
      'SELECT rental_id FROM rental_damages WHERE rental_id = ? AND origin IS NULL FOR UPDATE',
      [rentaId]
    )
    if (rentas.length === 0 || danos.length === 0) {
      await cx.rollback()
      return res.redirect('/garantias?error=danoNoExiste')
    }
    const garantiaCent = aCentavos(rentas[0].deposit_amount)
    const excedenteCent = origen === 'cliente' ? Math.max(0, costoCent - garantiaCent) : 0

    // Solo hace falta caja si se va a devolver dinero (negocio) o a cobrar un excedente (cliente)
    const necesitaCaja = origen === 'negocio' || excedenteCent > 0
    if (necesitaCaja) {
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
    }

    if (origen === 'negocio') {
      const [cobros] = await cx.query(
        `SELECT method, amount FROM payments
          WHERE rental_id = ? AND concept = 'garantia' AND kind = 'cobro' ORDER BY id LIMIT 1`,
        [rentaId]
      )
      if (cobros.length === 0) {
        await cx.rollback()
        return res.redirect('/garantias?error=sinCobro')
      }
      const [yaDevueltas] = await cx.query(
        `SELECT id FROM payments WHERE rental_id = ? AND concept = 'garantia' AND kind = 'devolucion'`,
        [rentaId]
      )
      if (yaDevueltas.length > 0) {
        await cx.rollback()
        return res.redirect('/garantias?error=yaDevuelta')
      }
      if (cobros[0].method === 'efectivo') {
        const resumen = await resumenSesion(cx, sesionElegida)
        if (aCentavos(cobros[0].amount) > resumen.saldo) {
          await cx.rollback()
          return res.redirect('/garantias?error=sinEfectivo')
        }
      }

      // Solicitud ya aprobada: la decision del administrador es la autorizacion
      const [solicitud] = await cx.query(
        `INSERT INTO approval_requests
           (type, reason, amount, rental_id, status, requested_by, reviewed_by, review_comment, reviewed_at)
         VALUES ('devolucion_garantia', 'Daño del negocio', ?, ?, 'aprobada', ?, ?, 'Daño atribuido al negocio', NOW())`,
        [cobros[0].amount, rentaId, req.user.id, req.user.id]
      )
      await cx.query(
        `INSERT INTO payments (cash_session_id, kind, concept, method, amount, rental_id, approval_request_id)
         VALUES (?, 'devolucion', 'garantia', ?, ?, ?, ?)`,
        [sesionElegida, cobros[0].method, cobros[0].amount, rentaId, solicitud.insertId]
      )
    } else if (excedenteCent > 0) {
      await cx.query(
        `INSERT INTO cash_movements (cash_session_id, type, amount, reason, rental_id, created_by)
         VALUES (?, 'entrada', ?, ?, ?, ?)`,
        [
          sesionElegida,
          (excedenteCent / 100).toFixed(2),
          `Cobro de daño, renta #${String(rentaId).padStart(6, '0')}: costo ${formatoDinero.format(costoCent / 100)} menos garantía ${formatoDinero.format(garantiaCent / 100)}`,
          rentaId,
          req.user.id
        ]
      )
    }

    await cx.query(
      `UPDATE rental_damages
          SET origin = ?, cost = ?, assessed_by = ?, assessed_at = NOW()
        WHERE rental_id = ?`,
      [origen, origen === 'cliente' ? (costoCent / 100).toFixed(2) : null, req.user.id, rentaId]
    )
    await cx.query(
      "UPDATE bouncer_rentals SET status = 'finalizada' WHERE id = ? AND status = 'en_verificacion'",
      [rentaId]
    )

    await cx.commit()
    return res.redirect('/garantias?ok=' + (origen === 'cliente' ? 'danoCliente' : 'danoNegocio'))
  } catch (error) {
    await cx.rollback()
    throw error
  } finally {
    cx.release()
  }
}


// POST /garantias/brincolines/:id/reparado
// El brincolin ya se arreglo: vuelve a 'disponible'. Solo si sigue 'danado' y si no tiene un
// daño sin decidir (primero se decide de quien fue).
exports.reparado = async (req, res) => {
  const id = Number(req.params.id)
  const [pendientes] = await db.query(
    `SELECT 1 FROM rental_damages rd
       JOIN bouncer_bookings bk ON bk.rental_id = rd.rental_id
      WHERE bk.bouncer_id = ? AND rd.origin IS NULL LIMIT 1`,
    [id]
  )
  if (pendientes.length > 0) return res.redirect('/garantias?error=pendienteDano')

  const [resultado] = await db.query(
    `UPDATE bouncers SET status = 'disponible', repair_notified_at = NULL, repair_notified_by = NULL
      WHERE id = ? AND status = 'danado'`,
    [id]
  )
  if (resultado.affectedRows === 0) return res.redirect('/garantias?error=noDanado')
  return res.redirect('/garantias?ok=reparado')
}


// POST /garantias/afectadas/:id/atender     (:id = id de la RENTA; llega opcion y sesion)
// El administrador atiende una FALLA DEL NEGOCIO en una renta agendada (el brincolin fallo al instalarlo
// o el cliente aviso que dejo de funcionar). El brincolin que fallo queda como 'danado'. Dos caminos:
//
//  - CAMBIO ('opcion' = id de otro brincolin libre ese dia): la renta pasa al nuevo brincolin.
//    Si el nuevo cuesta IGUAL O MAS no hay cargo extra (el negocio lo ofrece sin problema).
//    Si cuesta MENOS se devuelve la diferencia (precio pagado - precio del nuevo), por el mismo
//    medio de pago y desde la caja elegida. Queda constancia en bouncer_replacements.
//  - REEMBOLSO ('opcion' = 'reembolso'): se devuelve el pago completo (renta + garantia), cada uno
//    por el medio con que se pago, desde la caja elegida. La renta se cancela y la fecha se libera.
//
// Como el administrador es quien lo atiende, su decision ES la aprobacion: se crea la solicitud
// ya aprobada (payments.approval_request_id la exige para toda devolucion). Todo en una transaccion.
exports.atenderAfectada = async (req, res) => {
  const rentaId = Number(req.params.id)
  const opcion = String(req.body.opcion || '')
  const sesionElegida = Number(req.body.sesion) || null
  const esReembolso = opcion === 'reembolso'
  const nuevoId = Number(opcion)
  if (!esReembolso && !(Number.isInteger(nuevoId) && nuevoId > 0)) return res.redirect('/garantias?error=opcion')

  const hoy = hoyMexico()
  const cx = await db.getConnection()
  try {
    await cx.beginTransaction()

    const [rentas] = await cx.query(
      `SELECT id, price, deposit_amount FROM bouncer_rentals WHERE id = ? AND status = 'agendada' FOR UPDATE`,
      [rentaId]
    )
    const [reservas] = await cx.query(
      `SELECT bk.id, bk.bouncer_id, DATE_FORMAT(bk.booking_date, '%Y-%m-%d') AS fecha, b.status AS estado, b.name AS nombre
         FROM bouncer_bookings bk JOIN bouncers b ON b.id = bk.bouncer_id
        WHERE bk.rental_id = ? AND bk.booking_date >= ? FOR UPDATE`,
      [rentaId, hoy]
    )
    if (rentas.length === 0 || reservas.length === 0) {
      await cx.rollback()
      return res.redirect('/garantias?error=afectadaNoExiste')
    }
    const renta = rentas[0]
    const reserva = reservas[0]

    // Los cobros originales: de ahi salen los medios de pago de lo que se devuelva
    const [cobros] = await cx.query(
      `SELECT concept, method, amount FROM payments
        WHERE rental_id = ? AND kind = 'cobro' AND concept IN ('renta_brincolin','garantia') ORDER BY id`,
      [rentaId]
    )
    const cobroRenta = cobros.find((c) => c.concept === 'renta_brincolin')
    const cobroGarantia = cobros.find((c) => c.concept === 'garantia')
    if (!cobroRenta || !cobroGarantia) {
      await cx.rollback()
      return res.redirect('/garantias?error=sinCobro')
    }
    const [devoluciones] = await cx.query(
      "SELECT id FROM payments WHERE rental_id = ? AND kind = 'devolucion' LIMIT 1",
      [rentaId]
    )
    if (devoluciones.length > 0) {
      await cx.rollback()
      return res.redirect('/garantias?error=yaTieneDevolucion')
    }

    // Cuanto se devuelve (centavos) segun el camino elegido
    let nuevo = null
    let diferenciaCent = 0
    if (esReembolso) {
      diferenciaCent = 0
    } else {
      const regla = reglaOfrecer(reserva.fecha, hoy)
      const [nuevos] = await cx.query(
        `SELECT b.id, b.name, b.price FROM bouncers b
          WHERE b.id = ? AND b.active = 1 AND ${regla.sql}
            AND NOT EXISTS (SELECT 1 FROM bouncer_bookings bk WHERE bk.bouncer_id = b.id AND bk.booking_date = ?)
          FOR UPDATE`,
        [nuevoId, ...regla.params, reserva.fecha]
      )
      if (nuevos.length === 0) {
        await cx.rollback()
        return res.redirect('/garantias?error=brincolinNoLibre')
      }
      nuevo = nuevos[0]
      diferenciaCent = Math.max(0, aCentavos(renta.price) - aCentavos(nuevo.price))
    }

    const hayDevolucion = esReembolso || diferenciaCent > 0
    if (hayDevolucion) {
      // Caja abierta de un cajero (con candado: si cobra o hace corte a la vez, uno espera)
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

      // Efectivo que va a salir del cajon de esa caja
      let efectivoCent = 0
      if (esReembolso) {
        if (cobroRenta.method === 'efectivo') efectivoCent += aCentavos(cobroRenta.amount)
        if (cobroGarantia.method === 'efectivo') efectivoCent += aCentavos(cobroGarantia.amount)
      } else if (cobroRenta.method === 'efectivo') {
        efectivoCent = diferenciaCent
      }
      if (efectivoCent > 0) {
        const resumen = await resumenSesion(cx, sesionElegida)
        if (efectivoCent > resumen.saldo) {
          await cx.rollback()
          return res.redirect('/garantias?error=sinEfectivo')
        }
      }

      const totalCent = esReembolso ? aCentavos(cobroRenta.amount) + aCentavos(cobroGarantia.amount) : diferenciaCent
      const [solicitud] = await cx.query(
        `INSERT INTO approval_requests
           (type, reason, amount, rental_id, status, requested_by, reviewed_by, review_comment, reviewed_at)
         VALUES (?, ?, ?, ?, 'aprobada', ?, ?, 'Atendido por el administrador', NOW())`,
        [
          esReembolso ? 'devolucion_pago_completo' : 'devolucion_diferencia',
          esReembolso ? `Falla del negocio: pago completo (${reserva.nombre}, ${reserva.fecha})` : 'Falla del negocio: cambio a un brincolín más barato',
          (totalCent / 100).toFixed(2), rentaId, req.user.id, req.user.id
        ]
      )
      if (esReembolso) {
        await cx.query(
          `INSERT INTO payments (cash_session_id, kind, concept, method, amount, rental_id, approval_request_id)
           VALUES (?, 'devolucion', 'renta_brincolin', ?, ?, ?, ?)`,
          [sesionElegida, cobroRenta.method, cobroRenta.amount, rentaId, solicitud.insertId]
        )
        await cx.query(
          `INSERT INTO payments (cash_session_id, kind, concept, method, amount, rental_id, approval_request_id)
           VALUES (?, 'devolucion', 'garantia', ?, ?, ?, ?)`,
          [sesionElegida, cobroGarantia.method, cobroGarantia.amount, rentaId, solicitud.insertId]
        )
      } else {
        await cx.query(
          `INSERT INTO payments (cash_session_id, kind, concept, method, amount, rental_id, approval_request_id)
           VALUES (?, 'devolucion', 'renta_brincolin', ?, ?, ?, ?)`,
          [sesionElegida, cobroRenta.method, (diferenciaCent / 100).toFixed(2), rentaId, solicitud.insertId]
        )
      }
    }

    if (esReembolso) {
      // La renta se cancela y la fecha vuelve a quedar libre en la agenda
      // La renta guarda el brincolin y la fecha que tenia (para el historico) antes de borrar la reserva
      await cx.query(
        "UPDATE bouncer_rentals SET status = 'cancelada', cancelled_bouncer_id = ?, cancelled_date = ? WHERE id = ?",
        [reserva.bouncer_id, reserva.fecha, rentaId]
      )
      await cx.query('DELETE FROM bouncer_bookings WHERE id = ?', [reserva.id])
    } else {
      await cx.query(
        `INSERT INTO bouncer_replacements (rental_id, old_bouncer_id, new_bouncer_id, reason, created_by)
         VALUES (?, ?, ?, 'Falla del negocio', ?)`,
        [rentaId, reserva.bouncer_id, nuevo.id, req.user.id]
      )
      await cx.query('UPDATE bouncer_bookings SET bouncer_id = ? WHERE id = ?', [nuevo.id, reserva.id])
    }
    // El brincolin que fallo queda como danado (en reparacion) hasta que se marque reparado
    await cx.query(
      "UPDATE bouncers SET status = 'danado', repair_notified_at = NULL, repair_notified_by = NULL WHERE id = ?",
      [reserva.bouncer_id]
    )

    await cx.commit()
    return res.redirect('/garantias?ok=' + (esReembolso ? 'reembolso' : diferenciaCent > 0 ? 'cambioDiferencia' : 'cambio'))
  } catch (error) {
    await cx.rollback()
    throw error
  } finally {
    cx.release()
  }
}