const conexion = require('../database/db')
const { hoyMexico, sumarDias } = require('../utils/fechas')

// Version con promesas del pool, igual que en los demas controladores
const db = conexion.promise()

const MENSAJES_OK = {
  recibido: 'Brincolín recibido: ya puedes verificarlo y limpiarlo',
  listo: 'Brincolín listo: ya aparece disponible para los cajeros',
  danado: 'Daño registrado: el administrador decidirá qué hacer'
}
const MENSAJES_ERROR = {
  noDisponible: 'Esa renta ya no está en ese paso (otra persona la atendió). Se actualizó la lista.',
  sinDescripcion: 'Describe el daño que encontraste (máximo 255 caracteres)',
  muyPronto: 'Esa renta todavía no toca: solo se reciben los brincolines de hoy y de mañana.'
}

// Etiqueta corta del dia de la renta respecto a hoy (las fechas AAAA-MM-DD se comparan como texto)
function etiquetaDia(fecha, hoy) {
  if (fecha < hoy) return 'Atrasada'
  if (fecha === hoy) return 'Hoy'
  return 'Mañana'
}

const formatoFecha = new Intl.DateTimeFormat('es-MX', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
function fechaCorta(texto) {
  const [anio, mes, dia] = texto.split('-').map(Number)
  return formatoFecha.format(new Date(Date.UTC(anio, mes - 1, dia))).replace(/\./g, '')
}


// ===================== PANTALLA DE LIMPIEZA (HU-23) =====================

// GET /limpieza
// El brincolin regresa a la tienda DESPUES del evento. La persona de Limpieza ve aqui los que
// "deben llegar" (rentas de hoy y de manana) y los marca paso a paso:
//   1) Recibido            -> agendada       a en_verificacion
//   2) Listo (funciona)    -> en_verificacion a finalizada (y el brincolin queda disponible)
//      o Dañado            -> se queda en en_verificacion, esperando la decision del administrador
// Tambien salen las rentas ATRASADAS (fecha pasada y aun sin cerrar) para que no se pierda ninguna.
exports.mostrar = async (req, res) => {
  const hoy = hoyMexico()
  const manana = sumarDias(hoy, 1)

  const [filas] = await db.query(
    `SELECT r.id, r.status, r.verification_result,
            DATE_FORMAT(bk.booking_date, '%Y-%m-%d') AS fecha,
            b.name AS brincolin, b.measures, b.motors, b.image,
            c.name AS cliente,
            d.description AS dano
       FROM bouncer_rentals r
       JOIN bouncer_bookings bk ON bk.rental_id = r.id
       JOIN bouncers b ON b.id = bk.bouncer_id
       JOIN customers c ON c.id = r.customer_id
       LEFT JOIN rental_damages d ON d.rental_id = r.id
      WHERE r.status IN ('agendada', 'en_verificacion') AND bk.booking_date <= ?
      ORDER BY bk.booking_date, r.id`,
    [manana]
  )

  const rentas = filas.map((f) => ({
    id: f.id,
    fecha: f.fecha,
    fechaTexto: fechaCorta(f.fecha),
    dia: etiquetaDia(f.fecha, hoy),
    brincolin: f.brincolin,
    medidas: f.measures,
    motores: f.motors,
    imagen: f.image,
    cliente: f.cliente,
    dano: f.dano,
    // En que paso va: por recibir, en revision, o con dano reportado esperando al administrador
    paso: f.status === 'agendada' ? 'por_recibir'
        : f.verification_result === 'danado' ? 'con_dano'
        : 'en_revision'
  }))

  res.render('limpieza', {
    porRecibir: rentas.filter((r) => r.paso === 'por_recibir'),
    enRevision: rentas.filter((r) => r.paso === 'en_revision'),
    conDano: rentas.filter((r) => r.paso === 'con_dano'),
    mensajeOk: MENSAJES_OK[req.query.ok] || '',
    mensajeError: MENSAJES_ERROR[req.query.error] || ''
  })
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
      return res.redirect('/limpieza?error=noDisponible')
    }
    // Solo se reciben los de hoy y de manana (o atrasados): no se puede "recibir" uno de la proxima semana
    if (renta.fecha > sumarDias(hoyMexico(), 1)) {
      await cx.rollback()
      return res.redirect('/limpieza?error=muyPronto')
    }

    await cx.query(
      `UPDATE bouncer_rentals SET status = 'en_verificacion', received_by = ?, received_at = NOW() WHERE id = ?`,
      [req.user.id, id]
    )
    // Solo si estaba 'disponible': un brincolin 'danado' (de otra renta) NO debe pasar a verificacion
    await cx.query(`UPDATE bouncers SET status = 'en_verificacion' WHERE id = ? AND status = 'disponible'`, [renta.bouncer_id])

    await cx.commit()
    return res.redirect('/limpieza?ok=recibido')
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
      return res.redirect('/limpieza?error=noDisponible')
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
    return res.redirect('/limpieza?ok=listo')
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
  if (!descripcion || descripcion.length > 255) return res.redirect('/limpieza?error=sinDescripcion')

  const cx = await db.getConnection()
  try {
    await cx.beginTransaction()
    const renta = await bloquearRenta(cx, id)
    if (!renta || renta.status !== 'en_verificacion' || renta.verification_result !== null) {
      await cx.rollback()
      return res.redirect('/limpieza?error=noDisponible')
    }

    await cx.query(
      `UPDATE bouncer_rentals SET verification_result = 'danado', verified_by = ?, verified_at = NOW() WHERE id = ?`,
      [req.user.id, id]
    )
    await cx.query(`INSERT INTO rental_damages (rental_id, description) VALUES (?, ?)`, [id, descripcion])
    await cx.query(`UPDATE bouncers SET status = 'danado' WHERE id = ?`, [renta.bouncer_id])

    await cx.commit()
    return res.redirect('/limpieza?ok=danado')
  } catch (error) {
    await cx.rollback()
    throw error
  } finally {
    cx.release()
  }
}