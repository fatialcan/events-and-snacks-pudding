const conexion = require('../database/db')
const { aCentavos, leerMonto, sesionAbierta } = require('../utils/caja')
const { leerFecha } = require('../utils/fechas')

// Version con promesas del pool, igual que en los demas controladores
const db = conexion.promise()

const formatoDinero = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' })
const dinero = (centavos) => formatoDinero.format(centavos / 100)

// Misma proteccion que en los otros controladores: si el Node del contenedor no trae datos
// de zonas horarias, se usa la hora del servidor en lugar de tumbar el sistema.
const formatoFecha = (() => {
  try {
    return new Intl.DateTimeFormat('es-MX', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Mexico_City' })
  } catch (error) {
    return new Intl.DateTimeFormat('es-MX', { dateStyle: 'short', timeStyle: 'short' })
  }
})()

// Mensajes que llegan por la URL (?ok=... / ?error=...). En la URL solo viaja un codigo corto;
// el texto vive aqui, asi nadie puede escribir un mensaje cualquiera en la direccion.
const MENSAJES_OK = {
  abierta: 'Caja abierta. Ya puedes cobrar.'
}
const MENSAJES_ERROR = {
  sinCaja: 'Primero abre tu caja indicando tu fondo inicial.',
  yaAbierta: 'Ya tienes una caja abierta.',
  fondoInvalido: 'El fondo inicial debe ser un monto válido (0 o más, máximo 2 decimales).'
}


// ===================== PANTALLA "MI CAJA" =====================

// GET /caja
// Si el cajero NO tiene caja abierta: muestra el formulario para abrirla (fondo inicial).
// Si SI tiene: solo muestra desde cuando esta abierta, su fondo inicial y el boton del corte.
// A PROPOSITO no muestra el efectivo acumulado, ni ventas, ni movimientos: el cajero cuenta
// su efectivo "a ciegas" y el resultado lo ve unicamente el administrador (Cortes de caja).
exports.mostrar = async (req, res) => {
  const mensajes = {
    mensajeOk: MENSAJES_OK[req.query.ok] || '',
    mensajeError: MENSAJES_ERROR[req.query.error] || ''
  }

  // Sus cortes ya cerrados (sin montos): llevan al resumen de cada corte. Filtro opcional por fecha
  // (?desde=&hasta=), contra el DIA DE CIERRE en hora de Mexico (la BD guarda UTC; Mexico es UTC-6 fijo).
  // Sin filtro se muestran los ultimos 10; con filtro, hasta 100.
  let desde = leerFecha(req.query.desde) // null = vacia, false = no valida, o 'AAAA-MM-DD'
  let hasta = leerFecha(req.query.hasta)
  if (desde === false || hasta === false || (desde && hasta && desde > hasta)) {
    mensajes.mensajeError = 'Revisa las fechas del filtro: alguna no es válida o "desde" es posterior a "hasta".'
    desde = null
    hasta = null
  }
  const diaCierre = "DATE(CONVERT_TZ(closed_at, '+00:00', '-06:00'))"
  const condiciones = ['user_id = ?', 'closed_at IS NOT NULL']
  const params = [req.user.id]
  if (desde) { condiciones.push(`${diaCierre} >= ?`); params.push(desde) }
  if (hasta) { condiciones.push(`${diaCierre} <= ?`); params.push(hasta) }
  const filtrado = Boolean(desde || hasta)

  const [cerradas] = await db.query(
    `SELECT id, opened_at, closed_at FROM cash_sessions
      WHERE ${condiciones.join(' AND ')}
      ORDER BY id DESC LIMIT ?`,
    [...params, filtrado ? 100 : 10]
  )
  const ultimosCortes = cerradas.map((c) => ({
    id: c.id,
    abierta: formatoFecha.format(c.opened_at),
    cerrada: formatoFecha.format(c.closed_at)
  }))
  const filtros = { desde: desde || '', hasta: hasta || '', activo: filtrado }
  
    const sesionId = await sesionAbierta(db, req.user.id)
  if (!sesionId) return res.render('caja', { sesion: null, ultimosCortes, filtros, ...mensajes })

  const [[sesion]] = await db.query('SELECT opened_at, opening_amount FROM cash_sessions WHERE id = ?', [sesionId])
  res.render('caja', {
    sesion: {
      abierta: formatoFecha.format(sesion.opened_at),
      fondo: dinero(aCentavos(sesion.opening_amount))
    },
    ultimosCortes,
    filtros,
    ...mensajes
  })
}


// ===================== ABRIR CAJA =====================

// POST /caja/abrir   { fondo }
// Crea la sesion de caja (cash_sessions). Mientras no se cierre con el corte, TODO lo que
// el cajero cobre o mueva queda ligado a esta sesion.
exports.abrir = async (req, res) => {
  // El fondo puede ser $0 (caja vacia): por eso permitirCero = true
  const centavos = leerMonto(req.body && req.body.fondo, true)
  if (centavos === null) return res.redirect('/caja?error=fondoInvalido')

  const cx = await db.getConnection()
  try {
    await cx.beginTransaction()

    // Si el cajero pulsa "Abrir caja" dos veces seguidas (o en dos pestañas), las dos peticiones
    // llegarian a la vez y las dos veran "no hay caja abierta". Se bloquea la fila de SU usuario
    // para que una espere a la otra: la segunda ya vera la caja abierta por la primera.
    await cx.query('SELECT id FROM users WHERE id = ? FOR UPDATE', [req.user.id])

    if (await sesionAbierta(cx, req.user.id)) {
      await cx.rollback()
      return res.redirect('/caja?error=yaAbierta')
    }

    await cx.query(
      'INSERT INTO cash_sessions (user_id, opening_amount) VALUES (?, ?)',
      [req.user.id, centavos / 100]
    )
    await cx.commit()
    return res.redirect('/caja?ok=abierta')
  } catch (error) {
    await cx.rollback()
    throw error
  } finally {
    cx.release()
  }
}