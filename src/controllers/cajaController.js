const conexion = require('../database/db')
const { leerMonto, sesionAbierta, resumenSesion, ventasPorMetodo } = require('../utils/caja')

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
  abierta: 'Caja abierta. Ya puedes cobrar.',
  entrada: 'Entrada registrada',
  salida: 'Salida registrada'
}
const MENSAJES_ERROR = {
  sinCaja: 'Primero abre tu caja indicando tu fondo inicial.',
  yaAbierta: 'Ya tienes una caja abierta.',
  fondoInvalido: 'El fondo inicial debe ser un monto válido (0 o más, máximo 2 decimales).',
  tipoInvalido: 'Elige si es una entrada o una salida.',
  montoInvalido: 'El monto debe ser mayor a $0 y tener máximo 2 decimales.',
  sinMotivo: 'Escribe el motivo del movimiento.',
  motivoLargo: 'El motivo no puede pasar de 255 caracteres.',
  saldoInsuficiente: 'No hay suficiente efectivo en caja para esa salida.'
}


// ===================== PANTALLA "MI CAJA" =====================

// GET /caja
// Si el cajero NO tiene caja abierta: muestra el formulario para abrirla (fondo inicial).
// Si SI tiene: muestra el efectivo en caja, el desglose, el formulario de entradas/salidas
// y los movimientos de su sesion.
exports.mostrar = async (req, res) => {
  const mensajes = {
    mensajeOk: MENSAJES_OK[req.query.ok] || '',
    mensajeError: MENSAJES_ERROR[req.query.error] || ''
  }

  const sesionId = await sesionAbierta(db, req.user.id)
  if (!sesionId) return res.render('caja', { sesion: null, ...mensajes })

  const [[sesion]] = await db.query('SELECT opened_at FROM cash_sessions WHERE id = ?', [sesionId])
  const r = await resumenSesion(db, sesionId)
  const ventas = await ventasPorMetodo(db, sesionId)

  const [movimientos] = await db.query(
    `SELECT type, amount, reason, created_at
       FROM cash_movements
      WHERE cash_session_id = ?
      ORDER BY id DESC`,
    [sesionId]
  )

  res.render('caja', {
    sesion: { abierta: formatoFecha.format(sesion.opened_at) },
    resumen: {
      saldo: dinero(r.saldo),
      fondo: dinero(r.fondo),
      cobros: dinero(r.cobros),
      devoluciones: dinero(r.devoluciones),
      entradas: dinero(r.entradas),
      salidas: dinero(r.salidas),
      tarjeta: dinero(ventas.tarjeta),
      transferencia: dinero(ventas.transferencia)
    },
    movimientos: movimientos.map((m) => ({
      tipo: m.type,
      monto: dinero(Math.round(Number(m.amount) * 100)),
      motivo: m.reason,
      hora: formatoFecha.format(m.created_at)
    })),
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


// ===================== ENTRADAS Y SALIDAS  =====================

// POST /caja/movimientos   { tipo, monto, motivo }
// Entrada = dinero que se mete a la caja (ej. cobro de un daño). Salida = dinero que se saca
// (ej. compra de hielo). El motivo es obligatorio: asi el corte explica cada peso.
exports.registrarMovimiento = async (req, res) => {
  const body = req.body || {}
  const tipo = body.tipo
  const centavos = leerMonto(body.monto)
  const motivo = String(body.motivo || '').trim()

  if (!['entrada', 'salida'].includes(tipo)) return res.redirect('/caja?error=tipoInvalido')
  if (centavos === null) return res.redirect('/caja?error=montoInvalido')
  if (!motivo) return res.redirect('/caja?error=sinMotivo')
  if (motivo.length > 255) return res.redirect('/caja?error=motivoLargo')

  const cx = await db.getConnection()
  try {
    await cx.beginTransaction()

    // Se bloquea la sesion (FOR UPDATE): si en otra pestaña se esta cobrando o haciendo el
    // corte al mismo tiempo, las operaciones se ordenan en lugar de pisarse.
    const sesionId = await sesionAbierta(cx, req.user.id, true)
    if (!sesionId) {
      await cx.rollback()
      return res.redirect('/caja?error=sinCaja')
    }

    // No se puede sacar mas efectivo del que hay: el saldo nunca debe quedar negativo.
    if (tipo === 'salida') {
      const r = await resumenSesion(cx, sesionId)
      if (centavos > r.saldo) {
        await cx.rollback()
        return res.redirect('/caja?error=saldoInsuficiente')
      }
    }

    await cx.query(
      'INSERT INTO cash_movements (cash_session_id, type, amount, reason) VALUES (?, ?, ?, ?)',
      [sesionId, tipo, centavos / 100, motivo]
    )
    await cx.commit()
    return res.redirect('/caja?ok=' + tipo)
  } catch (error) {
    await cx.rollback()
    throw error
  } finally {
    cx.release()
  }
}