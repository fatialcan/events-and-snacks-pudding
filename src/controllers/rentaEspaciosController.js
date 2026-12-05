const conexion = require('../database/db')
const { hoyMexico, leerFecha, sumarDias } = require('../utils/fechas')
const { sesionAbierta, aCentavos } = require('../utils/caja')
const { reglaOfrecer, AVISO_SIN_VERIFICAR, SQL_VIENE_DE_OTRA, diaAnterior, sinVerificar } = require('../utils/brincolines')
const { cuentasEvento, CONCEPTOS_PAGO, PLAZO_CANCELAR_HORAS, fueraDePlazo } = require('../utils/eventos')

// Version con promesas del pool, igual que en los demas controladores
const db = conexion.promise()

const METODOS = ['efectivo', 'transferencia', 'tarjeta']

// Brincolines permitidos por salon (tabla space_bouncers). Un salon SIN ninguno marcado no ofrece brincolines
// (un brincolin grande no cabe en un salon chico). Lleva UN parametro (?): el id del salon.
// Se usa en un WHERE donde la tabla de brincolines es 'b'.
const SQL_PERMITIDO = `EXISTS (SELECT 1 FROM space_bouncers sp WHERE sp.space_id = ? AND sp.bouncer_id = b.id)`


// REGLAS DE ANTICIPACION (si el profesor las cambia, se cambian solo aqui)
//   ANTICIPACION_MINIMA_DIAS: cuantos dias antes como minimo se puede apartar (0 = se puede apartar el mismo dia, 1 = desde manana)
//   DIAS_PARA_ANTICIPO: con menos dias que estos, el evento se paga COMPLETO (no se permite el 50%)
const ANTICIPACION_MINIMA_DIAS = 0
const DIAS_PARA_ANTICIPO = 2
const DIAS_SALDO = 1 // el saldo se liquida a mas tardar 1 dia antes del evento (siempre, sin importar cuando se aparto)

// Horario del evento (fijo): los alimentos se entregan dentro de este lapso

const formatoDinero = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' })

// La BD guarda las fechas con hora en UTC; el negocio esta en Mexico (misma proteccion que cocinaController)
const formatoHora = (() => {
  try {
    return new Intl.DateTimeFormat('es-MX', { timeStyle: 'short', timeZone: 'America/Mexico_City' })
  } catch (error) {
    return new Intl.DateTimeFormat('es-MX', { timeStyle: 'short' })
  }
})()

// Fecha y hora de la entrega / recepcion del salon (HU-32)
const formatoFechaHora = (() => {
  try {
    return new Intl.DateTimeFormat('es-MX', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Mexico_City' })
  } catch (error) {
    return new Intl.DateTimeFormat('es-MX', { dateStyle: 'short', timeStyle: 'short' })
  }
})()

// Estados del evento (events.status) con su etiqueta y color de insignia
//   apartado -> (Entregar el salon) en_curso -> (Recibir el salon) finalizado
const ESTADOS_EVENTO = {
  apartado: { texto: 'Apartado', clase: 'secondary' },
  en_curso: { texto: 'En curso', clase: 'primary' },
  finalizado: { texto: 'Finalizado', clase: 'success' },
  cancelado: { texto: 'Cancelado', clase: 'danger' }
}

// Dias que faltan de 'desde' a 'hasta' (ambas AAAA-MM-DD). Se calcula en UTC para que el
// horario del servidor no mueva el dia (mismo cuidado que utils/fechas.js).
function diasEntre(desde, hasta) {
  const [a1, m1, d1] = desde.split('-').map(Number)
  const [a2, m2, d2] = hasta.split('-').map(Number)
  return Math.round((Date.UTC(a2, m2 - 1, d2) - Date.UTC(a1, m1 - 1, d1)) / 86400000)
}

// '2026-11-25' -> 'miércoles, 25 de noviembre de 2026'
function etiquetaLarga(texto) {
  const [anio, mes, dia] = texto.split('-').map(Number)
  return new Intl.DateTimeFormat('es-MX', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC'
  }).format(new Date(Date.UTC(anio, mes - 1, dia)))
}


// ===================== DISPONIBILIDAD DE SALONES (HU-26) =====================

// GET /caja/espacios?fecha=AAAA-MM-DD&ver=libres|todos
// Para la fecha elegida, dice que salones estan LIBRES y cuales no (y por que), para que el
// cajero ofrezca solo los que si puede apartar. Por defecto: hoy y solo los libres.
//
// Un salon esta ocupado un dia cuando tiene un evento con esa fecha (events). La BD ademas lo
// impide con UNIQUE(space_id, event_date): un evento por salon por dia.
//
// Un salon libre tampoco se ofrece si ese dia no quedan brincolines libres para su paquete
// (cada salon incluye 1 o 2 brincolines, que se eligen al apartar). Es la misma regla de la
// agenda de brincolines (HU-20), porque rentas y eventos comparten el inventario.
exports.agenda = async (req, res) => {
  const hoy = hoyMexico()

  let fecha = leerFecha(req.query.fecha) // null = vacia, false = no valida, o 'AAAA-MM-DD'
  let mensajeError = ''
  if (fecha === false) mensajeError = 'La fecha no es válida, se muestra la de hoy.'
  // Aviso que mandara la pantalla de apartado cuando el salon ya no se pudo apartar
  if (req.query.error) mensajeError = String(req.query.error).slice(0, 200)
  if (!fecha) fecha = hoy

  // El cajero solo ofrece y cobra: ve unicamente los libres (se fuerza aqui, en el servidor,
  // para que escribir ?ver=todos en la URL no le sirva). El administrador si puede ver todos.
  const esCajero = req.user.role === 'cajero'
  const ver = !esCajero && req.query.ver === 'todos' ? 'todos' : 'libres'

  // Salones activos y, si tienen evento ese dia, quien lo aparto
  const [filas] = await db.query(
    `SELECT s.id, s.name, s.capacity, s.price, s.included_bouncers, s.furniture, s.image, s.category_id,
            e.id AS evento_id, c.name AS responsable
       FROM spaces s
       LEFT JOIN events e    ON e.space_id = s.id AND e.event_date = ? AND e.status <> 'cancelado'
       LEFT JOIN customers c ON c.id = e.customer_id
      WHERE s.active = 1
      ORDER BY s.capacity, s.name`,
    [fecha]
  )

  // Brincolines libres ese dia. Misma regla que la agenda de brincolines (utils/brincolines.js):
  // activo, sin reserva esa fecha y que se pueda ofrecer ese dia.
  const regla = reglaOfrecer(fecha, hoy)
  const [libresFilas] = await db.query(
    `SELECT b.id
       FROM bouncers b
      WHERE b.active = 1
        AND ${regla.sql}
        AND NOT EXISTS (SELECT 1 FROM bouncer_bookings bk
                         WHERE bk.bouncer_id = b.id AND bk.booking_date = ?)`,
    [...regla.params, fecha]
  )
  const brincolinesLibres = libresFilas.length
  const idsLibres = new Set(libresFilas.map((f) => f.id))

  // Brincolines permitidos por salon. Sin filas = el salon no ofrece brincolines.
  const [permitidosFilas] = await db.query('SELECT space_id, bouncer_id FROM space_bouncers')
  const permitidosDe = new Map()
  permitidosFilas.forEach((p) => {
    if (!permitidosDe.has(p.space_id)) permitidosDe.set(p.space_id, new Set())
    permitidosDe.get(p.space_id).add(p.bouncer_id)
  })
  const libresDelSalon = (idSalon) => {
    const permitidos = permitidosDe.get(idSalon)
    return permitidos ? [...permitidos].filter((id) => idsLibres.has(id)).length : 0
  }

  // Estado de cada salon EN ESA FECHA
  const salones = filas.map((s) => {
    const disponibles = libresDelSalon(s.id) // brincolines libres Y permitidos para este salon
    let estado, detalle
    if (s.evento_id) {
      estado = 'ocupado'
      detalle = 'Apartado por ' + s.responsable
    } else if (fecha < hoy) {
      estado = 'pasada'
      detalle = 'Fecha pasada'
    } else if (disponibles < s.included_bouncers) {
      estado = 'sin_brincolines'
      detalle = 'No hay brincolines disponibles en esta fecha para este salón.'
    } else {
      estado = 'libre'
      detalle = ''
    }
    return { ...s, estado, detalle }
  })

  const libres = salones.filter((s) => s.estado === 'libre').length

  // Eventos para el modal "Eventos" (HU-32): los que siguen vigentes (apartados o en curso) y los
  // finalizados de los ultimos 365 dias. El modal los filtra en el navegador por fecha y por texto.
  // El cajero solo ve salones libres, asi que este modal es su camino al resumen del evento: desde
  // ahi entrega o recibe el salon, aunque el evento ya este pagado completo.
  const [eventosTodos] = await db.query(
    `SELECT e.id, e.status, DATE_FORMAT(e.event_date, '%Y-%m-%d') AS fecha,
            s.name AS salon, c.name AS responsable, c.phone AS telefono
       FROM events e
       JOIN spaces s    ON s.id = e.space_id
       JOIN customers c ON c.id = e.customer_id
      WHERE e.status IN ('apartado', 'en_curso') OR e.event_date >= ?
      ORDER BY e.event_date, s.capacity, e.id
      LIMIT 2000`,
    [sumarDias(hoy, -365)]
  )
  const eventosModal = eventosTodos.map((e) => ({
    id: e.id,
    salon: e.salon,
    responsable: e.responsable,
    telefono: e.telefono,
    estado: ESTADOS_EVENTO[e.status].texto,
    clase: ESTADOS_EVENTO[e.status].clase,
    fecha: e.fecha, // AAAA-MM-DD, para filtrar
    fechaTexto: etiquetaCorta(e.fecha),
    cancelado: e.status === 'cancelado', // el modal los oculta salvo que se marque "Mostrar canceladas"
    sinRecibir: e.status === 'en_curso' && e.fecha < hoy // se entrego y nadie lo ha recibido: siempre se muestra
  }))
  const saldosLista = (await eventosConSaldo(db, hoy)).map((e) => ({
    id: e.id, salon: e.salon, responsable: e.responsable, telefono: e.telefono,
    fecha: e.fecha, fechaTexto: etiquetaCorta(e.fecha), limite: etiquetaCorta(e.limite),
    total: formatoDinero.format(e.totalCent / 100),
    pagado: formatoDinero.format(e.pagadoCent / 100),
    saldo: formatoDinero.format(e.saldoCent / 100),
    estado: e.estado, clase: e.clase, vencido: e.vencido
  }))
  // Libres primero (el cajero ofrece de arriba hacia abajo); dentro de cada grupo se conserva
  // el orden por capacidad (Array.sort es estable)
  salones.sort((a, b) => (a.estado === 'libre' ? 0 : 1) - (b.estado === 'libre' ? 0 : 1))

  // Salones que se muestran (el cajero ve los libres y los que no tienen brincolines ese dia)
  const salonesVista = ver === 'libres' ? salones.filter((s) => s.estado === 'libre' || s.estado === 'sin_brincolines') : salones

  // Categorias de la barra lateral: las que asigna el administrador (Salones > Categorias).
  // Cada tarjeta lleva el id de su categoria; "Sin categoria" solo aparece si algun salon la necesita.
  const [catsBD] = await db.query('SELECT id, name FROM space_categories ORDER BY name')
  salonesVista.forEach((s) => { s.categoria = s.category_id ? String(s.category_id) : 'sin' })
  const categoriasSalon = catsBD.map((c) => ({
    id: String(c.id), nombre: c.name, icono: 'bi bi-cake2', rango: '',
    cuenta: salonesVista.filter((s) => s.categoria === String(c.id)).length
  }))
  const sinCategoria = salonesVista.filter((s) => s.categoria === 'sin').length
  if (sinCategoria > 0) categoriasSalon.push({ id: 'sin', nombre: 'Sin categoría', icono: 'bi-question-circle', rango: '', cuenta: sinCategoria })

  res.render('caja-espacios', {
    categoriasSalon,
    fecha,
    hoy,
    fechaTexto: etiquetaLarga(fecha),
    esHoy: fecha === hoy,
    ver,
    puedeVerTodos: !esCajero,
    anterior: sumarDias(fecha, -1),
    siguiente: sumarDias(fecha, 1),
    resumen: { libres, total: salones.length, brincolinesLibres: Number(brincolinesLibres) },
    saldosPendientes: saldosLista.length,
    eventosModal,
    // Cuantos eventos corresponden a la fecha que se esta viendo (mas los que faltan por recibir): numero del boton
    eventosDelDia: eventosModal.filter((e) => !e.cancelado && (e.fecha === fecha || e.sinRecibir)).length,
    saldosLista,
    // El cajero ve los libres y los que no tienen brincolines ese dia (con su aviso, sin boton de apartar)
    salones: salonesVista,
    mensajeError
  })
}



// ===================== APARTAR UN SALON (HU-27 y HU-28) =====================

// Revisa si un salon se puede apartar en una fecha. Es la MISMA regla de la agenda (HU-26), pero
// aqui se vuelve a comprobar en el servidor porque entre que el cajero vio la agenda y pulso
// "Registrar" otra persona pudo apartarlo. Devuelve un texto de error o ''.
// 'cx' puede ser el pool o una conexion con transaccion (en ese caso la fila ya va bloqueada).
// Hora actual en Mexico (HH:MM, 24 h). Mexico es UTC-6 todo el ano.
function horaMexicoAhora() {
  return new Date(Date.now() - 6 * 3600 * 1000).toISOString().slice(11, 16)
}

async function motivoNoApartable(cx, salon, fecha, hoy) {
  if (!salon || !salon.active) return 'Ese salón no existe o está dado de baja.'
  if (diasEntre(hoy, fecha) < ANTICIPACION_MINIMA_DIAS) {
    if (ANTICIPACION_MINIMA_DIAS === 0) return 'La fecha del evento no puede ser anterior a hoy.'
    return ANTICIPACION_MINIMA_DIAS === 1
      ? 'Un salón se aparta desde mañana: la fecha no puede ser hoy ni anterior.'
      : 'Un salón se aparta con al menos ' + ANTICIPACION_MINIMA_DIAS + ' días de anticipación.'
  }
  const [eventos] = await cx.query("SELECT id FROM events WHERE space_id = ? AND event_date = ? AND status <> 'cancelado'", [salon.id, fecha])
  if (eventos.length > 0) return 'Ese salón ya está apartado para esa fecha.'
  return ''
}

// Brincolines que se pueden elegir ese dia: activos, que se puedan ofrecer (utils/brincolines.js)
// y sin reserva en la agenda unica.
async function brincolinesLibres(cx, fecha, hoy, idSalon) {
  const regla = reglaOfrecer(fecha, hoy)
  const [filas] = await cx.query(
    `SELECT b.id, b.name, b.measures, b.motors, b.image, b.status,
            ${SQL_VIENE_DE_OTRA} AS viene_de_otra
       FROM bouncers b
      WHERE b.active = 1 AND ${regla.sql}
        AND ${SQL_PERMITIDO}
        AND NOT EXISTS (SELECT 1 FROM bouncer_bookings bk
                         WHERE bk.bouncer_id = b.id AND bk.booking_date = ?)
      ORDER BY b.name`,
    [diaAnterior(fecha), ...regla.params, idSalon, fecha]
  )
  // 'aviso': regresa de otra renta y podria no estar verificado ni limpio (el cajero avisa al cliente)
  return filas.map((b) => ({ ...b, aviso: sinVerificar(fecha, hoy, b) ? AVISO_SIN_VERIFICAR : '' }))
}

// Platillos que se pueden pedir para el evento: el MISMO menu de comida rapida, con el precio
// que se vende HOY (si hay una oferta vigente, el precio de la oferta). Solo platillo y cantidad:
// los alimentos de un evento no llevan ingredientes quitados ni toppings.
async function menuEvento(cx, hoy) {
  const [filas] = await cx.query(
    `SELECT p.id, p.name, c.name AS categoria,
            COALESCE((SELECT MIN(ofe.special_price) FROM offers ofe
                       WHERE ofe.product_id = p.id AND ofe.active = 1
                         AND ? BETWEEN ofe.start_date AND ofe.end_date), p.price) AS precio
       FROM products p
       JOIN categories c ON c.id = p.category_id
      WHERE p.active = 1 AND c.active = 1
        AND (p.available_from IS NULL OR p.available_from <= ?)
        AND (p.available_until IS NULL OR p.available_until >= ?)
      ORDER BY c.name, p.name`,
    [hoy, hoy, hoy]
  )
  return filas.map((f) => ({ id: f.id, name: f.name, categoria: f.categoria, precio: Number(f.precio) }))
}

// Agrupa el menu por categoria para pintarlo: [{ nombre, platillos: [...] }]
function agruparPorCategoria(menu) {
  const grupos = new Map()
  menu.forEach((p) => {
    if (!grupos.has(p.categoria)) grupos.set(p.categoria, [])
    grupos.get(p.categoria).push(p)
  })
  return [...grupos.entries()].map(([nombre, platillos]) => ({ nombre, platillos }))
}

// Montos del evento, TODO en centavos. 'comidaCentavos' es 0 hasta que se agreguen los
// alimentos (HU-29): el 50% se calcula sobre el TOTAL con comida.
//   anticipo = la mitad del total, redondeada hacia ARRIBA al centavo (el saldo nunca sobra)
// La garantia sale del salon (spaces.deposit_amount), que la define el administrador en el inventario.
function calcularMontos(rentaCentavos, comidaCentavos, garantiaCentavos) {
  const total = rentaCentavos + comidaCentavos
  return { renta: rentaCentavos, comida: comidaCentavos, total, anticipo: Math.ceil(total / 2), garantia: garantiaCentavos }
}

// Datos del formulario con valores por defecto, para volver a pintarlo si hay errores
function datosVacios(fecha) {
  return {
    fecha, nombre: '', telefono: '', calle: '', numero: '', colonia: '', ciudad: '', cp: '', referencias: '',
    brincolines: [], alimentos: 'no', hora: '', notas: '', cantidades: {},
    pago: 'anticipo', metodo: 'efectivo', recibido: '', folio: ''
  }
}

async function pintarFormulario(res, { salon, fecha, datos, errores, estado = 200 }) {
  const hoy = hoyMexico()
  const libres = await brincolinesLibres(db, fecha, hoy, salon.id)
  const categorias = agruparPorCategoria(await menuEvento(db, hoy))
  const dias = diasEntre(hoy, fecha)
  const m = calcularMontos(aCentavos(salon.price), 0, aCentavos(salon.deposit_amount))
  return res.status(estado).render('renta-espacio-form', {
    salon,
    datos,
    errores,
    libres,
    categorias,
    fechaTexto: etiquetaLarga(fecha),
    soloCompleto: dias < DIAS_PARA_ANTICIPO, // muy cerca del evento: no se permite el 50%
    dias,
    montos: {
      renta: m.renta / 100, comida: m.comida / 100, total: m.total / 100,
      anticipo: m.anticipo / 100, garantia: m.garantia / 100
    }
  })
}

// GET /caja/espacios/:id/apartar?fecha=AAAA-MM-DD
// Formulario del apartado. Llega desde la tarjeta "Libre" de la disponibilidad, con la fecha elegida.
exports.mostrarApartar = async (req, res) => {
  const hoy = hoyMexico()
  const [filas] = await db.query('SELECT * FROM spaces WHERE id = ?', [Number(req.params.id)])
  const salon = filas[0]
  const fecha = leerFecha(req.query.fecha)

  // Sin fecha valida no hay nada que apartar: se regresa a la disponibilidad
  if (!fecha) return res.redirect('/caja/espacios?error=' + encodeURIComponent('Elige primero la fecha del evento.'))

  let motivo = await motivoNoApartable(db, salon, fecha, hoy)
  if (!motivo) {
    const libres = await brincolinesLibres(db, fecha, hoy, salon.id)
    if (libres.length < salon.included_bouncers) {
      motivo = 'No hay brincolines libres suficientes para el paquete de ese salón en esa fecha.'
    }
  }
  if (motivo) return res.redirect('/caja/espacios?fecha=' + fecha + '&error=' + encodeURIComponent(motivo))

  return pintarFormulario(res, { salon, fecha, datos: datosVacios(fecha), errores: [] })
}

// POST /caja/espacios/:id/apartar
// Registra el apartado: responsable + evento + brincolines en la agenda + cobro (anticipo o pago
// completo, y garantia). TODO se guarda en una sola transaccion: o queda completo o no queda nada.
exports.apartar = async (req, res) => {
  const hoy = hoyMexico()
  const idSalon = Number(req.params.id)
  const [filas] = await db.query('SELECT * FROM spaces WHERE id = ?', [idSalon])
  const salon = filas[0]
  if (!salon) return res.redirect('/caja/espacios?error=' + encodeURIComponent('Ese salón no existe.'))

  const body = req.body
  const errores = []

  // ---- 1. Validar lo que capturo el cajero ----
  let fecha = leerFecha(body.fecha)
  if (!fecha) {
    errores.push('La fecha del evento no es válida. Vuelve a elegirla en la disponibilidad.')
    fecha = sumarDias(hoy, ANTICIPACION_MINIMA_DIAS)
  }
  const nombre = String(body.nombre || '').trim()
  // Telefono: se aceptan espacios, guiones y parentesis (se quitan); puede ser extranjero (empezar con +)
  const telefono = String(body.telefono || '').replace(/[\s\-()]/g, '')
  // Domicilio por campos; en la BD se guarda como un solo texto (customers.address)
  const calle = String(body.calle || '').trim()
  const numero = String(body.numero || '').trim()
  const colonia = String(body.colonia || '').trim()
  const ciudad = String(body.ciudad || '').trim()
  const cp = String(body.cp || '').trim()
  const referencias = String(body.referencias || '').trim()

  if (!nombre) errores.push('Escribe el nombre del responsable del evento.')
  else if (nombre.length > 100) errores.push('El nombre no puede pasar de 100 caracteres.')
  // Sin minimo de digitos (hay numeros de otros paises). El unico tope es la columna de la BD (20 caracteres)
  if (!/^\+?\d+$/.test(telefono)) errores.push('Escribe un teléfono válido: solo números (puede empezar con +).')
  else if (telefono.length > 20) errores.push('El teléfono es demasiado largo (máximo 20 caracteres sin espacios ni guiones).')
  if (!calle) errores.push('Escribe la calle del domicilio del responsable.')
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

  // Brincolines elegidos: llegan como un id (uno solo marcado) o como una lista. Deben ser
  // EXACTAMENTE los que incluye el salon y no repetirse.
  const elegidos = [...new Set([].concat(body.brincolines || []).map(Number))].filter((n) => Number.isInteger(n) && n > 0)
  if (elegidos.length !== salon.included_bouncers) {
    errores.push('Elige ' + salon.included_bouncers + ' ' + (salon.included_bouncers === 1 ? 'brincolín' : 'brincolines') + ' de los disponibles.')
  }

  // Alimentos (HU-29): opcionales. Con alimentos hace falta UNA hora de entrega (cualquier hora: la decide
  // el dueño) y al menos un platillo. Los precios salen de la BD, el navegador solo manda cantidades.
  const conAlimentos = body.alimentos === 'si'
  const horaTexto = String(body.hora || '').trim()
  // Los campos se llaman cantidad_<id> (planos). Con cantidad[<id>] el parser de Express (qs) arma un
  // ARREGLO cuando los ids son chicos y los ids se pierden.
  // Nota general para cocina (ej. "las hamburguesas van sin jalapeños"): opcional, solo con alimentos
  const notas = conAlimentos ? String(body.notas || '').trim() : ''
  if (notas.length > 200) errores.push('La nota de los alimentos no puede pasar de 200 caracteres.')
  const cantidades = {} // lo capturado, para volver a pintar el formulario
  Object.keys(body).forEach((nombreCampo) => {
    const m = /^cantidad_(\d+)$/.exec(nombreCampo)
    if (m) cantidades[m[1]] = String(body[nombreCampo] == null ? '' : body[nombreCampo]).trim()
  })

  const partidas = []
  let comidaCentavos = 0
  let entrega = null // fecha y hora de entrega en UTC, como las guarda la BD
  if (conAlimentos) {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(horaTexto)) {
      errores.push('Captura la hora de entrega de los alimentos.')
    } else if (fecha === hoy && horaTexto <= horaMexicoAhora()) {
      errores.push('El evento es hoy: la hora de entrega de los alimentos debe ser posterior a la hora actual.')
    } else {
      // Mexico es UTC-6 todo el ano (sin horario de verano): la hora local se pasa a UTC
      entrega = new Date(fecha + 'T' + horaTexto + ':00-06:00').toISOString().slice(0, 19).replace('T', ' ')
    }

    const menu = await menuEvento(db, hoy)
    const porId = new Map(menu.map((p) => [p.id, p]))
    let cantidadInvalida = false
    Object.entries(cantidades).forEach(([id, texto]) => {
      if (texto === '' || /^0+$/.test(texto)) return // sin cantidad = no se pidio
      if (!/^\d{1,3}$/.test(texto) || !porId.has(Number(id))) { cantidadInvalida = true; return }
      partidas.push({ producto: porId.get(Number(id)), cantidad: Number(texto) })
    })
    if (cantidadInvalida) errores.push('Revisa las cantidades: deben ser números enteros de 1 a 999 de platillos del menú.')
    else if (partidas.length === 0) errores.push('Elige al menos un platillo, o marca "Sin alimentos".')
    comidaCentavos = partidas.reduce((suma, p) => suma + p.cantidad * aCentavos(p.producto.precio), 0)
  }

  // Forma de apartar. Con poca anticipacion el 50% no se permite: se valida AQUI, no en el navegador.
  const dias = diasEntre(hoy, fecha)
  const pago = body.pago === 'completo' ? 'completo' : 'anticipo'
  if (pago === 'anticipo' && dias < DIAS_PARA_ANTICIPO) {
    errores.push(dias === 0 ? 'El evento es hoy: debe pagarse completo.' : 'Faltan ' + dias + ' día(s) para el evento: debe pagarse completo.')
  }

  // El precio sale de la BASE DE DATOS, nunca del formulario (el navegador no manda montos)
  const montos = calcularMontos(aCentavos(salon.price), comidaCentavos, aCentavos(salon.deposit_amount))
  const pagoCentavos = pago === 'completo' ? montos.total : montos.anticipo
  const ahoraCentavos = pagoCentavos + montos.garantia // lo que se cobra en este momento

  // ---- 2. Validar el pago (igual que en brincolines) ----
  const metodo = body.metodo
  let recibidoCentavos = null
  let folio = null
  if (!METODOS.includes(metodo)) {
    errores.push('Elige la forma de pago.')
  } else if (metodo === 'efectivo') {
    const recibido = String(body.recibido || '').trim()
    recibidoCentavos = /^\d+(\.\d{1,2})?$/.test(recibido) ? aCentavos(recibido) : NaN
    if (!Number.isFinite(recibidoCentavos) || recibidoCentavos < ahoraCentavos) {
      errores.push('El efectivo recibido no cubre el total (' + formatoDinero.format(ahoraCentavos / 100) + ').')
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
    brincolines: elegidos.map(String), alimentos: conAlimentos ? 'si' : 'no', hora: horaTexto, notas, cantidades, pago,
    metodo: METODOS.includes(metodo) ? metodo : 'efectivo',
    recibido: String(body.recibido || ''), folio: String(body.folio || '')
  }
  if (errores.length > 0) return pintarFormulario(res, { salon, fecha, datos, errores, estado: 400 })

  // ---- 3. Guardar todo en una transaccion ----
  const cx = await db.getConnection()
  let idEvento
  try {
    await cx.beginTransaction()

    // Sin caja abierta no se cobra. FOR UPDATE: si se hace el corte en otra pestana, espera.
    const sesionId = await sesionAbierta(cx, req.user.id, true)
    if (!sesionId) {
      await cx.rollback()
      return pintarFormulario(res, {
        salon, fecha, datos, estado: 409,
        errores: ['Primero abre tu caja en "Mi caja" para poder cobrar.']
      })
    }

    // Se bloquea la fila del salon: si dos cajeros lo apartan al mismo tiempo, el segundo espera
    // aqui y, al entrar, ya ve que esta apartado. (La BD ademas lo impide con el UNIQUE de events.)
    const [bloqueado] = await cx.query('SELECT * FROM spaces WHERE id = ? FOR UPDATE', [idSalon])
    const motivo = await motivoNoApartable(cx, bloqueado[0], fecha, hoy)
    if (motivo) {
      await cx.rollback()
      return pintarFormulario(res, { salon, fecha, datos, errores: [motivo], estado: 409 })
    }
    // Si el administrador cambio el precio o la garantia mientras se llenaba el formulario, los
    // montos mostrados ya no valen: se vuelve a pintar con los nuevos para que el cajero los confirme.
    if (aCentavos(bloqueado[0].price) !== aCentavos(salon.price) ||
        aCentavos(bloqueado[0].deposit_amount) !== aCentavos(salon.deposit_amount)) {
      await cx.rollback()
      return pintarFormulario(res, {
        salon: bloqueado[0], fecha, datos, estado: 409,
        errores: ['El precio o la garantía del salón cambió mientras llenabas el formulario. Revisa los montos y vuelve a intentarlo.']
      })
    }

    // Se bloquean los brincolines elegidos (siempre en orden de id, para que dos cajeros no se
    // esperen el uno al otro) y se comprueba que SIGAN libres ese dia y que el salon los permita.
    // Un salon sin brincolines incluidos (elegidos vacio) se salta esta revision: "IN ()" no es SQL valido.
    if (elegidos.length > 0) {
      const regla = reglaOfrecer(fecha, hoy)
      const [brincolines] = await cx.query(
        `SELECT b.id FROM bouncers b
          WHERE b.id IN (?) AND b.active = 1 AND ${regla.sql} AND ${SQL_PERMITIDO}
          ORDER BY b.id FOR UPDATE`,
        [elegidos, ...regla.params, salon.id]
      )
      const [ocupados] = await cx.query(
        'SELECT bouncer_id FROM bouncer_bookings WHERE booking_date = ? AND bouncer_id IN (?)',
        [fecha, elegidos]
      )
      if (brincolines.length !== elegidos.length || ocupados.length > 0) {
        await cx.rollback()
        return pintarFormulario(res, {
          salon, fecha, datos, estado: 409,
          errores: ['Alguno de los brincolines elegidos ya no está disponible para esa fecha. Elige otros.']
        })
      }
    }

    // El responsable NO es un catalogo: se guarda su registro con este evento
    const [responsable] = await cx.query(
      'INSERT INTO customers (name, phone, address) VALUES (?, ?, ?)',
      [nombre, telefono, domicilio]
    )
    // space_price = precio de HOY (si manana sube, este evento conserva el que se cobro)
    const [evento] = await cx.query(
      `INSERT INTO events (space_id, customer_id, event_date, space_price, deposit_amount, created_by)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [idSalon, responsable.insertId, fecha, montos.renta / 100, montos.garantia / 100, req.user.id]
    )
    idEvento = evento.insertId

    // Apartar el dia de cada brincolin en la agenda unica
    for (const idBrincolin of elegidos) {
      await cx.query(
        'INSERT INTO bouncer_bookings (bouncer_id, booking_date, event_id) VALUES (?, ?, ?)',
        [idBrincolin, fecha, idEvento]
      )
    }

    // Alimentos del evento: UNA comanda tipo 'evento' con su hora de entrega. Nace 'pendiente' y la
    // cocina la atiende. No lleva pago propio: se cobra dentro del anticipo / pago del evento.
    if (partidas.length > 0) {
      const [comanda] = await cx.query(
        "INSERT INTO orders (type, event_id, deliver_at, notes, cashier_id) VALUES ('evento', ?, ?, ?, ?)",
        [idEvento, entrega, notas || null, req.user.id]
      )
      for (const partida of partidas) {
        // unit_price guarda el precio de HOY: si manana cambia el platillo, este evento no cambia
        await cx.query(
          'INSERT INTO order_items (order_id, product_id, quantity, unit_price) VALUES (?, ?, ?, ?)',
          [comanda.insertId, partida.producto.id, partida.cantidad, partida.producto.precio]
        )
      }
    }

    // Dos cobros: el anticipo (o pago completo) y la garantia. Asi el corte los separa y, al
    // recibir el salon, la garantia se puede devolver sola.
    await cx.query(
      `INSERT INTO payments (cash_session_id, kind, concept, method, amount, received_amount, reference, event_id)
       VALUES (?, 'cobro', ?, ?, ?, ?, ?, ?)`,
      [sesionId, pago === 'completo' ? 'pago_total_evento' : 'anticipo_evento', metodo,
       pagoCentavos / 100, recibidoCentavos === null ? null : pagoCentavos / 100, folio, idEvento]
    )
    // Con garantia en $0 no hay cobro que registrar (payments no admite montos de $0)
    if (montos.garantia > 0) {
      await cx.query(
        `INSERT INTO payments (cash_session_id, kind, concept, method, amount, received_amount, reference, event_id)
         VALUES (?, 'cobro', 'garantia', ?, ?, ?, ?, ?)`,
        [sesionId, metodo, montos.garantia / 100, recibidoCentavos === null ? null : montos.garantia / 100, folio, idEvento]
      )
    }

    await cx.commit()
  } catch (error) {
    await cx.rollback()
    console.error(error)
    // Si otra persona lo aparto justo antes, el UNIQUE de la BD avisa con ER_DUP_ENTRY
    const choque = error.code === 'ER_DUP_ENTRY'
    return pintarFormulario(res, {
      salon, fecha, datos, estado: choque ? 409 : 500,
      errores: [choque ? 'Ese salón o alguno de los brincolines ya está apartado para esa fecha.'
                       : 'Error del servidor. El apartado no se registró; intenta de nuevo.']
    })
  } finally {
    cx.release()
  }

  const cambio = recibidoCentavos === null ? 0 : (recibidoCentavos - ahoraCentavos) / 100
  return res.redirect('/caja/espacios/eventos/' + idEvento + '?ok=creado&cambio=' + cambio)
}


// ===================== RESUMEN DEL EVENTO =====================

// Datos completos de un evento (para la pantalla de resumen y, despues, para el contrato)
async function cargarEvento(id) {
  const [filas] = await db.query(
    `SELECT e.id, e.status, e.event_date, DATE_FORMAT(e.event_date, '%Y-%m-%d') AS fecha,
            e.space_price, e.deposit_amount, e.created_at,
            e.delivered_at, e.received_at, e.clean_ok, e.deposit_result,
            s.name AS salon, s.capacity, s.furniture,
            c.name AS responsable, c.phone AS telefono, c.address AS domicilio,
            u.name AS cajero, ue.name AS entrego, ur.name AS recibio
       FROM events e
       JOIN spaces s    ON s.id = e.space_id
       JOIN customers c ON c.id = e.customer_id
       JOIN users u     ON u.id = e.created_by
       LEFT JOIN users ue ON ue.id = e.delivered_by
       LEFT JOIN users ur ON ur.id = e.received_by
      WHERE e.id = ?`,
    [id]
  )
  if (filas.length === 0) return null

  const [brincolines] = await db.query(
    `SELECT b.name, b.measures, b.motors
       FROM bouncer_bookings bk JOIN bouncers b ON b.id = bk.bouncer_id
      WHERE bk.event_id = ? ORDER BY b.name`,
    [id]
  )
  const [pagos] = await db.query(
    `SELECT concept, method, amount, reference, created_at
       FROM payments WHERE event_id = ? AND kind = 'cobro' ORDER BY id`,
    [id]
  )
  // Alimentos del evento (HU-29): partidas de las comandas tipo 'evento' no canceladas
  const [partidas] = await db.query(
    `SELECT o.deliver_at, oi.quantity, oi.unit_price, p.name
       FROM orders o
       JOIN order_items oi ON oi.order_id = o.id
       JOIN products p ON p.id = oi.product_id
      WHERE o.event_id = ? AND o.status <> 'cancelada'
      ORDER BY o.id, oi.id`,
    [id]
  )
  const [[comida]] = await db.query(
    `SELECT COALESCE(SUM(oi.quantity * oi.unit_price), 0) AS total
       FROM orders o JOIN order_items oi ON oi.order_id = o.id
      WHERE o.event_id = ? AND o.status <> 'cancelada'`,
    [id]
  )
  const entrega = partidas.length > 0 && partidas[0].deliver_at ? formatoHora.format(partidas[0].deliver_at) : ''

  // ---- Sprint 7 ----
  // Cuentas netas del evento (ya descuentan lo devuelto si se cancelaron alimentos)
  const cuentas = await cuentasEvento(db, id)
  // HU-32: dano del salon (solo existe si no quedo limpio y sin danos) y excedente cobrado
  const [danos] = await db.query('SELECT description, cost FROM event_damages WHERE event_id = ?', [id])
  // HU-32: solicitud de devolucion de la garantia (la mas reciente)
  const [solGarantia] = await db.query(
    `SELECT status, review_comment FROM approval_requests
      WHERE event_id = ? AND type = 'devolucion_garantia_evento' ORDER BY id DESC LIMIT 1`,
    [id]
  )
  // HU-33: pedido de alimentos del evento (una sola comanda tipo 'evento') y su ultima solicitud de cancelacion
  const [pedidos] = await db.query(
    "SELECT id, status, deliver_at, notes FROM orders WHERE event_id = ? AND type = 'evento' ORDER BY id LIMIT 1",
    [id]
  )
  let solAlimentos = []
  if (pedidos.length > 0) {
    ;[solAlimentos] = await db.query(
      `SELECT status, reason, review_comment FROM approval_requests
        WHERE order_id = ? AND type = 'cancelacion_alimentos_evento' ORDER BY id DESC LIMIT 1`,
      [pedidos[0].id]
    )
  }

  // Punto 11: ultima solicitud de cancelar el EVENTO completo (la aprueba o rechaza el administrador)
  const [solCancelacion] = await db.query(
    `SELECT status, reason, review_comment FROM approval_requests
      WHERE event_id = ? AND type = 'cancelacion_evento' ORDER BY id DESC LIMIT 1`,
    [id]
  )

  return {
    ...filas[0], brincolines, pagos, comida: Number(comida.total), partidas, entrega,
    solicitudCancelacion: solCancelacion[0] || null,
    cuentas,
    dano: danos[0] || null,
    solicitudGarantia: solGarantia[0] || null,
    pedido: pedidos[0] || null,
    solicitudAlimentos: solAlimentos[0] || null
  }
}

// Montos del evento en centavos, tomados de las cuentas NETAS (utils/eventos.js).
// Total = salon + alimentos no cancelados. Pagado = anticipo / saldo / pago completo menos lo que se
// devolvio por alimentos cancelados. La garantia NO cuenta: se devuelve o se retiene al recibir el salon.
// 'saldo' puede ser negativo solo mientras se aprueba una devolucion (se pago de mas).
function montosEvento(evento) {
  const c = evento.cuentas
  return { renta: c.renta, comida: c.comida, total: c.total, pagado: c.pagado, garantia: c.garantiaCobrada, saldo: c.saldo }
}

// Como va la garantia del salon, para mostrarla en el resumen
function estadoGarantia(evento, m) {
  if (m.garantia === 0) return { texto: 'Sin garantía cobrada', clase: 'secondary', detalle: '' }
  if (evento.status !== 'finalizado') return { texto: 'En resguardo hasta recibir el salón', clase: 'secondary', detalle: '' }
  if (Number(evento.clean_ok) === 0) return { texto: 'Retenida por daños o falta de limpieza', clase: 'danger', detalle: '' }
  const sol = evento.solicitudGarantia
  if (!sol) return { texto: 'En resguardo', clase: 'secondary', detalle: '' }
  if (sol.status === 'pendiente') return { texto: 'Devolución pendiente de aprobación del administrador', clase: 'warning', detalle: '' }
  if (sol.status === 'aprobada') return { texto: 'Devuelta', clase: 'success', detalle: '' }
  return { texto: 'Retenida: el administrador no aprobó la devolución', clase: 'danger', detalle: sol.review_comment || '' }
}

// GET /caja/espacios/eventos/:id
// Resumen del evento: que se pago, que falta, la garantia y, desde el sprint 7, el cierre del
// evento (entregar y recibir el salon, HU-32) y la cancelacion de alimentos (HU-33).
exports.verEvento = async (req, res) => {
  const evento = await cargarEvento(Number(req.params.id))
  if (!evento) {
    return res.status(404).render('error', { titulo: 'Evento no encontrado', mensaje: 'Ese evento no existe.' })
  }

  const hoy = hoyMexico()
  const m = montosEvento(evento)
  const cambio = Number(req.query.cambio)

  // ---- HU-32: que se puede hacer con el salon ahora ----
  // Entregar: solo el dia del evento, con el evento apartado y el saldo liquidado.
  let motivoNoEntregar = ''
  if (evento.status === 'apartado') {
    if (evento.fecha > hoy) motivoNoEntregar = 'El salón solo se entrega el día del evento.'
    else if (evento.fecha < hoy) motivoNoEntregar = 'La fecha del evento ya pasó: el salón no se puede entregar.'
    else if (m.saldo > 0) motivoNoEntregar = 'Hay saldo pendiente: debe liquidarse antes de entregar el salón.'
  }
  const garantiaCent = m.garantia
  const dano = evento.dano
    ? {
        descripcion: evento.dano.description,
        costo: Number(evento.dano.cost),
        excedente: Math.max(0, aCentavos(evento.dano.cost) - garantiaCent) / 100
      }
    : null

  // ---- HU-33: cancelacion de alimentos ----
  const pedido = evento.pedido
  const solAl = evento.solicitudAlimentos
  const solCan = evento.solicitudCancelacion
  const alimentos = {
    hay: Boolean(pedido),
    estadoPedido: pedido ? pedido.status : null,
    solicitud: solAl ? { estado: solAl.status, motivo: solAl.reason, comentario: solAl.review_comment } : null,
    // Solo mientras el evento siga apartado, cocina no haya empezado y no haya otra solicitud pendiente
    puedeSolicitar: Boolean(evento.status === 'apartado' && pedido && pedido.status === 'pendiente' &&
                            !(solAl && solAl.status === 'pendiente')),
    // Menos de 24 h para la entrega: se puede pedir, pero va marcada "fuera de plazo" y decide el administrador
    limiteHoras: PLAZO_CANCELAR_HORAS,
    fueraPlazo: Boolean(pedido && fueraDePlazo(pedido.deliver_at))
  }

  res.render('renta-espacio-listo', {
    evento,
    estadoEvento: ESTADOS_EVENTO[evento.status],
    fechaTexto: etiquetaLarga(evento.fecha),
    limiteSaldo: m.saldo > 0 ? etiquetaLarga(sumarDias(evento.fecha, -DIAS_SALDO)) : '',
    montos: {
      renta: m.renta / 100,
      comida: m.comida / 100,
      total: m.total / 100,
      pagado: m.pagado / 100,
      saldo: Math.max(0, m.saldo) / 100,
      garantia: m.garantia / 100
    },
    metodo: evento.pagos[0] ? evento.pagos[0].method : '',
    folio: evento.pagos[0] ? evento.pagos[0].reference : null,
    cambio: (req.query.ok === 'creado' || req.query.ok === 'saldo') && Number.isFinite(cambio) ? cambio : 0,
    recienCreado: req.query.ok === 'creado',
    saldoPagado: req.query.ok === 'saldo',
    // HU-30: el saldo se paga mientras el evento siga apartado, tenga saldo y no haya vencido el plazo
    pagoSaldo: evento.pagos.find((p) => p.concept === 'saldo_evento') || null,
    vencido: m.saldo > 0 && hoy > sumarDias(evento.fecha, -DIAS_SALDO),
    puedePagarSaldo: evento.status === 'apartado' && m.saldo > 0 && hoy <= sumarDias(evento.fecha, -DIAS_SALDO),
    // HU-32: entrega y recepcion del salon
    cierre: {
      puedeEntregar: evento.status === 'apartado' && motivoNoEntregar === '',
      motivoNoEntregar,
      puedeRecibir: evento.status === 'en_curso',
      entregado: evento.delivered_at ? formatoFechaHora.format(evento.delivered_at) : '',
      entrego: evento.entrego || '',
      recibido: evento.received_at ? formatoFechaHora.format(evento.received_at) : '',
      recibio: evento.recibio || '',
      limpio: evento.clean_ok === null ? null : Number(evento.clean_ok) === 1,
      dano,
      garantia: estadoGarantia(evento, m)
    },
    alimentos,
    notasAlimentos: evento.pedido && evento.pedido.notes ? evento.pedido.notes : '',
    // Punto 11: cancelar el evento completo. Solo mientras siga apartado (no entregado) y sin otra solicitud pendiente
    cancelacion: {
      puedeSolicitar: evento.status === 'apartado' && !(solCan && solCan.status === 'pendiente'),
      pendiente: Boolean(solCan && solCan.status === 'pendiente'),
      rechazada: solCan && solCan.status === 'rechazada' ? { comentario: solCan.review_comment } : null,
      motivo: solCan ? solCan.reason : '',
      comentario: solCan ? solCan.review_comment : ''
    },
    mensajeOk: MENSAJES_OK_EVENTO[req.query.ok] || '',
    mensajeError: ERRORES_SALDO[req.query.error] || ''
  })
}


// ===================== SALDO PENDIENTE DEL EVENTO (HU-30) =====================

// Avisos de exito del resumen del evento (los manda cierreEventosController al redirigir)
const MENSAJES_OK_EVENTO = {
  entregado: 'Salón entregado: el evento está en curso',
  recibido: 'Salón recibido: el evento quedó finalizado',
  solicitud: 'Solicitud enviada: el administrador la revisará',
  cancelacion: 'Solicitud de cancelación enviada: el evento sigue vigente hasta que el administrador la apruebe'
}

// Avisos de error del resumen del evento (HU-30 saldo, HU-32 entrega y recepcion, HU-33 alimentos)
const ERRORES_SALDO = {
  noApartado: 'Ese evento ya no está apartado.',
  noEsHoy: 'El salón solo se entrega el día del evento.',
  conSaldo: 'Hay saldo pendiente: debe liquidarse antes de entregar el salón.',
  sinPresente: 'Confirma que el responsable del evento está presente.',
  noEnCurso: 'Ese evento no está en curso: el salón no se ha entregado o ya se recibió.',
  limpieza: 'Indica si el salón quedó limpio y sin daños.',
  danoDescripcion: 'Describe lo que no quedó limpio o el daño (máximo 255 caracteres).',
  danoCosto: 'Escribe el costo del daño (solo números, hasta 2 decimales; puede ser 0).',
  sinCajaDano: 'Para cobrar el excedente del daño abre primero tu caja en "Mi caja".',
  motivo: 'Escribe el motivo de la cancelación (máximo 255 caracteres).',
  pedidoNoPendiente: 'Ya no se puede cancelar: cocina ya empezó el pedido de alimentos o ya no existe.',
  yaSolicitada: 'Ese pedido ya tiene una solicitud de cancelación pendiente.',
  metodo: 'Elige la forma de pago.',
  sinCaja: 'Primero abre tu caja en "Mi caja" para poder cobrar.',
  noExiste: 'Ese evento ya no está apartado.',
  liquidado: 'Ese evento ya no tiene saldo pendiente.',
  vencido: 'Ya pasó la fecha límite para pagar el saldo: el pago ya no se puede registrar.',
  efectivo: 'El efectivo recibido no cubre el saldo.',
  folio: 'Captura el folio del pago (máximo 50 caracteres).'
}

// Eventos APARTADOS con su saldo calculado (nada del saldo se guarda: se deduce, 3FN):
//   total = precio del salon + alimentos no cancelados;  saldo = total - lo pagado (anticipo / saldo / pago total,
//   MENOS lo devuelto de esos conceptos si se cancelaron alimentos: ver utils/eventos.js).
// La garantia no cuenta: se devuelve o se retiene al recibir el salon.
// Devuelve solo los que tienen saldo > 0, con su fecha limite (DIAS_SALDO antes del evento) y su estado.
// Con 'id' devuelve unicamente ese evento (si tiene saldo). 'cx' puede ser el pool o una transaccion.
async function eventosConSaldo(cx, hoy, id = null) {
  const [filas] = await cx.query(
    `SELECT e.id, DATE_FORMAT(e.event_date, '%Y-%m-%d') AS fecha, e.space_price,
            s.name AS salon, c.name AS responsable, c.phone AS telefono,
            COALESCE((SELECT SUM(oi.quantity * oi.unit_price)
                        FROM orders o JOIN order_items oi ON oi.order_id = o.id
                       WHERE o.event_id = e.id AND o.status <> 'cancelada'), 0) AS comida,
            COALESCE((SELECT SUM(CASE p.kind WHEN 'cobro' THEN p.amount ELSE -p.amount END)
                        FROM payments p
                       WHERE p.event_id = e.id AND p.concept IN (?)), 0) AS pagado
       FROM events e
       JOIN spaces s    ON s.id = e.space_id
       JOIN customers c ON c.id = e.customer_id
      WHERE e.status = 'apartado' ${id ? 'AND e.id = ?' : ''}
      ORDER BY e.event_date, e.id`,
    id ? [CONCEPTOS_PAGO, id] : [CONCEPTOS_PAGO]
  )
  return filas
    .map((f) => {
      const total = aCentavos(f.space_price) + aCentavos(f.comida)
      const pagado = aCentavos(f.pagado)
      const limite = sumarDias(f.fecha, -DIAS_SALDO)
      const dias = diasEntre(hoy, limite)
      const vencido = dias < 0
      return {
        id: f.id, salon: f.salon, responsable: f.responsable, telefono: f.telefono,
        fecha: f.fecha, limite, vencido,
        saldoCent: total - pagado, totalCent: total, pagadoCent: pagado,
        estado: vencido ? 'Vencido' : dias === 0 ? 'Vence hoy' : 'Faltan ' + dias + ' día' + (dias === 1 ? '' : 's'),
        clase: vencido ? 'danger' : dias === 0 ? 'warning' : 'secondary'
      }
    })
    .filter((e) => e.saldoCent > 0)
    .sort((a, b) => (a.limite < b.limite ? -1 : a.limite > b.limite ? 1 : a.id - b.id))
}

// GET /caja/espacios/saldos
// Lista de eventos con saldo pendiente, los de plazo mas cercano (o vencido) primero.
exports.saldos = async (req, res) => {
  const hoy = hoyMexico()
  const eventos = await eventosConSaldo(db, hoy)
  res.render('saldos', {
    eventos: eventos.map((e) => ({
      id: e.id, salon: e.salon, responsable: e.responsable, telefono: e.telefono,
      fecha: etiquetaCorta(e.fecha), limite: etiquetaCorta(e.limite),
      total: formatoDinero.format(e.totalCent / 100),
      pagado: formatoDinero.format(e.pagadoCent / 100),
      saldo: formatoDinero.format(e.saldoCent / 100),
      estado: e.estado, clase: e.clase, vencido: e.vencido
    })),
    vencidos: eventos.filter((e) => e.vencido).length
  })
}

// '2026-12-05' -> '05/12/2026'
function etiquetaCorta(texto) {
  const [anio, mes, dia] = texto.split('-')
  return dia + '/' + mes + '/' + anio
}

// POST /caja/espacios/eventos/:id/saldo     (llega: metodo, recibido o folio)
// Registra el pago del saldo: UN solo cobro por el saldo completo (concepto 'saldo_evento') en la
// caja abierta del cajero. Reglas: el evento sigue apartado, tiene saldo y no ha vencido el plazo.
// El saldo se recalcula DENTRO de la transaccion (con el evento bloqueado) para que dos cajeros
// no cobren el mismo saldo dos veces. Nada se guarda si algo falla.
exports.pagarSaldo = async (req, res) => {
  const id = Number(req.params.id)
  const volver = (codigo) => res.redirect('/caja/espacios/eventos/' + id + '?error=' + codigo)
  const hoy = hoyMexico()
  const metodo = req.body.metodo
  if (!METODOS.includes(metodo)) return volver('metodo')

  const cx = await db.getConnection()
  try {
    await cx.beginTransaction()

    const sesionId = await sesionAbierta(cx, req.user.id, true)
    if (!sesionId) {
      await cx.rollback()
      return volver('sinCaja')
    }
    const [bloqueado] = await cx.query("SELECT id FROM events WHERE id = ? AND status = 'apartado' FOR UPDATE", [id])
    if (bloqueado.length === 0) {
      await cx.rollback()
      return volver('noExiste')
    }
    const [evento] = await eventosConSaldo(cx, hoy, id)
    if (!evento) {
      await cx.rollback()
      return volver('liquidado')
    }
    if (evento.vencido) {
      await cx.rollback()
      return volver('vencido')
    }

    let recibidoCentavos = null
    let folio = null
    if (metodo === 'efectivo') {
      const recibido = String(req.body.recibido || '').trim()
      recibidoCentavos = /^\d+(\.\d{1,2})?$/.test(recibido) ? aCentavos(recibido) : NaN
      if (!Number.isFinite(recibidoCentavos) || recibidoCentavos < evento.saldoCent || recibidoCentavos > 99999999) {
        await cx.rollback()
        return volver('efectivo')
      }
    } else {
      folio = String(req.body.folio || '').trim()
      if (!folio || folio.length > 50) {
        await cx.rollback()
        return volver('folio')
      }
    }

    await cx.query(
      `INSERT INTO payments (cash_session_id, kind, concept, method, amount, received_amount, reference, event_id)
       VALUES (?, 'cobro', 'saldo_evento', ?, ?, ?, ?, ?)`,
      [sesionId, metodo, evento.saldoCent / 100, recibidoCentavos === null ? null : evento.saldoCent / 100, folio, id]
    )
    await cx.commit()

    const cambio = recibidoCentavos === null ? 0 : (recibidoCentavos - evento.saldoCent) / 100
    return res.redirect('/caja/espacios/eventos/' + id + '?ok=saldo&cambio=' + cambio)
  } catch (error) {
    await cx.rollback()
    throw error
  } finally {
    cx.release()
  }
}


// ===================== CONTRATO DE RENTA DE SALON EN PDF (HU-31) =====================

// Clausulas del contrato. Es una PLANTILLA FIJA: solo cambia en los datos del responsable, el
// salon, la fecha, los alimentos y los montos. Para cambiar el texto legal se edita aqui.
function clausulas(evento, m, limiteSaldo) {
  const dinero = (centavos) => formatoDinero.format(centavos / 100)
  const lista = [
    ['PRIMERA. Objeto.', 'El ARRENDADOR renta al ARRENDATARIO el salón descrito en este contrato, con el mobiliario indicado y los brincolines incluidos que se señalan, para un solo evento en la fecha indicada y dentro del horario de 10:00 am a 10:00 pm de ese mismo día.'],
    ['SEGUNDA. Entrega y recepción.', 'El salón se entrega a partir de las 10:00 am y debe devolverse a más tardar a las 10:00 pm del mismo día. El responsable del evento debe estar presente tanto en la entrega como en la recepción del salón.']
  ]
  if (m.saldo > 0) {
    lista.push(['TERCERA. Pago.', 'El ARRENDATARIO cubre en este acto ' + dinero(m.pagado) + ' del total del evento y una cuota de garantía de ' + dinero(m.garantia) + '. El saldo de ' + dinero(m.saldo) + ' debe liquidarse a más tardar el ' + limiteSaldo + ', un día antes del evento. El saldo no puede liquidarse el día del evento ni después de esa fecha. Si no se liquida a más tardar en la fecha indicada, el evento se da por cancelado por causa del ARRENDATARIO, la fecha queda liberada y las cantidades pagadas hasta ese momento no se devuelven, salvo que el ARRENDADOR autorice lo contrario.'])
  } else {
    lista.push(['TERCERA. Pago.', 'El ARRENDATARIO cubre en este acto el pago completo del evento y una cuota de garantía de ' + dinero(m.garantia) + ', por la forma de pago indicada.'])
  }
  if (evento.partidas.length > 0) {
    lista.push(['CUARTA. Alimentos.', 'Los alimentos indicados en este contrato se entregan en el salón a la hora señalada y están incluidos en el total del evento.'])
  }
  lista.push(
    ['Uso y cuidado.', 'El ARRENDATARIO es responsable del salón, del mobiliario y de los brincolines desde su entrega hasta su recepción, se obliga a darles un uso adecuado y a no exceder la capacidad de ' + evento.capacity + ' personas.'],
    ['Menores de edad.', 'No puede haber niños o menores de edad en el salón sin la supervisión de un adulto. El ARRENDATARIO, como responsable del evento, debe permanecer presente durante todo el evento y es responsable de los menores que asistan.'],
    ['Garantía.', 'Al recibir el salón, el personal del ARRENDADOR verifica su estado en presencia del responsable del evento. Si se entrega limpio y sin daños, la cuota de garantía se devuelve al ARRENDATARIO, previa aprobación del administrador, por el mismo medio de pago con que se cobró. Si se entrega sucio o presenta daños, la cuota de garantía se retiene y, si el costo del daño es mayor a la cuota, el ARRENDATARIO paga la diferencia.'],
    ['Cancelaciones y fallas del equipo.', 'El pago del evento no es reembolsable por decisión del ARRENDATARIO; cualquier cancelación o cambio de fecha queda sujeto a la autorización del ARRENDADOR, quien decide si procede y la cantidad que se devuelve, por el mismo medio de pago. Si el salón no puede entregarse el día del evento, o un brincolín incluido falla ese día, por causa atribuible al ARRENDADOR, este reprogramará el evento, reemplazará el brincolín por otro disponible o devolverá al ARRENDATARIO la parte pagada que corresponda, incluida la cuota de garantía, por el mismo medio de pago. Los alimentos pueden cancelarse hasta 24 horas antes de la hora de entrega, siempre que la cocina no haya iniciado su preparación y previa aprobación del administrador; se devolverá únicamente el excedente de lo pagado, por el mismo medio de pago. Pasado ese plazo la cancelación no es un derecho del ARRENDATARIO y solo procede como excepción autorizada por el administrador.']
  )
  // Se numeran en orden, sea cual sea el numero de clausulas (la de alimentos es opcional)
  const ordinales = ['PRIMERA', 'SEGUNDA', 'TERCERA', 'CUARTA', 'QUINTA', 'SEXTA', 'SÉPTIMA', 'OCTAVA']
  return lista.map(([encabezado, texto], i) => [ordinales[i] + '. ' + encabezado.replace(/^[A-ZÉ]+\.\s*/, ''), texto])
}

// GET /caja/espacios/eventos/:id/contrato.pdf
exports.contrato = async (req, res) => {
  // pdfkit se carga aqui para que, si no estuviera instalado, solo falle el PDF (igual que el de brincolines)
  let PDFDocument
  try {
    PDFDocument = require('pdfkit')
  } catch (error) {
    return res.status(500).render('error', {
      titulo: 'Falta instalar pdfkit',
      mensaje: 'Para generar contratos ejecuta: docker exec -it pudding_app npm install pdfkit'
    })
  }

  const evento = await cargarEvento(Number(req.params.id))
  if (!evento) {
    return res.status(404).render('error', { titulo: 'Contrato no encontrado', mensaje: 'Ese evento no existe.' })
  }
  if (evento.status === 'cancelado') {
    return res.status(409).render('error', { titulo: 'Evento cancelado', mensaje: 'Ese evento fue cancelado: ya no tiene contrato.' })
  }

  const folio = String(evento.id).padStart(6, '0')
  const doc = new PDFDocument({
    size: 'LETTER',
    margins: { top: 50, bottom: 50, left: 55, right: 55 },
    info: { Title: 'Contrato de renta de salón ' + folio + ' - Events and Snacks Pudding' }
  })
  res.setHeader('Content-Type', 'application/pdf')
  res.setHeader('Content-Disposition', 'inline; filename="contrato-evento-' + evento.id + '.pdf"')
  doc.pipe(res)
  dibujarContrato(doc, evento, folio)
  doc.end()
}

function dibujarContrato(doc, evento, folio) {
  const M = doc.page.margins.left
  const ancho = doc.page.width - M * 2
  const dinero = (centavos) => formatoDinero.format(centavos / 100)
  const metodos = { efectivo: 'Efectivo', transferencia: 'Transferencia', tarjeta: 'Tarjeta' }
  const metodo = evento.pagos[0] ? metodos[evento.pagos[0].method] : ''
  const m = montosEvento(evento)
  const limiteSaldo = etiquetaLarga(sumarDias(evento.fecha, -DIAS_SALDO))
  const fechaContrato = new Intl.DateTimeFormat('es-MX', {
    dateStyle: 'long', timeStyle: 'short', timeZone: 'America/Mexico_City'
  }).format(evento.created_at)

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
  doc.font('Helvetica-Bold').fontSize(12).text('CONTRATO DE RENTA DE SALÓN', { width: ancho, align: 'center' })
  doc.moveDown(0.3)
  doc.font('Helvetica').fontSize(9.5).text('Folio ' + folio + '  ·  ' + fechaContrato, { width: ancho, align: 'center' })

  titulo('PARTES')
  dato('ARRENDADOR', 'Events and Snacks Pudding (atendió: ' + evento.cajero + ')')
  dato('ARRENDATARIO (responsable del evento)', evento.responsable)
  dato('Teléfono', evento.telefono)
  dato('Domicilio', evento.domicilio)

  titulo('SERVICIO')
  dato('Salón', evento.salon + ' (capacidad: ' + evento.capacity + ' personas)')
  dato('Mobiliario incluido', evento.furniture)
  dato('Fecha del evento', etiquetaLarga(evento.fecha))
  dato('Horario', 'de 10:00 am a 10:00 pm')
  dato('Brincolines incluidos', evento.brincolines.length > 0 ? evento.brincolines.map((b) => b.name).join(', ') : 'Ninguno')

  if (evento.partidas.length > 0) {
    titulo('ALIMENTOS')
    evento.partidas.forEach((a) => {
      dato(a.quantity + ' × ' + a.name, formatoDinero.format(a.quantity * Number(a.unit_price)))
    })
    if (evento.entrega) dato('Hora de entrega', evento.entrega)
  }

  titulo('PAGO')
  dato('Renta del salón', dinero(m.renta))
  if (m.comida > 0) dato('Alimentos', dinero(m.comida))
  dato('Total del evento', dinero(m.total))
  dato('Pagado', dinero(m.pagado))
  dato('Saldo pendiente', dinero(m.saldo) + (m.saldo > 0 ? ' (a pagar a más tardar el ' + limiteSaldo + ')' : ''))
  dato('Cuota de garantía', dinero(m.garantia))
  dato('Forma de pago', metodo)

  titulo('CLÁUSULAS')
  doc.font('Helvetica').fontSize(9)
  clausulas(evento, m, limiteSaldo).forEach(([encabezado, texto]) => {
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
  doc.text(evento.responsable, M + mitad + 20, y + 17, { width: mitad - 30, align: 'center' })
}