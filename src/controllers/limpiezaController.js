const conexion = require('../database/db')
const { hoyMexico, sumarDias, leerFecha } = require('../utils/fechas')

// Version con promesas del pool, igual que en los demas controladores
const db = conexion.promise()

const MENSAJES_OK = {
  recibido: 'Brincolín recibido: ya puedes verificarlo y limpiarlo',
  listo: 'Brincolín listo: ya aparece disponible para los cajeros',
  danado: 'Daño registrado: el administrador decidirá qué hacer. El brincolín se queda aquí en Daños',
  avisado: 'Aviso enviado: el administrador lo subirá a disponible cuando lo confirme'
}
const MENSAJES_ERROR = {
  noDisponible: 'Esa renta ya no está en ese paso (otra persona la atendió). Se actualizó la lista.',
  sinDescripcion: 'Describe el daño que encontraste (máximo 255 caracteres)',
  muyPronto: 'Esa renta todavía no toca: solo se reciben los brincolines de hoy y de mañana.',
  noDanado: 'Ese brincolín ya no está dañado: el administrador ya lo subió a disponible.',
  yaAvisado: 'Ya le avisaste al administrador de este brincolín.'
}

// Las tres pantallas de Limpieza (cada una es una opcion del menu, como en Cocina).
// Los formularios mandan 'volver' para regresar a la pantalla de donde se pulso el boton.
const PANTALLAS = { recibir: '/limpieza', verificar: '/limpieza/verificar', danos: '/limpieza/danos' }
const pantalla = (req, defecto) => PANTALLAS[req.body && req.body.volver] || PANTALLAS[defecto]

const formatoFecha = new Intl.DateTimeFormat('es-MX', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
function fechaCorta(texto) {
  const [anio, mes, dia] = texto.split('-').map(Number)
  return formatoFecha.format(new Date(Date.UTC(anio, mes - 1, dia))).replace(/\./g, '')
}

// Etiqueta del dia de la renta respecto a hoy (las fechas AAAA-MM-DD se comparan como texto)
function etiquetaDia(fecha, hoy) {
  if (fecha < hoy) return 'Atrasada'
  if (fecha === hoy) return 'Hoy'
  if (fecha === sumarDias(hoy, 1)) return 'Mañana'
  return fechaCorta(fecha)
}

// Domingo de esta semana (la semana va de lunes a domingo)
function domingoDeEstaSemana(hoy) {
  const [anio, mes, dia] = hoy.split('-').map(Number)
  const dow = new Date(Date.UTC(anio, mes - 1, dia)).getUTCDay() // 0 = domingo
  return sumarDias(hoy, (7 - dow) % 7)
}

// Rentas con su brincolin y cliente, listas para pintar en una tarjeta
function aTarjetas(filas, hoy) {
  const manana = sumarDias(hoy, 1)
  return filas.map((f) => ({
    id: f.id,
    fecha: f.fecha,
    fechaTexto: fechaCorta(f.fecha),
    dia: etiquetaDia(f.fecha, hoy),
    brincolin: f.brincolin,
    medidas: f.measures,
    motores: f.motors,
    imagen: f.image,
    cliente: f.cliente,
    // Solo se reciben las rentas de hoy, de manana y las atrasadas (ver 'recibido')
    puedeRecibir: f.fecha <= manana
  }))
}

const SELECT_RENTAS = `SELECT r.id, DATE_FORMAT(bk.booking_date, '%Y-%m-%d') AS fecha,
            b.name AS brincolin, b.measures, b.motors, b.image, c.name AS cliente
       FROM bouncer_rentals r
       JOIN bouncer_bookings bk ON bk.rental_id = r.id
       JOIN bouncers b ON b.id = bk.bouncer_id
       JOIN customers c ON c.id = r.customer_id`


// ===================== 1) POR RECIBIR (con agenda) =====================

// GET /limpieza?ver=hoy|manana|semana|todos   o   ?fecha=AAAA-MM-DD (calendario)
// El brincolin regresa a la tienda DESPUES del evento. Aqui salen las rentas que aun no se reciben
// (status 'agendada'). La agenda filtra por dia de la renta:
//   hoy     = de hoy y las ATRASADAS (fecha pasada sin recibir): ninguna se debe perder de vista
//   manana  = solo las de manana
//   semana  = hasta el domingo (incluye hoy y atrasadas)
//   todos   = todas, tambien las de dias futuros (se ven para planear, sin boton Recibido)
//   fecha   = solo las de ese dia
exports.mostrar = async (req, res) => {
  const hoy = hoyMexico()
  const manana = sumarDias(hoy, 1)

  const fechaElegida = leerFecha(req.query.fecha) || ''
  let ver = ['hoy', 'manana', 'semana', 'todos'].includes(req.query.ver) ? req.query.ver : 'hoy'
  let condicion, parametros
  if (fechaElegida) {
    ver = 'fecha'
    condicion = 'bk.booking_date = ?'; parametros = [fechaElegida]
  } else if (ver === 'hoy') {
    condicion = 'bk.booking_date <= ?'; parametros = [hoy]
  } else if (ver === 'manana') {
    condicion = 'bk.booking_date = ?'; parametros = [manana]
  } else if (ver === 'semana') {
    condicion = 'bk.booking_date <= ?'; parametros = [domingoDeEstaSemana(hoy)]
  } else {
    condicion = '1 = 1'; parametros = []
  }

  const [filas] = await db.query(
    `${SELECT_RENTAS}
      WHERE r.status = 'agendada' AND ${condicion}
      ORDER BY bk.booking_date, r.id`,
    parametros
  )

  res.render('limpieza', {
    rentas: aTarjetas(filas, hoy),
    ver,
    fechaElegida,
    hoy,
    mensajeOk: MENSAJES_OK[req.query.ok] || '',
    mensajeError: MENSAJES_ERROR[req.query.error] || ''
  })
}


// ===================== 2) POR VERIFICAR Y LIMPIAR =====================

// GET /limpieza/verificar
// Rentas que ya se recibieron (en_verificacion) y aun no tienen resultado: la persona de Limpieza
// verifica el brincolin y lo marca "Verificado y limpio" o "Tiene daño".
exports.verificar = async (req, res) => {
  const hoy = hoyMexico()
  const [filas] = await db.query(
    `${SELECT_RENTAS}
      WHERE r.status = 'en_verificacion' AND r.verification_result IS NULL
      ORDER BY bk.booking_date, r.id`
  )
  res.render('limpieza-verificar', {
    rentas: aTarjetas(filas, hoy),
    mensajeOk: MENSAJES_OK[req.query.ok] || '',
    mensajeError: MENSAJES_ERROR[req.query.error] || ''
  })
}


// ===================== 3) DAÑOS =====================

// GET /limpieza/danos
// Todos los brincolines DAÑADOS (bouncers.status = 'danado'), de quien sea el daño: aunque el
// administrador ya lo haya revisado y decidido, el brincolin NO sale de aqui. Limpieza lo deja limpio
// y, cuando ya lo repararon, le avisa al administrador (boton "Reparado, avisar al administrador").
// Sale de esta lista cuando el administrador lo sube a 'disponible' (en Garantias).
exports.danos = async (req, res) => {
  const [filas] = await db.query(
    `SELECT b.id, b.name, b.measures, b.motors, b.image, b.repair_notified_at,
            u.name AS avisado_por,
            rd.rental_id AS renta, rd.description, rd.origin,
            c.name AS cliente
       FROM bouncers b
       LEFT JOIN users u ON u.id = b.repair_notified_by
       LEFT JOIN rental_damages rd ON rd.rental_id = (
              SELECT MAX(rd2.rental_id) FROM rental_damages rd2
                JOIN bouncer_bookings bk2 ON bk2.rental_id = rd2.rental_id
               WHERE bk2.bouncer_id = b.id)
       LEFT JOIN bouncer_rentals r ON r.id = rd.rental_id
       LEFT JOIN customers c ON c.id = r.customer_id
      WHERE b.status = 'danado' AND b.active = 1
      ORDER BY (b.repair_notified_at IS NOT NULL), b.name`
  )

  const formatoAviso = new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'America/Mexico_City' })
  res.render('limpieza-danos', {
    brincolines: filas.map((f) => ({
      id: f.id,
      nombre: f.name,
      medidas: f.measures,
      motores: f.motors,
      imagen: f.image,
      renta: f.renta,
      cliente: f.cliente,
      descripcion: f.description,
      // Lo que decidio el administrador: null = aun no decide (o falla sin renta, sin daño de Limpieza)
      origen: f.origin,
      decidiendo: f.renta !== null && f.origin === null,
      avisado: f.repair_notified_at !== null,
      avisadoTexto: f.repair_notified_at ? formatoAviso.format(f.repair_notified_at).replace(/\./g, '') : '',
      avisadoPor: f.avisado_por
    })),
    mensajeOk: MENSAJES_OK[req.query.ok] || '',
    mensajeError: MENSAJES_ERROR[req.query.error] || ''
  })
}

// POST /limpieza/danos/:id/reparado      (:id = id del BRINCOLIN)
// Limpieza avisa que el brincolin ya esta reparado y limpio. NO lo pone disponible: solo deja la
// marca (quien y cuando) para que el administrador la vea en Garantias y lo suba a disponible.
// Una sola UPDATE con el estado previo en el WHERE: si dos personas pulsan a la vez, solo una cambia fila.
exports.reparado = async (req, res) => {
  const id = Number(req.params.id)
  const [resultado] = await db.query(
    `UPDATE bouncers SET repair_notified_at = NOW(), repair_notified_by = ?
      WHERE id = ? AND status = 'danado' AND active = 1 AND repair_notified_at IS NULL`,
    [req.user.id, id]
  )
  if (resultado.affectedRows === 0) {
    const [filas] = await db.query('SELECT status FROM bouncers WHERE id = ?', [id])
    return res.redirect('/limpieza/danos?error=' + (filas[0] && filas[0].status === 'danado' ? 'yaAvisado' : 'noDanado'))
  }
  return res.redirect('/limpieza/danos?ok=avisado')
}


// Trae la renta con FOR UPDATE: nadie mas puede cambiarla hasta el commit. Si dos personas pulsan
// el mismo boton a la vez, la segunda espera y despues ya no encuentra la renta en ese paso.
async function bloquearRenta(cx, id) {
  const [filas] = await cx.query(
    `SELECT r.id, r.status, r.verification_result, r.deposit_amount, bk.bouncer_id,
            DATE_FORMAT(bk.booking_date, '%Y-%m-%d') AS fecha
       FROM bouncer_rentals r
       JOIN bouncer_bookings bk ON bk.rental_id = r.id
      WHERE r.id = ? FOR UPDATE`,
    [id]
  )
  return filas[0] || null
}


// ===================== PASO 1: RECIBIDO =====================

// POST /limpieza/:id/recibido      agendada -> en_verificacion
// Guarda quien lo recibio y cuando, y pone el brincolin FISICO en 'en_verificacion'.
exports.recibido = async (req, res) => {
  const id = Number(req.params.id)
  const cx = await db.getConnection()
  try {
    await cx.beginTransaction()
    const renta = await bloquearRenta(cx, id)
    if (!renta || renta.status !== 'agendada') {
      await cx.rollback()
      return res.redirect(pantalla(req, 'recibir') + '?error=noDisponible')
    }
    // Solo se reciben los de hoy y de manana (o atrasados): no se puede "recibir" uno de la proxima semana
    if (renta.fecha > sumarDias(hoyMexico(), 1)) {
      await cx.rollback()
      return res.redirect(pantalla(req, 'recibir') + '?error=muyPronto')
    }

    await cx.query(
      `UPDATE bouncer_rentals SET status = 'en_verificacion', received_by = ?, received_at = NOW() WHERE id = ?`,
      [req.user.id, id]
    )
    // Solo si estaba 'disponible': un brincolin 'danado' (de otra renta) NO debe pasar a verificacion
    await cx.query(`UPDATE bouncers SET status = 'en_verificacion' WHERE id = ? AND status = 'disponible'`, [renta.bouncer_id])

    await cx.commit()
    return res.redirect('/limpieza/verificar?ok=recibido')
  } catch (error) {
    await cx.rollback()
    throw error
  } finally {
    cx.release()
  }
}


// ===================== PASO 2A: LISTO (FUNCIONA Y ESTA LIMPIO) =====================

// POST /limpieza/:id/listo      en_verificacion -> finalizada
// Todo en una transaccion:
//   - la renta se cierra y queda quien la verifico (verified_by / verified_at)
//   - el brincolin vuelve a 'disponible': al cajero le aparece libre para ofrecerlo otra vez
//   - se crea la SOLICITUD de devolucion de la garantia: Limpieza no mueve dinero, solo avisa;
//     el administrador la aprueba en Solicitudes (siguiente paso del sprint)
exports.listo = async (req, res) => {
  const id = Number(req.params.id)
  const cx = await db.getConnection()
  try {
    await cx.beginTransaction()
    const renta = await bloquearRenta(cx, id)
    if (!renta || renta.status !== 'en_verificacion' || renta.verification_result !== null) {
      await cx.rollback()
      return res.redirect('/limpieza/verificar?error=noDisponible')
    }

    await cx.query(
      `UPDATE bouncer_rentals
          SET status = 'finalizada', verification_result = 'funciona', verified_by = ?, verified_at = NOW()
        WHERE id = ?`,
      [req.user.id, id]
    )
    // Solo si estaba 'en_verificacion': si sigue 'danado' (otra renta lo dano), solo el administrador lo repara
    await cx.query(`UPDATE bouncers SET status = 'disponible' WHERE id = ? AND status = 'en_verificacion'`, [renta.bouncer_id])
    await cx.query(
      `INSERT INTO approval_requests (type, reason, amount, rental_id, requested_by)
       VALUES ('devolucion_garantia', ?, ?, ?, ?)`,
      ['Verificado', renta.deposit_amount, id, req.user.id]
    )

    await cx.commit()
    return res.redirect('/limpieza/verificar?ok=listo')
  } catch (error) {
    await cx.rollback()
    throw error
  } finally {
    cx.release()
  }
}


// ===================== PASO 2B: DAÑADO =====================

// POST /limpieza/:id/danado      (llega: descripcion)
// Limpieza solo DESCRIBE lo que vio. La renta se queda en 'en_verificacion' y el brincolin pasa
// a 'danado' (ya no se ofrece). El ADMINISTRADOR decide despues el origen (cliente o negocio) y
// el costo, con lo que se guarda en rental_damages.
exports.danado = async (req, res) => {
  const id = Number(req.params.id)
  const descripcion = String((req.body && req.body.descripcion) || '').trim()
  if (!descripcion || descripcion.length > 255) return res.redirect('/limpieza/verificar?error=sinDescripcion')

  const cx = await db.getConnection()
  try {
    await cx.beginTransaction()
    const renta = await bloquearRenta(cx, id)
    if (!renta || renta.status !== 'en_verificacion' || renta.verification_result !== null) {
      await cx.rollback()
      return res.redirect('/limpieza/verificar?error=noDisponible')
    }

    await cx.query(
      `UPDATE bouncer_rentals SET verification_result = 'danado', verified_by = ?, verified_at = NOW() WHERE id = ?`,
      [req.user.id, id]
    )
    await cx.query(`INSERT INTO rental_damages (rental_id, description) VALUES (?, ?)`, [id, descripcion])
    // Si ya traia un aviso de 'reparado' de un daño anterior, se borra: este daño es nuevo
    await cx.query(
      `UPDATE bouncers SET status = 'danado', repair_notified_at = NULL, repair_notified_by = NULL WHERE id = ?`,
      [renta.bouncer_id]
    )

    await cx.commit()
    return res.redirect('/limpieza/danos?ok=danado')
  } catch (error) {
    await cx.rollback()
    throw error
  } finally {
    cx.release()
  }
}