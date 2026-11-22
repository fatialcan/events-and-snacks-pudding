const conexion = require('../database/db')
const { leerMonto, resumenSesion } = require('../utils/caja')
const { leerFecha, hoyMexico, PERIODOS, rangoPeriodo, textoPeriodo } = require('../utils/fechas')

// Version con promesas del pool, igual que en los demas controladores
const db = conexion.promise()

const formatoDinero = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' })
const dinero = (centavos) => formatoDinero.format(centavos / 100)

const formatoFecha = (() => {
  try {
    return new Intl.DateTimeFormat('es-MX', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Mexico_City' })
  } catch (error) {
    return new Intl.DateTimeFormat('es-MX', { dateStyle: 'short', timeStyle: 'short' })
  }
})()

// Mensajes que llegan por la URL (?ok=... / ?error=...): en la URL solo viaja un codigo corto
const MENSAJES_OK = {
  entrada: 'Entrada registrada',
  salida: 'Salida registrada'
}
const MENSAJES_ERROR = {
  tipoInvalido: 'Elige si es una entrada o una salida.',
  cajaInvalida: 'Elige la caja del cajero.',
  cajaCerrada: 'Esa caja ya fue cerrada. Elige otra.',
  montoInvalido: 'El monto debe ser mayor a $0 y tener máximo 2 decimales.',
  sinMotivo: 'Escribe el motivo del movimiento.',
  motivoLargo: 'El motivo no puede pasar de 255 caracteres.',
  saldoInsuficiente: 'No hay suficiente efectivo en esa caja para esa salida.'
}


// ===================== ENTRADAS Y SALIDAS DEL ADMINISTRADOR (HU-07) =====================

// GET /movimientos?cajero=&periodo=hoy|ayer|semana_pasada|especifico&desde=&hasta=
// Solo el administrador registra entradas y salidas, y las registra sobre la caja ABIERTA de un
// cajero. Arriba ve cada caja abierta con su efectivo (el cajero no lo ve) y el formulario.
// Abajo esta el HISTORIAL de movimientos, filtrable por cajero y por dia (por defecto: hoy),
// incluyendo los de cajas que ya se cerraron.
exports.mostrar = async (req, res) => {
  const q = req.query
  const hoy = hoyMexico()
  const cajeroId = Number.isInteger(Number(q.cajero)) && Number(q.cajero) > 0 ? Number(q.cajero) : null

  // Mismo filtro que Cortes de caja. Al entrar (sin elegir nada) se muestran los de HOY
  const periodo = PERIODOS.includes(q.periodo) ? q.periodo : 'hoy'
  let desde = null
  let hasta = null
  let mensajeFiltro = ''
  if (periodo === 'especifico') {
    desde = leerFecha(q.desde) // null = vacia, false = no valida, o 'AAAA-MM-DD'
    hasta = leerFecha(q.hasta)
    if (desde === false || hasta === false) {
      mensajeFiltro = 'Alguna de las fechas no es válida, se ignoraron las fechas.'
      desde = null
      hasta = null
    } else if (desde && hasta && desde > hasta) {
      mensajeFiltro = 'La fecha "desde" es posterior a la fecha "hasta".'
      desde = null
      hasta = null
    }
  } else {
    ;({ desde, hasta } = rangoPeriodo(periodo, hoy))
  }

  // ---- Cajas abiertas (para el formulario) ----
  const [cajas] = await db.query(
    `SELECT cs.id, cs.opened_at, u.name AS cajero
       FROM cash_sessions cs
       JOIN users u ON u.id = cs.user_id
      WHERE cs.closed_at IS NULL
      ORDER BY u.name, cs.id`
  )
  const cajasAbiertas = []
  for (const c of cajas) {
    const r = await resumenSesion(db, c.id)
    cajasAbiertas.push({
      id: c.id,
      cajero: c.cajero,
      abierta: formatoFecha.format(c.opened_at),
      efectivo: dinero(r.saldo)
    })
  }

  // ---- Historial: movimientos de cualquier caja (abierta o cerrada) en el periodo ----
  // La BD guarda UTC y el negocio esta en Mexico (UTC-6): se convierte antes de comparar el dia.
  const dia = "DATE(CONVERT_TZ(m.created_at, '+00:00', '-06:00'))"
  const condiciones = []
  const params = []
  if (cajeroId) { condiciones.push('cs.user_id = ?'); params.push(cajeroId) }
  if (desde) { condiciones.push(`${dia} >= ?`); params.push(desde) }
  if (hasta) { condiciones.push(`${dia} <= ?`); params.push(hasta) }

  const [movimientos] = await db.query(
    `SELECT m.type, m.amount, m.reason, m.created_at, u.name AS cajero, a.name AS registro
       FROM cash_movements m
       JOIN cash_sessions cs ON cs.id = m.cash_session_id
       JOIN users u ON u.id = cs.user_id
       LEFT JOIN users a ON a.id = m.created_by
      ${condiciones.length ? 'WHERE ' + condiciones.join(' AND ') : ''}
      ORDER BY m.id DESC
      LIMIT 200`,
    params
  )

  // Cajeros que ya han abierto alguna caja (para el filtro)
  const [cajeros] = await db.query(
    `SELECT DISTINCT u.id, u.name
       FROM users u JOIN cash_sessions cs ON cs.user_id = u.id
      ORDER BY u.name`
  )

  res.render('movimientos', {
    cajasAbiertas,
    cajeros,
    filtros: { cajero: cajeroId, periodo, desde: desde || '', hasta: hasta || '' },
    textoPeriodo: textoPeriodo(desde, hasta),
    movimientos: movimientos.map((m) => ({
      tipo: m.type,
      monto: dinero(Math.round(Number(m.amount) * 100)),
      motivo: m.reason,
      cajero: m.cajero,
      registro: m.registro || '—',
      hora: formatoFecha.format(m.created_at)
    })),
    mensajeOk: MENSAJES_OK[req.query.ok] || '',
    mensajeError: MENSAJES_ERROR[req.query.error] || mensajeFiltro
  })
}

// POST /movimientos   { caja, tipo, monto, motivo }
// Entrada = dinero que se mete a la caja (ej. cobro de un daño). Salida = dinero que se saca
// (ej. compra de hielo). El motivo es obligatorio: asi el corte explica cada peso.
// created_by guarda QUE ADMINISTRADOR lo registro (trazabilidad): ya no es el dueño de la caja.
exports.registrar = async (req, res) => {
  const body = req.body || {}
  const sesionId = Number(body.caja)
  const tipo = body.tipo
  const centavos = leerMonto(body.monto)
  const motivo = String(body.motivo || '').trim()

  if (!Number.isInteger(sesionId) || sesionId <= 0) return res.redirect('/movimientos?error=cajaInvalida')
  if (!['entrada', 'salida'].includes(tipo)) return res.redirect('/movimientos?error=tipoInvalido')
  if (centavos === null) return res.redirect('/movimientos?error=montoInvalido')
  if (!motivo) return res.redirect('/movimientos?error=sinMotivo')
  if (motivo.length > 255) return res.redirect('/movimientos?error=motivoLargo')

  const cx = await db.getConnection()
  try {
    await cx.beginTransaction()

    // Se bloquea la sesion (FOR UPDATE): si el cajero esta cobrando o haciendo su corte al mismo
    // tiempo, las operaciones se ordenan en lugar de pisarse. Debe seguir ABIERTA.
    const [filas] = await cx.query(
      'SELECT id FROM cash_sessions WHERE id = ? AND closed_at IS NULL FOR UPDATE',
      [sesionId]
    )
    if (filas.length === 0) {
      await cx.rollback()
      return res.redirect('/movimientos?error=cajaCerrada')
    }

    // No se puede sacar mas efectivo del que hay: el saldo nunca debe quedar negativo.
    if (tipo === 'salida') {
      const r = await resumenSesion(cx, sesionId)
      if (centavos > r.saldo) {
        await cx.rollback()
        return res.redirect('/movimientos?error=saldoInsuficiente')
      }
    }

    await cx.query(
      'INSERT INTO cash_movements (cash_session_id, type, amount, reason, created_by) VALUES (?, ?, ?, ?, ?)',
      [sesionId, tipo, centavos / 100, motivo, req.user.id]
    )
    await cx.commit()
    return res.redirect('/movimientos?ok=' + tipo)
  } catch (error) {
    await cx.rollback()
    throw error
  } finally {
    cx.release()
  }
}