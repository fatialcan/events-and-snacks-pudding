// Pantalla de INICIO.
//   administrador -> DASHBOARD: dinero (ventas del dia y de la semana), cajas abiertas, pendientes
//                    por atender y la agenda de brincolines y salones.
//   demas roles   -> la vista muestra el saludo y las tarjetas de acceso de siempre (no hace consultas).
//
// El dinero se consulta SOLO aqui, y solo si el usuario es administrador: la vista nunca recibe montos
// de otros roles.
const conexion = require('../database/db')
const { aCentavos } = require('../utils/caja')
const { hoyMexico, sumarDias, etiquetaFecha } = require('../utils/fechas')
const { tieneRol } = require('../middlewares/authorization')

const db = conexion.promise()

// La BD guarda UTC y Mexico es UTC-6 todo el año: mismo criterio que listarCortes (utils/caja.js)
const diaMexico = (columna) => `DATE(CONVERT_TZ(${columna}, '+00:00', '-06:00'))`

const AREAS = ['comida_rapida', 'brincolines', 'espacios']
const NOMBRE_AREA = { comida_rapida: 'Comida rápida', brincolines: 'Brincolines', espacios: 'Espacios' }

// Misma proteccion que cajaController: si el Node del contenedor no trae zonas horarias, no se cae
const formatoFecha = (() => {
  try {
    return new Intl.DateTimeFormat('es-MX', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Mexico_City' })
  } catch (error) {
    return new Intl.DateTimeFormat('es-MX', { dateStyle: 'short', timeStyle: 'short' })
  }
})()
const formatoDinero = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' })
const dinero = (centavos) => formatoDinero.format(centavos / 100)


// ---------- Bloques de datos (cada uno es una funcion pequeña e independiente) ----------

// Brincolines: entregas de hoy, rentas de los proximos 7 dias, disponibles y las siguientes 5 rentas
async function operacionBrincolines(hoy) {
  const en7 = sumarDias(hoy, 7)
  const [[n]] = await db.query(
    `SELECT
       (SELECT COUNT(*) FROM bouncer_rentals r JOIN bouncer_bookings bk ON bk.rental_id = r.id
         WHERE r.status = 'agendada' AND bk.booking_date = ?) AS hoy,
       (SELECT COUNT(*) FROM bouncer_rentals r JOIN bouncer_bookings bk ON bk.rental_id = r.id
         WHERE r.status = 'agendada' AND bk.booking_date > ? AND bk.booking_date <= ?) AS proximas,
       (SELECT COUNT(*) FROM bouncers WHERE active = 1 AND status = 'disponible') AS disponibles`,
    [hoy, hoy, en7]
  )
  const [lista] = await db.query(
    `SELECT r.id, DATE_FORMAT(bk.booking_date, '%Y-%m-%d') AS fecha, b.name AS brincolin, c.name AS cliente
       FROM bouncer_rentals r
       JOIN bouncer_bookings bk ON bk.rental_id = r.id
       JOIN bouncers b ON b.id = bk.bouncer_id
       JOIN customers c ON c.id = r.customer_id
      WHERE r.status = 'agendada' AND bk.booking_date >= ?
      ORDER BY bk.booking_date, r.id
      LIMIT 5`,
    [hoy]
  )
  return {
    hoy: Number(n.hoy), proximas: Number(n.proximas), disponibles: Number(n.disponibles),
    lista: lista.map((f) => ({ id: f.id, fecha: etiquetaFecha(f.fecha), esHoy: f.fecha === hoy, brincolin: f.brincolin, cliente: f.cliente }))
  }
}

// Salones: eventos de hoy, de los proximos 7 dias y los siguientes 5 eventos
async function operacionEspacios(hoy) {
  const en7 = sumarDias(hoy, 7)
  const [[n]] = await db.query(
    `SELECT
       (SELECT COUNT(*) FROM events WHERE status IN ('apartado','en_curso') AND event_date = ?) AS hoy,
       (SELECT COUNT(*) FROM events WHERE status = 'apartado' AND event_date > ? AND event_date <= ?) AS proximos`,
    [hoy, hoy, en7]
  )
  const [lista] = await db.query(
    `SELECT e.id, DATE_FORMAT(e.event_date, '%Y-%m-%d') AS fecha, e.status, s.name AS salon, c.name AS responsable
       FROM events e
       JOIN spaces s ON s.id = e.space_id
       JOIN customers c ON c.id = e.customer_id
      WHERE e.status IN ('apartado','en_curso') AND e.event_date >= ?
      ORDER BY e.event_date, e.id
      LIMIT 5`,
    [hoy]
  )
  return {
    hoy: Number(n.hoy), proximos: Number(n.proximos),
    lista: lista.map((f) => ({
      id: f.id, fecha: etiquetaFecha(f.fecha), esHoy: f.fecha === hoy,
      salon: f.salon, responsable: f.responsable, enCurso: f.status === 'en_curso'
    }))
  }
}

// SOLO ADMINISTRADOR. Ventas netas (cobros - devoluciones) por dia y por area, ultimos 7 dias.
// El area no es columna de payments: se deduce de cual columna esta llena (igual que detalleCorte).
async function ventasSemana(hoy) {
  const desde = sumarDias(hoy, -6)
  const [filas] = await db.query(
    `SELECT DATE_FORMAT(${diaMexico('p.created_at')}, '%Y-%m-%d') AS dia,
            CASE WHEN p.order_id IS NOT NULL THEN 'comida_rapida'
                 WHEN p.rental_id IS NOT NULL THEN 'brincolines'
                 ELSE 'espacios' END AS area,
            SUM(CASE p.kind WHEN 'cobro' THEN p.amount ELSE -p.amount END) AS total
       FROM payments p
      WHERE ${diaMexico('p.created_at')} >= ?
      GROUP BY dia, area`,
    [desde]
  )
  // 7 dias fijos aunque algun dia no tenga ventas (si no, la grafica "salta" fechas)
  const dias = []
  for (let i = 6; i >= 0; i--) dias.push(sumarDias(hoy, -i))
  const porArea = {}
  AREAS.forEach((a) => { porArea[a] = dias.map(() => 0) })
  filas.forEach((f) => {
    const i = dias.indexOf(f.dia)
    if (i >= 0) porArea[f.area][i] += aCentavos(f.total) / 100   // en pesos solo para la grafica
  })
  const hoyPorArea = {}
  let totalHoy = 0
  AREAS.forEach((a) => {
    const centavos = Math.round(porArea[a][dias.length - 1] * 100)
    hoyPorArea[a] = { nombre: NOMBRE_AREA[a], texto: dinero(centavos) }
    totalHoy += centavos
  })
  return {
    totalHoy: dinero(totalHoy),
    hoyPorArea,
    grafica: {
      etiquetas: dias.map((d) => etiquetaFecha(d)),
      series: AREAS.map((a) => ({ area: a, nombre: NOMBRE_AREA[a], datos: porArea[a] }))
    }
  }
}

// SOLO ADMINISTRADOR. Cajas abiertas ahora y todo lo que espera una decision suya
// (cancelaciones, garantias por devolver, daños por decidir y brincolines en reparacion).
async function estadoAdmin() {
  const [cajas] = await db.query(
    `SELECT u.name AS cajero, cs.opened_at
       FROM cash_sessions cs JOIN users u ON u.id = cs.user_id
      WHERE cs.closed_at IS NULL
      ORDER BY cs.opened_at`
  )
  // Un solo viaje a la BD: cada columna es un conteo (mismos criterios que las pantallas a las que llevan)
  const [[n]] = await db.query(
    `SELECT
       (SELECT COUNT(*) FROM approval_requests WHERE status = 'pendiente'
          AND type IN ('cancelacion_comanda', 'cancelacion_alimentos_evento')) AS solicitudes,
       (SELECT COUNT(*) FROM approval_requests WHERE status = 'pendiente'
          AND type IN ('cancelacion_renta', 'cancelacion_evento')) AS cancelaciones,
       (SELECT COUNT(*) FROM approval_requests WHERE status = 'pendiente'
          AND type = 'devolucion_garantia') AS garantiasBr,
       (SELECT COUNT(*) FROM approval_requests WHERE status = 'pendiente'
          AND type = 'devolucion_garantia_evento') AS garantiasSalon,
       (SELECT COUNT(*) FROM rental_damages rd JOIN bouncer_rentals r ON r.id = rd.rental_id
         WHERE rd.origin IS NULL AND r.status = 'en_verificacion') AS danos,
       (SELECT COUNT(*) FROM bouncers WHERE status = 'danado' AND active = 1) AS reparacion,
       (SELECT COUNT(*) FROM bouncers WHERE status = 'danado' AND active = 1
           AND repair_notified_at IS NOT NULL) AS reparados`
  )
  return {
    cajasAbiertas: cajas.map((c) => ({ cajero: c.cajero, desde: formatoFecha.format(c.opened_at) })),
    solicitudes: Number(n.solicitudes),
    cancelaciones: Number(n.cancelaciones),
    garantiasBr: Number(n.garantiasBr),
    garantiasSalon: Number(n.garantiasSalon),
    danos: Number(n.danos),
    reparacion: Number(n.reparacion),
    reparados: Number(n.reparados)   // los que Limpieza ya aviso que quedaron reparados
  }
}


// ---------- GET / ----------
exports.mostrar = async (req, res) => {
  // Cajero, cocinero, mesero y limpieza: sin consultas, la vista pinta sus tarjetas de acceso
  if (!tieneRol(req.user, 'administrador')) {
    return res.render('index', { titulo: 'Inicio', esAdmin: false })
  }

  const hoy = hoyMexico()
  // Las consultas independientes corren en paralelo (Promise.all) para que la pantalla no se alente
  const [brincolines, espacios, ventas, admin] = await Promise.all([
    operacionBrincolines(hoy),
    operacionEspacios(hoy),
    ventasSemana(hoy),
    estadoAdmin()
  ])

  res.render('index', {
    titulo: 'Inicio',
    esAdmin: true,
    hoyTexto: etiquetaFecha(hoy, true),
    cuentas: res.locals.cuentas || {},   // las burbujas del menu: ya vienen calculadas, no se repite la consulta
    brincolines, espacios, ventas, admin
  })
}