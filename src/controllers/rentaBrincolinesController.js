const conexion = require('../database/db')
const { hoyMexico, leerFecha } = require('../utils/fechas')
const { sesionAbierta, aCentavos } = require('../utils/caja')
const { SQL_FUERA, RENTABLES_HOY, AVISO_SIN_VERIFICAR, SQL_VIENE_DE_OTRA, diaAnterior, sinVerificar } = require('../utils/brincolines')

// Version con promesas del pool, igual que en los demas controladores
const db = conexion.promise()

const METODOS = ['efectivo', 'transferencia', 'tarjeta']
const GARANTIA_CENTAVOS = 80000 // cuota de garantia: $800.00 (regla del negocio)

// Estado FISICO del brincolin (bouncers.status)
const ETIQUETAS_ESTADO = {
  disponible: 'Disponible',
  rentado: 'Rentado',
  en_verificacion: 'En verificación',
  en_limpieza: 'En limpieza',
  danado: 'Dañado'
}

// Suma (o resta) dias a una fecha AAAA-MM-DD. Se hace en UTC para que el horario del servidor
// no mueva el dia (mismo cuidado que utils/fechas.js).
function sumarDias(texto, dias) {
  const [anio, mes, dia] = texto.split('-').map(Number)
  return new Date(Date.UTC(anio, mes - 1, dia + dias)).toISOString().slice(0, 10)
}

// '2026-12-05' -> '05/12/2026'
function etiquetaCorta(texto) {
  const [anio, mes, dia] = texto.split('-')
  return dia + '/' + mes + '/' + anio
}

// Estado de una renta para mostrarlo en el modal "Rentas"
const ESTADOS_RENTA = {
  agendada: { texto: 'Agendada', clase: 'secondary' },
  entregada: { texto: 'Entregada', clase: 'info' },
  en_verificacion: { texto: 'En verificación', clase: 'warning' },
  finalizada: { texto: 'Finalizada', clase: 'success' },
  cancelada: { texto: 'Cancelada', clase: 'danger' }
}

// '2026-11-12' -> 'jueves, 12 de noviembre de 2026'
function etiquetaLarga(texto) {
  const [anio, mes, dia] = texto.split('-').map(Number)
  return new Intl.DateTimeFormat('es-MX', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC'
  }).format(new Date(Date.UTC(anio, mes - 1, dia)))
}


// ===================== AGENDA DE DISPONIBILIDAD (HU-20) =====================

// GET /caja/brincolines?fecha=AAAA-MM-DD&ver=libres|todos
// Para la fecha elegida, dice que brincolines estan LIBRES y cuales no (y por que), para que el
// cajero ofrezca solo los que si puede rentar. Por defecto: hoy y solo los libres.
//
// Un brincolin esta ocupado un dia cuando tiene una fila en bouncer_bookings con esa fecha. Esa
// tabla es la AGENDA UNICA: la comparten las rentas a domicilio y los eventos en salon, y su
// UNIQUE(bouncer_id, booking_date) impide en la BD apartar dos veces el mismo dia.
exports.agenda = async (req, res) => {
  const hoy = hoyMexico()

  let fecha = leerFecha(req.query.fecha) // null = vacia, false = no valida, o 'AAAA-MM-DD'
  let mensajeError = ''
  if (fecha === false) mensajeError = 'La fecha no es válida, se muestra la de hoy.'
  // Aviso que manda la pantalla de renta cuando el brincolin ya no se pudo rentar
  if (req.query.error) mensajeError = String(req.query.error).slice(0, 200)
  if (!fecha) fecha = hoy
  // El cajero solo ofrece y cobra: ve unicamente los libres (se fuerza aqui, en el servidor,
  // para que escribir ?ver=todos en la URL no le sirva). El administrador si puede ver todos.
  const esCajero = req.user.role === 'cajero'
  const ver = !esCajero && req.query.ver === 'todos' ? 'todos' : 'libres'

  const [filas] = await db.query(
    `SELECT b.id, b.name, b.measures, b.motors, b.install_requirements, b.price, b.image, b.status, b.category_id,
            bk.id AS reserva, bk.rental_id, bk.event_id,
            ${SQL_FUERA} AS fuera,
            ${SQL_VIENE_DE_OTRA} AS viene_de_otra,
            cr.name AS cliente, sp.name AS salon, ce.name AS responsable
       FROM bouncers b
       LEFT JOIN bouncer_bookings bk ON bk.bouncer_id = b.id AND bk.booking_date = ?
       LEFT JOIN bouncer_rentals r   ON r.id = bk.rental_id
       LEFT JOIN customers cr        ON cr.id = r.customer_id
       LEFT JOIN events e            ON e.id = bk.event_id
       LEFT JOIN spaces sp           ON sp.id = e.space_id
       LEFT JOIN customers ce        ON ce.id = e.customer_id
      WHERE b.active = 1
      ORDER BY b.name`,
    [fecha, diaAnterior(fecha), fecha] // en el orden en que aparecen los ?: fuera, viene_de_otra y la agenda de esa fecha
  )

  // Estado de cada brincolin EN ESA FECHA
  const brincolines = filas.map((b) => {
    let estado, detalle
    if (b.reserva) {
      estado = 'ocupado'
      detalle = b.rental_id
        ? 'Rentado a ' + b.cliente
        : 'Apartado en el salón ' + b.salon + ' (' + b.responsable + ')'
    } else if (fecha < hoy) {
      estado = 'pasada'
      detalle = 'Fecha pasada'
    } else if (b.status === 'danado') {
      estado = 'no_disponible'
      detalle = 'Dañado, en reparación'
    } else if (fecha === hoy && b.fuera) {
      // Hoy: salio en una renta y Limpieza aun no lo recibe, no esta en la tienda
      estado = 'no_disponible'
      detalle = 'Fuera de la tienda: aún no regresa'
    } else if (fecha === hoy && !RENTABLES_HOY.includes(b.status)) {
      // Hoy tambien cuenta su estado fisico (rentado). Fechas futuras: ya habra regresado y estara listo.
      estado = 'no_disponible'
      detalle = ETIQUETAS_ESTADO[b.status]
    } else {
      estado = 'libre'
      // Se puede rentar, pero si regresa de otra renta el cajero debe avisarle al cliente
      detalle = sinVerificar(fecha, hoy, b) ? AVISO_SIN_VERIFICAR : ''
    }
    return {
      id: b.id,
      name: b.name,
      measures: b.measures,
      motors: b.motors,
      install_requirements: b.install_requirements,
      price: b.price,
      image: b.image,
      category_id: b.category_id,
      estado,
      detalle,
      rentaId: b.rental_id || null // para el boton "Ver contrato" de los ocupados por una renta
    }
  })

  const libres = brincolines.filter((b) => b.estado === 'libre').length
  // Libres primero (el cajero ofrece de arriba hacia abajo); dentro de cada grupo, por nombre
  brincolines.sort((a, b) => (a.estado === 'libre' ? 0 : 1) - (b.estado === 'libre' ? 0 : 1))

  const visibles = ver === 'libres' ? brincolines.filter((b) => b.estado === 'libre') : brincolines

  // Categorias para la barra lateral, con cuantos brincolines visibles tiene cada una
  const [cats] = await db.query('SELECT id, name FROM bouncer_categories ORDER BY name')
  const categoriasBrincolin = cats.map((c) => ({
    id: c.id,
    nombre: c.name,
    cuenta: visibles.filter((b) => b.category_id === c.id).length
  }))
  const sinCategoria = visibles.filter((b) => !b.category_id).length

  // Rentas para el modal "Rentas": las que siguen vigentes (agendadas, entregadas o en verificacion) y las
  // finalizadas de los ultimos 365 dias. El modal las filtra en el navegador por fecha y por texto.
  const [rentasTodas] = await db.query(
    `SELECT r.id, r.status, DATE_FORMAT(COALESCE(bk.booking_date, r.cancelled_date), '%Y-%m-%d') AS fecha,
            b.name AS brincolin, c.name AS cliente, c.phone AS telefono
       FROM bouncer_rentals r
       LEFT JOIN bouncer_bookings bk ON bk.rental_id = r.id
       JOIN bouncers b          ON b.id = COALESCE(bk.bouncer_id, r.cancelled_bouncer_id)
       JOIN customers c         ON c.id = r.customer_id
      WHERE COALESCE(bk.booking_date, r.cancelled_date) IS NOT NULL
        AND (r.status IN ('agendada', 'entregada', 'en_verificacion') OR COALESCE(bk.booking_date, r.cancelled_date) >= ?)
      ORDER BY COALESCE(bk.booking_date, r.cancelled_date), r.id
      LIMIT 2000`,
    [sumarDias(hoy, -365)]
  )
  const rentasModal = rentasTodas.map((r) => ({
    id: r.id,
    brincolin: r.brincolin,
    cliente: r.cliente,
    telefono: r.telefono,
    estado: (ESTADOS_RENTA[r.status] || { texto: r.status }).texto,
    clase: (ESTADOS_RENTA[r.status] || { clase: 'secondary' }).clase,
    cancelada: r.status === 'cancelada',
    fecha: r.fecha, // AAAA-MM-DD, para filtrar
    fechaTexto: etiquetaCorta(r.fecha)
  }))

  res.render('caja-brincolines', {
    rentasModal,
    rentasDelDia: rentasModal.filter((r) => r.fecha === fecha && !r.cancelada).length,
    hoy,
    fecha,
    fechaTexto: etiquetaLarga(fecha),
    esHoy: fecha === hoy,
    ver,
    puedeVerTodos: !esCajero,
    anterior: sumarDias(fecha, -1),
    siguiente: sumarDias(fecha, 1),
    resumen: { libres, total: brincolines.length },
    brincolines: visibles,
    categoriasBrincolin,
    sinCategoria,
    totalVisibles: visibles.length,
    mensajeError
  })
}



// ===================== RENTA DE UN BRINCOLIN (HU-21) =====================

const formatoDinero = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' })

// Revisa si un brincolin se puede rentar en una fecha. Es la MISMA regla de la agenda (HU-20),
// pero aqui se vuelve a comprobar en el servidor porque entre que el cajero vio la agenda y
// pulso "Registrar renta" otra persona pudo rentarlo. Devuelve un texto de error o ''.
// 'cx' puede ser el pool o una conexion con transaccion (en ese caso la fila ya va bloqueada).
async function motivoNoRentable(cx, brincolin, fecha, hoy) {
  if (!brincolin || !brincolin.active) return 'Ese brincolín no existe o está dado de baja.'
  if (fecha < hoy) return 'La fecha de la renta no puede ser anterior a hoy.'
  if (brincolin.status === 'danado') return 'Ese brincolín está dañado y no se puede rentar.'
  // Misma regla de la agenda: fechas futuras solo piden que no este danado; HOY, que ya este en la tienda
  if (fecha === hoy) {
    if (!RENTABLES_HOY.includes(brincolin.status)) {
      return 'Ese brincolín no está disponible hoy (' + ETIQUETAS_ESTADO[brincolin.status].toLowerCase() + ').'
    }
    const [fuera] = await cx.query(
      `SELECT 1 AS fuera FROM bouncers b WHERE b.id = ? AND ${SQL_FUERA}`,
      [brincolin.id, fecha]
    )
    if (fuera.length > 0) return 'Ese brincolín sigue fuera de la tienda: aún no regresa.'
  }
  const [reservas] = await cx.query(
    'SELECT id FROM bouncer_bookings WHERE bouncer_id = ? AND booking_date = ?',
    [brincolin.id, fecha]
  )
  if (reservas.length > 0) return 'Ese brincolín ya está apartado para esa fecha.'
  return ''
}

// Datos del formulario con valores por defecto, para volver a pintarlo si hay errores
function datosVacios(fecha) {
  return {
    fecha, nombre: '', telefono: '', calle: '', numero: '', colonia: '', ciudad: '', cp: '', referencias: '',
    metodo: 'efectivo', recibido: '', folio: ''
  }
}

async function pintarFormulario(res, { brincolin, datos, errores, estado = 200 }) {
  const total = aCentavos(brincolin.price) + GARANTIA_CENTAVOS
  // Aviso para el cajero si el brincolin regresa de otra renta (ver utils/brincolines.js)
  let aviso = ''
  const hoy = hoyMexico()
  const fecha = leerFecha(datos.fecha) || hoy
  const [[previa]] = await db.query(
    `SELECT ${SQL_VIENE_DE_OTRA} AS viene_de_otra FROM bouncers b WHERE b.id = ?`,
    [diaAnterior(fecha), brincolin.id]
  )
  if (sinVerificar(fecha, hoy, { status: brincolin.status, viene_de_otra: previa ? previa.viene_de_otra : 0 })) aviso = AVISO_SIN_VERIFICAR
  return res.status(estado).render('renta-brincolin-form', {
    brincolin,
    datos,
    errores,
    aviso,
    hoy: hoyMexico(),
    montos: {
      renta: aCentavos(brincolin.price) / 100,
      garantia: GARANTIA_CENTAVOS / 100,
      total: total / 100
    }
  })
}

// GET /caja/brincolines/:id/rentar?fecha=AAAA-MM-DD
// Formulario de la renta. Llega desde la tarjeta "Libre" de la agenda, con la fecha ya elegida.
exports.mostrarRentar = async (req, res) => {
  const hoy = hoyMexico()
  const [filas] = await db.query('SELECT * FROM bouncers WHERE id = ?', [Number(req.params.id)])
  const brincolin = filas[0]
  let fecha = leerFecha(req.query.fecha)
  if (!fecha) fecha = hoy

  const motivo = await motivoNoRentable(db, brincolin, fecha, hoy)
  if (motivo) {
    // Si no se puede rentar, se regresa a la agenda de esa fecha con el aviso
    return res.redirect('/caja/brincolines?fecha=' + fecha + '&error=' + encodeURIComponent(motivo))
  }
  return pintarFormulario(res, { brincolin, datos: datosVacios(fecha), errores: [] })
}

// POST /caja/brincolines/:id/rentar
// Registra la renta: cliente + renta + apartado en la agenda + cobro (renta y garantia).
// TODO se guarda en una sola transaccion: o queda completo o no queda nada.
exports.rentar = async (req, res) => {
  const hoy = hoyMexico()
  const idBrincolin = Number(req.params.id)
  const [filas] = await db.query('SELECT * FROM bouncers WHERE id = ?', [idBrincolin])
  const brincolin = filas[0]
  if (!brincolin) return res.redirect('/caja/brincolines?error=' + encodeURIComponent('Ese brincolín no existe.'))

  const body = req.body
  const errores = []

  // ---- 1. Validar lo que capturo el cajero ----
  let fecha = leerFecha(body.fecha)
  if (!fecha) {
    errores.push('Elige una fecha de renta válida.')
    fecha = hoy
  }
  const nombre = String(body.nombre || '').trim()
  // Telefono: se aceptan espacios, guiones y parentesis, pero deben quedar 10 digitos
  const telefono = String(body.telefono || '').replace(/[\s\-()]/g, '')
  // Domicilio por campos (el total cabe en los 255 caracteres de la columna); en la BD se guarda como un solo texto (bouncer_rentals.delivery_address)
  const calle = String(body.calle || '').trim()
  const numero = String(body.numero || '').trim()
  const colonia = String(body.colonia || '').trim()
  const ciudad = String(body.ciudad || '').trim()
  const cp = String(body.cp || '').trim()
  const referencias = String(body.referencias || '').trim()

  if (!nombre) errores.push('Escribe el nombre del cliente.')
  else if (nombre.length > 100) errores.push('El nombre no puede pasar de 100 caracteres.')
    // Sin minimo de digitos (hay numeros de otros paises). El unico tope es la columna de la BD (20 caracteres)
  if (!/^\+?\d+$/.test(telefono)) errores.push('Escribe un teléfono válido: solo números (puede empezar con +).')
  else if (telefono.length > 20) errores.push('El teléfono es demasiado largo (máximo 20 caracteres sin espacios ni guiones).')
  if (!calle) errores.push('Escribe la calle del domicilio de entrega.')
  else if (calle.length > 60) errores.push('La calle no puede pasar de 60 caracteres.')
  if (!numero) errores.push('Escribe el número del domicilio (o "S/N").')
  else if (numero.length > 10) errores.push('El número no puede pasar de 10 caracteres.')
  if (!colonia) errores.push('Escribe la colonia.')
  else if (colonia.length > 50) errores.push('La colonia no puede pasar de 50 caracteres.')
  if (!ciudad) errores.push('Escribe la ciudad o municipio.')
  else if (ciudad.length > 40) errores.push('La ciudad no puede pasar de 40 caracteres.')
    // El codigo postal es opcional y de cualquier formato; el tope solo cuida que el domicilio quepa en 255 caracteres
  if (cp.length > 10) errores.push('El código postal no puede pasar de 10 caracteres.')
  if (referencias.length > 60) errores.push('Las referencias no pueden pasar de 60 caracteres.')

  // "Hidalgo #12, Col. Centro, Uriangato, C.P. 38980. Ref: casa azul" (maximo 246 caracteres, caben en los 255 de la columna)
    const domicilio = `${calle} #${numero}, Col. ${colonia}, ${ciudad}` + (cp ? `, C.P. ${cp}` : '') + (referencias ? `. Ref: ${referencias}` : '')

  // El precio sale de la BASE DE DATOS, nunca del formulario (el navegador no manda montos)
  const rentaCentavos = aCentavos(brincolin.price)
  const totalCentavos = rentaCentavos + GARANTIA_CENTAVOS

  // ---- 2. Validar el pago (igual que en comida rapida) ----
  const metodo = body.metodo
  let recibidoCentavos = null
  let folio = null
  if (!METODOS.includes(metodo)) {
    errores.push('Elige la forma de pago.')
  } else if (metodo === 'efectivo') {
    const recibido = String(body.recibido || '').trim()
    recibidoCentavos = /^\d+(\.\d{1,2})?$/.test(recibido) ? aCentavos(recibido) : NaN
    if (!Number.isFinite(recibidoCentavos) || recibidoCentavos < totalCentavos) {
      errores.push('El efectivo recibido no cubre el total (' + formatoDinero.format(totalCentavos / 100) + ').')
    } else if (recibidoCentavos > 99999999) {
      errores.push('El efectivo recibido no es válido.')
    }
  } else {
    folio = String(body.folio || '').trim()
    if (!folio) errores.push('Captura el folio del pago.')
    else if (folio.length > 50) errores.push('El folio no puede pasar de 50 caracteres.')
  }

  const datos = {
    fecha, nombre, telefono, calle, numero, colonia, ciudad, cp, referencias,
    metodo: METODOS.includes(metodo) ? metodo : 'efectivo',
    recibido: String(body.recibido || ''), folio: String(body.folio || '')
  }
  if (errores.length > 0) return pintarFormulario(res, { brincolin, datos, errores, estado: 400 })

  // ---- 3. Guardar todo en una transaccion ----
  const cx = await db.getConnection()
  let idRenta
  try {
    await cx.beginTransaction()

    // Sin caja abierta no se cobra. FOR UPDATE: si se hace el corte en otra pestaña, espera.
    const sesionId = await sesionAbierta(cx, req.user.id, true)
    if (!sesionId) {
      await cx.rollback()
      return pintarFormulario(res, {
        brincolin, datos, estado: 409,
        errores: ['Primero abre tu caja en "Mi caja" para poder cobrar.']
      })
    }

    // Se bloquea la fila del brincolin: si dos cajeros lo rentan al mismo tiempo, el segundo
    // espera aqui y, al entrar, ya ve que esta apartado. (La BD ademas lo impide con el
    // UNIQUE de bouncer_bookings, que es la ultima defensa.)
    const [bloqueado] = await cx.query('SELECT * FROM bouncers WHERE id = ? FOR UPDATE', [idBrincolin])
    const motivo = await motivoNoRentable(cx, bloqueado[0], fecha, hoy)
    if (motivo) {
      await cx.rollback()
      return pintarFormulario(res, { brincolin, datos, errores: [motivo], estado: 409 })
    }

    // El cliente NO es un catalogo: se guarda su registro con esta renta
    const [cliente] = await cx.query(
      'INSERT INTO customers (name, phone, address) VALUES (?, ?, ?)',
      [nombre, telefono, domicilio]
    )
    // price = precio de HOY (si manana sube, esta renta conserva el que se cobro)
    const [renta] = await cx.query(
      `INSERT INTO bouncer_rentals (customer_id, delivery_address, price, deposit_amount, created_by)
       VALUES (?, ?, ?, ?, ?)`,
      [cliente.insertId, domicilio, rentaCentavos / 100, GARANTIA_CENTAVOS / 100, req.user.id]
    )
    idRenta = renta.insertId

    // Apartar el dia en la agenda unica
    await cx.query(
      'INSERT INTO bouncer_bookings (bouncer_id, booking_date, rental_id) VALUES (?, ?, ?)',
      [idBrincolin, fecha, idRenta]
    )

    // Dos cobros: la renta y la garantia. Asi el corte los separa y, en HU-23, la garantia
    // se puede devolver sola. El efectivo recibido se guarda en el primero con el total.
    await cx.query(
      `INSERT INTO payments (cash_session_id, kind, concept, method, amount, received_amount, reference, rental_id)
       VALUES (?, 'cobro', 'renta_brincolin', ?, ?, ?, ?, ?)`,
      [sesionId, metodo, rentaCentavos / 100, recibidoCentavos === null ? null : rentaCentavos / 100, folio, idRenta]
    )
    await cx.query(
      `INSERT INTO payments (cash_session_id, kind, concept, method, amount, received_amount, reference, rental_id)
       VALUES (?, 'cobro', 'garantia', ?, ?, ?, ?, ?)`,
      [sesionId, metodo, GARANTIA_CENTAVOS / 100, recibidoCentavos === null ? null : GARANTIA_CENTAVOS / 100, folio, idRenta]
    )

    await cx.commit()
  } catch (error) {
    await cx.rollback()
    console.error(error)
    // Si otra persona lo aparto justo antes, el UNIQUE de la BD avisa con ER_DUP_ENTRY
    const choque = error.code === 'ER_DUP_ENTRY'
    return pintarFormulario(res, {
      brincolin, datos, estado: choque ? 409 : 500,
      errores: [choque ? 'Ese brincolín ya está apartado para esa fecha.' : 'Error del servidor. La renta no se registró; intenta de nuevo.']
    })
  } finally {
    cx.release()
  }

  const cambio = recibidoCentavos === null ? 0 : (recibidoCentavos - totalCentavos) / 100
  return res.redirect('/caja/brincolines/rentas/' + idRenta + '?ok=creada&cambio=' + cambio)
}

// Datos completos de una renta (para la pantalla de resumen y para el contrato)
async function cargarRenta(id) {
  const [filas] = await db.query(
    `SELECT r.id, r.status, r.delivery_address, r.price, r.deposit_amount, r.created_at,
            c.name AS cliente, c.phone AS telefono,
            COALESCE(bk.booking_date, r.cancelled_date) AS booking_date,
            DATE_FORMAT(COALESCE(bk.booking_date, r.cancelled_date), '%Y-%m-%d') AS fecha,
            b.name AS brincolin, b.measures, b.motors, b.install_requirements,
            u.name AS cajero
       FROM bouncer_rentals r
       JOIN customers c ON c.id = r.customer_id
       LEFT JOIN bouncer_bookings bk ON bk.rental_id = r.id
       LEFT JOIN bouncers b ON b.id = COALESCE(bk.bouncer_id, r.cancelled_bouncer_id)
       JOIN users u ON u.id = r.created_by
      WHERE r.id = ?`,
    [id]
  )
  if (filas.length === 0) return null
  const [pagos] = await db.query(
    `SELECT concept, method, amount, received_amount, reference
       FROM payments WHERE rental_id = ? AND kind = 'cobro' ORDER BY id`,
    [id]
  )
  return { ...filas[0], pagos }
}

// GET /caja/brincolines/rentas/:id
// Resumen de la renta ya registrada, con el boton para generar el contrato.
// Avisos de error de la pantalla de la renta (cancelacion)
const MENSAJES_ERROR_RENTA = {
  motivo: 'Escribe el motivo de la cancelación (máximo 255 caracteres).',
  noVigente: 'Esa renta ya no se puede cancelar: ya se entregó, ya pasó su fecha o ya estaba cancelada.',
  yaSolicitada: 'Esa renta ya tiene una solicitud de cancelación pendiente.'
}

exports.verRenta = async (req, res) => {
  const renta = await cargarRenta(Number(req.params.id))
  if (!renta) {
    return res.status(404).render('error', { titulo: 'Renta no encontrada', mensaje: 'Esa renta no existe.' })
  }
  const cambio = Number(req.query.cambio)

  // Punto 11: cancelar la renta. Solo si sigue agendada (el brincolin aun no sale) y la fecha no ha pasado.
  const [solicitudes] = await db.query(
    `SELECT status, reason, review_comment FROM approval_requests
      WHERE rental_id = ? AND type = 'cancelacion_renta' ORDER BY id DESC LIMIT 1`,
    [renta.id]
  )
  const sol = solicitudes[0] || null
  const vigente = renta.status === 'agendada' && renta.fecha && renta.fecha >= hoyMexico()
  const cancelacion = {
    cancelada: renta.status === 'cancelada',
    puedeSolicitar: Boolean(vigente && !(sol && sol.status === 'pendiente')),
    pendiente: Boolean(sol && sol.status === 'pendiente'),
    rechazada: sol && sol.status === 'rechazada' ? { comentario: sol.review_comment } : null,
    motivo: sol ? sol.reason : ''
  }

  res.render('renta-brincolin-listo', {
    renta,
    cancelacion,
    mensajeOk: req.query.ok === 'cancelacion' ? 'Solicitud de cancelación enviada: la renta sigue vigente hasta que el administrador la apruebe' : '',
    mensajeError: MENSAJES_ERROR_RENTA[req.query.error] || '',
    fechaTexto: renta.fecha ? etiquetaLarga(renta.fecha) : '',
    metodo: renta.pagos[0] ? renta.pagos[0].method : '',
    folio: renta.pagos[0] ? renta.pagos[0].reference : null,
    total: Number(renta.price) + Number(renta.deposit_amount),
    cambio: req.query.ok === 'creada' && Number.isFinite(cambio) ? cambio : 0,
    recienCreada: req.query.ok === 'creada'
  })
}


// ===================== CONTRATO DE RENTA EN PDF (HU-22) =====================

// Clausulas del contrato. Es una PLANTILLA FIJA: el contrato solo cambia en los datos del
// cliente, el brincolin, la fecha y los montos. Para cambiar el texto legal se edita aqui.
function clausulas(renta) {
  const garantia = formatoDinero.format(Number(renta.deposit_amount))
  return [
    ['PRIMERA. Objeto.', 'El ARRENDADOR renta al ARRENDATARIO el brincolín descrito en este contrato, para su uso durante un solo día, en la fecha y el domicilio de entrega indicados.'],
    ['SEGUNDA. Instalación y retiro.', 'El personal del ARRENDADOR entrega, instala y recoge el brincolín en el domicilio indicado. El ARRENDATARIO se compromete a cumplir los requisitos de instalación señalados y a permitir el acceso del personal.'],
    ['TERCERA. Pago.', 'El ARRENDATARIO cubre en este acto el pago completo de la renta y una cuota de garantía de ' + garantia + ', por la forma de pago indicada.'],
    ['CUARTA. Garantía.', 'Al recoger el brincolín, el personal del ARRENDADOR verifica su estado. Si funciona correctamente, la cuota de garantía se devuelve al ARRENDATARIO. Si presenta daños causados por el ARRENDATARIO, la cuota de garantía se retiene y, si el costo del daño es mayor a la cuota, el ARRENDATARIO paga la diferencia. Si el daño no fue causado por el ARRENDATARIO, no se le cobra y se le devuelve la garantía.'],
    ['QUINTA. Uso y cuidado.', 'El ARRENDATARIO es responsable del brincolín desde su instalación hasta que sea recogido, y se obliga a darle un uso adecuado y a supervisar a las personas que lo utilicen.'],
    ['SEXTA. Cancelaciones y fallas del equipo.', 'El pago de la renta no es reembolsable por decisión del ARRENDATARIO; cualquier cancelación o cambio de fecha queda sujeto a la autorización del ARRENDADOR, quien decide si procede y la cantidad que se devuelve, por el mismo medio de pago. Si el brincolín falla el día del evento por causa atribuible al ARRENDADOR, este lo reemplazará por otro brincolín disponible o devolverá al ARRENDATARIO la totalidad de lo pagado, incluida la cuota de garantía, por el mismo medio de pago. Si el brincolín de reemplazo tiene un precio menor, se devuelve la diferencia.']
  ]
}

// GET /caja/brincolines/rentas/:id/contrato.pdf
exports.contrato = async (req, res) => {
  // pdfkit se carga aqui para que, si no estuviera instalado, solo falle el PDF (igual que el ticket)
  let PDFDocument
  try {
    PDFDocument = require('pdfkit')
  } catch (error) {
    return res.status(500).render('error', {
      titulo: 'Falta instalar pdfkit',
      mensaje: 'Para generar contratos ejecuta: docker exec -it pudding_app npm install pdfkit'
    })
  }

  const renta = await cargarRenta(Number(req.params.id))
  if (!renta) {
    return res.status(404).render('error', { titulo: 'Contrato no encontrado', mensaje: 'Esa renta no existe.' })
  }
  if (renta.status === 'cancelada') {
    return res.status(409).render('error', { titulo: 'Renta cancelada', mensaje: 'Esa renta fue cancelada: ya no tiene contrato.' })
  }

  const folio = String(renta.id).padStart(6, '0')
  const doc = new PDFDocument({
    size: 'LETTER',
    margins: { top: 50, bottom: 50, left: 55, right: 55 },
    info: { Title: 'Contrato de renta ' + folio + ' - Events and Snacks Pudding' }
  })
  res.setHeader('Content-Type', 'application/pdf')
  res.setHeader('Content-Disposition', 'inline; filename="contrato-renta-' + renta.id + '.pdf"')
  doc.pipe(res)
  dibujarContrato(doc, renta, folio)
  doc.end()
}

function dibujarContrato(doc, renta, folio) {
  const M = doc.page.margins.left
  const ancho = doc.page.width - M * 2
  const metodos = { efectivo: 'Efectivo', transferencia: 'Transferencia', tarjeta: 'Tarjeta' }
  const metodo = renta.pagos[0] ? metodos[renta.pagos[0].method] : ''
  const total = Number(renta.price) + Number(renta.deposit_amount)
  const fechaContrato = new Intl.DateTimeFormat('es-MX', {
    dateStyle: 'long', timeStyle: 'short', timeZone: 'America/Mexico_City'
  }).format(renta.created_at)

  // Fila "Etiqueta: valor" con la etiqueta en negritas
  const dato = (etiqueta, valor) => {
    doc.font('Helvetica-Bold').fontSize(9.5).text(etiqueta + ': ', M, doc.y, { continued: true, width: ancho })
    doc.font('Helvetica').text(String(valor), { width: ancho })
  }
  const titulo = (texto) => {
    doc.moveDown(0.8)
    doc.font('Helvetica-Bold').fontSize(10.5).fillColor('#000000').text(texto, M, doc.y, { width: ancho })
    doc.strokeColor('#999999').moveTo(M, doc.y + 1).lineTo(M + ancho, doc.y + 1).stroke()
    doc.moveDown(0.4)
  }

  doc.fillColor('#000000')
  doc.font('Helvetica-Bold').fontSize(15).text('EVENTS AND SNACKS PUDDING', M, 50, { width: ancho, align: 'center' })
  doc.font('Helvetica-Bold').fontSize(12).text('CONTRATO DE RENTA DE BRINCOLÍN', { width: ancho, align: 'center' })
  doc.moveDown(0.3)
  doc.font('Helvetica').fontSize(9.5).text('Folio ' + folio + '  ·  ' + fechaContrato, { width: ancho, align: 'center' })

  titulo('PARTES')
  dato('ARRENDADOR', 'Events and Snacks Pudding (atendió: ' + renta.cajero + ')')
  dato('ARRENDATARIO', renta.cliente)
  dato('Teléfono', renta.telefono)

  titulo('SERVICIO')
  dato('Brincolín', renta.brincolin + ' (' + renta.measures + ', ' + renta.motors + ' motor' + (renta.motors === 1 ? '' : 'es') + ')')
  dato('Fecha de la renta', etiquetaLarga(renta.fecha))
  dato('Domicilio de entrega', renta.delivery_address)
  dato('Requisitos de instalación', renta.install_requirements)

  titulo('PAGO')
  dato('Renta del brincolín', formatoDinero.format(Number(renta.price)))
  dato('Cuota de garantía', formatoDinero.format(Number(renta.deposit_amount)))
  dato('Total pagado', formatoDinero.format(total))
  dato('Forma de pago', metodo)

  titulo('CLÁUSULAS')
  doc.font('Helvetica').fontSize(9)
  clausulas(renta).forEach(([encabezado, texto]) => {
    doc.font('Helvetica-Bold').text(encabezado + ' ', M, doc.y, { continued: true, width: ancho, align: 'justify' })
    doc.font('Helvetica').text(texto, { width: ancho, align: 'justify' })
    doc.moveDown(0.4)
  })

  // Lineas de firma. Si no cabe en la hoja, pasa completo a la siguiente.
  if (doc.y > doc.page.height - 150) doc.addPage()
  doc.moveDown(2.5)
  const y = doc.y
  const mitad = ancho / 2
  doc.strokeColor('#000000')
  doc.moveTo(M + 10, y).lineTo(M + mitad - 20, y).stroke()
  doc.moveTo(M + mitad + 20, y).lineTo(M + ancho - 10, y).stroke()
  doc.font('Helvetica-Bold').fontSize(9)
  doc.text('EL ARRENDADOR', M + 10, y + 4, { width: mitad - 30, align: 'center' })
  doc.text('EL ARRENDATARIO', M + mitad + 20, y + 4, { width: mitad - 30, align: 'center' })
  doc.font('Helvetica').fontSize(8.5)
  doc.text('Events and Snacks Pudding', M + 10, y + 17, { width: mitad - 30, align: 'center' })
  doc.text(renta.cliente, M + mitad + 20, y + 17, { width: mitad - 30, align: 'center' })
}