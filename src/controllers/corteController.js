const conexion = require('../database/db')
const { aCentavos, leerMonto, sesionAbierta, detalleCorte, listarDevoluciones, listarCancelaciones, listarCortes, AREAS, METODOS } = require('../utils/caja')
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

const MENSAJES_OK = {
  cerrada: 'Caja cerrada.'
}
const MENSAJES_ERROR = {
  sinCaja: 'No tienes una caja abierta.',
  contadoInvalido: 'Captura el efectivo contado (0 o más, máximo 2 decimales).'
}


// Arma TODO lo que necesita la vista corte.ejs para una sesion de caja (abierta o cerrada).
// Los calculos viven en utils/caja.js (en centavos); aqui solo se les da formato de pesos.
// Devuelve null si la sesion no existe.
async function armarCorte(sesionId) {
  const [[s]] = await db.query(
    `SELECT cs.id, cs.user_id, cs.opened_at, cs.closed_at, cs.counted_cash, u.name AS cajero
       FROM cash_sessions cs
       JOIN users u ON u.id = cs.user_id
      WHERE cs.id = ?`,
    [sesionId]
  )
  if (!s) return null

  const d = await detalleCorte(db, sesionId)
  const esperado = d.caja.saldo // efectivo que DEBERIA haber en el cajon

  const [movimientos] = await db.query(
    `SELECT m.type, m.amount, m.reason, m.created_at, a.name AS registro
       FROM cash_movements m
       LEFT JOIN users a ON a.id = m.created_by
      WHERE m.cash_session_id = ?
      ORDER BY m.id ASC`,
    [sesionId]
  )

  const devolucionesLista = await listarDevoluciones(db, sesionId)
  const cancelacionesLista = await listarCancelaciones(db, sesionId)

  const corte = {
    id: s.id,
    userId: s.user_id,
    cajero: s.cajero,
    abierta: formatoFecha.format(s.opened_at),
    cerrada: s.closed_at ? formatoFecha.format(s.closed_at) : null,
    // Solo hay efectivo contado cuando la caja ya se cerro
    contado: null,
    diferencia: null,
    estado: null
  }
  if (s.counted_cash !== null) {
    const contado = aCentavos(s.counted_cash)
    const diferencia = contado - esperado
    corte.contado = dinero(contado)
    corte.diferencia = dinero(Math.abs(diferencia))
    corte.estado = diferencia === 0 ? 'cuadra' : diferencia > 0 ? 'sobrante' : 'faltante'
  }

  return {
    corte,
    caja: {
      fondo: dinero(d.caja.fondo),
      cobros: dinero(d.caja.cobros),
      entradas: dinero(d.caja.entradas),
      salidas: dinero(d.caja.salidas),
      devoluciones: dinero(d.caja.devoluciones),
      esperado: dinero(esperado),
      // El mismo monto en centavos (numero): lo usa el aviso en vivo de la pantalla del corte
      esperadoCentavos: esperado
    },
    // Una fila por area (comida rapida, brincolines, espacios) con una columna por forma de pago
    areas: AREAS.map((area) => ({
      clave: area,
      ...Object.fromEntries(METODOS.map((m) => [m, dinero(d.cobros.areas[area][m])])),
      total: dinero(d.cobros.areas[area].total)
    })),
    totalesMetodo: {
      ...Object.fromEntries(METODOS.map((m) => [m, dinero(d.cobros.metodos[m])])),
      total: dinero(d.cobros.total)
    },
    devoluciones: { n: d.devoluciones.n, total: dinero(d.devoluciones.total) },
    cancelaciones: { n: d.cancelaciones.n, total: dinero(d.cancelaciones.total) },
        // Detalle: cual devolucion / cancelacion fue, de quien, por que y quien la autorizo
    devolucionesLista: devolucionesLista.map((x) => ({ ...x, hora: formatoFecha.format(x.hora), monto: dinero(x.monto) })),
    cancelacionesLista: cancelacionesLista.map((x) => ({ ...x, hora: x.hora ? formatoFecha.format(x.hora) : '—', monto: dinero(x.monto) })),
    movimientos: movimientos.map((m) => ({
      tipo: m.type,
      monto: dinero(aCentavos(m.amount)),
      motivo: m.reason,
      registro: m.registro || '—', // movimientos anteriores no guardaban quien los registro
      hora: formatoFecha.format(m.created_at)
    }))
  }
}


// ===================== CORTE A CIEGAS (HU-17) =====================

// GET /corte
// Pide el efectivo contado de la caja ABIERTA. Todavia no cierra nada.
// El CAJERO cierra a ciegas (recomendacion del profesor): no se le muestra el efectivo esperado,
// ni los cobros, ni la diferencia, y esos datos ni siquiera viajan a su navegador. El
// ADMINISTRADOR, si cierra su propia caja, si recibe el esperado y ve el aviso de cuadra,
// faltante o sobrante en la confirmacion. El resultado de cada cajero lo ve en Cortes de caja.
exports.previa = async (req, res) => {
  const sesionId = await sesionAbierta(db, req.user.id)
  if (!sesionId) return res.redirect('/caja?error=sinCaja')

  const [[sesion]] = await db.query('SELECT opened_at FROM cash_sessions WHERE id = ?', [sesionId])

  let esperado = null // null = a ciegas
  if (req.user.role === 'administrador') {
    const datos = await armarCorte(sesionId)
    esperado = datos.caja.esperadoCentavos
  }

  res.render('corte-cierre', {
    abierta: formatoFecha.format(sesion.opened_at),
    esperado,
    mensajeError: MENSAJES_ERROR[req.query.error] || ''
  })
}


// ===================== CERRAR CAJA = HACER EL CORTE (HU-17) =====================

// POST /corte   { contado }
// Guarda el efectivo contado y cierra la sesion (closed_at). Despues de esto la sesion ya no
// recibe cobros ni movimientos: sus numeros quedan CONGELADOS, por eso esperado y diferencia
// no se guardan, se calculan siempre igual.
exports.cerrar = async (req, res) => {
  // El efectivo contado SI puede ser $0 (permitirCero = true)
  const centavos = leerMonto(req.body && req.body.contado, true)
  if (centavos === null) return res.redirect('/corte?error=contadoInvalido')

  const cx = await db.getConnection()
  try {
    await cx.beginTransaction()

    // FOR UPDATE: si en otra pestaña se esta cobrando o registrando un movimiento, el corte
    // espera a que termine; y esas operaciones ya no encuentran la caja abierta despues.
    const sesionId = await sesionAbierta(cx, req.user.id, true)
    if (!sesionId) {
      await cx.rollback()
      return res.redirect('/caja?error=sinCaja')
    }

    await cx.query(
      'UPDATE cash_sessions SET closed_at = NOW(), counted_cash = ? WHERE id = ? AND closed_at IS NULL',
      [centavos / 100, sesionId]
    )
    await cx.commit()
    // Despues del corte se va al inicio; el numero del corte viaja para mostrar el aviso
    return res.redirect(req.user.role === 'administrador' ? '/cortes/' + sesionId : '/mis-cortes/' + sesionId + '?ok=cerrada')
  } catch (error) {
    await cx.rollback()
    throw error
  } finally {
    cx.release()
  }
}


// ===================== DETALLE DE UN CORTE (HU-18) =====================

// GET /cortes/:id
// Solo lectura y SOLO para el administrador (la ruta ya lo exige con soloAdmin). El cajero no ve
// su corte: ni el esperado, ni la diferencia.
exports.detalle = async (req, res) => {
  const datos = await armarCorte(Number(req.params.id))
  if (!datos) {
    return res.status(404).render('error', {
      titulo: 'Corte no encontrado',
      mensaje: 'Ese corte no existe.'
    })
  }

  res.render('corte', {
    ...datos,
    esCajero: false,
    mensajeOk: '',
    mensajeError: ''
  })
}

// ===================== CORTE DEL CAJERO (SOLO LECTURA) =====================

// GET /mis-cortes/:id
// El cajero ve el resumen de SU corte, pero solo despues de cerrar la caja (el conteo ya quedo
// guardado y no se puede cambiar, asi que no se rompe el corte a ciegas). Se le quita todo lo
// que revela el efectivo esperado: el cuadro de efectivo (fondo, cobros, entradas, salidas),
// el esperado y la diferencia. Esos datos se QUITAN AQUI en el servidor: no viajan al navegador.
// Un cajero no puede abrir el corte de otro (responde 404 igual que si no existiera).
exports.detalleCajero = async (req, res) => {
  const datos = await armarCorte(Number(req.params.id))
  if (!datos || datos.corte.userId !== req.user.id || !datos.corte.cerrada) {
    return res.status(404).render('error', {
      titulo: 'Corte no encontrado',
      mensaje: 'Ese corte no existe o todavía no lo cierras.'
    })
  }

  delete datos.caja
  datos.corte.diferencia = null
  datos.corte.estado = null

  res.render('corte', {
    ...datos,
    esCajero: true,
    mensajeOk: req.query.ok === 'cerrada' ? MENSAJES_OK.cerrada : '',
    mensajeError: ''
  })
}


// ===================== ADMINISTRADOR: CONSULTAR CORTES (HU-18) =====================

// GET /cortes?cajero=&desde=&hasta=
// Lista los cortes de TODOS los cajeros (los mas recientes primero, maximo 100). Los filtros
// son opcionales y viajan en la URL (GET), asi el administrador puede guardar o compartir la busqueda.
// Cada fila lleva a /cortes/:id, el detalle de solo lectura del corte.
exports.listar = async (req, res) => {
  const q = req.query
  const hoy = hoyMexico()
  const cajeroId = Number.isInteger(Number(q.cajero)) && Number(q.cajero) > 0 ? Number(q.cajero) : null

  // Al entrar (sin elegir nada) se muestran los cortes de HOY
  const periodo = PERIODOS.includes(q.periodo) ? q.periodo : 'hoy'
  let desde = null
  let hasta = null
  let mensajeError = ''

  if (periodo === 'especifico') {
    desde = leerFecha(q.desde) // null = vacia, false = no valida, o 'AAAA-MM-DD'
    hasta = leerFecha(q.hasta)
    if (desde === false || hasta === false) {
      mensajeError = 'Alguna de las fechas no es válida, se ignoraron las fechas.'
      desde = null
      hasta = null
    } else if (desde && hasta && desde > hasta) {
      mensajeError = 'La fecha "desde" es posterior a la fecha "hasta".'
      desde = null
      hasta = null
    }
  } else {
    ;({ desde, hasta } = rangoPeriodo(periodo, hoy))
  }

  const filas = await listarCortes(db, { cajeroId, desde, hasta })

  // Cajeros que ya han abierto alguna caja (para el filtro)
  const [cajeros] = await db.query(
    `SELECT DISTINCT u.id, u.name
       FROM users u JOIN cash_sessions cs ON cs.user_id = u.id
      ORDER BY u.name`
  )

  const cortes = filas.map((f) => {
    let estado = 'abierta'
    let diferencia = ''
    if (f.contado !== null) {
      const dif = f.contado - f.esperado
      estado = dif === 0 ? 'cuadra' : dif > 0 ? 'sobrante' : 'faltante'
      diferencia = dinero(Math.abs(dif))
    }
    return {
      id: f.id,
      cajero: f.cajero,
      abierta: formatoFecha.format(f.abierta),
      cerrada: f.cerrada ? formatoFecha.format(f.cerrada) : null,
      cobros: dinero(f.cobrosTotal),
      esperado: dinero(f.esperado),
      contado: f.contado === null ? null : dinero(f.contado),
      diferencia,
      estado
    }
  })

  res.render('cortes', {
    cortes,
    cajeros,
    filtros: { cajero: cajeroId, periodo, desde: desde || '', hasta: hasta || '' },
    textoPeriodo: textoPeriodo(desde, hasta),
    resumen: {
      total: cortes.length,
      abiertas: cortes.filter((c) => c.estado === 'abierta').length,
      conDiferencia: cortes.filter((c) => c.estado === 'sobrante' || c.estado === 'faltante').length
    },
    mensajeError
  })
}