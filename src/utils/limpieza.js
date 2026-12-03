// Numeros para las burbujas rojas del menu de Limpieza (y de Garantias y Cancelaciones para el administrador).
//   limpiezaRecibir   = rentas agendadas de hoy (o atrasadas) que aun no se reciben
//   limpiezaVerificar = rentas ya recibidas que faltan por verificar y limpiar
//   limpiezaDanos     = brincolines danados que Limpieza aun no avisa como reparados
//   garantias         = brincolines que Limpieza ya aviso como reparados (el administrador los sube a disponible)
//   cancelaciones     = solicitudes de cancelar una renta o un evento que el administrador aun no resuelve
const conexion = require('../database/db')
const { hoyMexico } = require('./fechas')

const db = conexion.promise()

async function contarLimpieza(user) {
  const ceros = { limpiezaRecibir: 0, limpiezaVerificar: 0, limpiezaDanos: 0, garantias: 0, cancelaciones: 0 }
  if (!['administrador', 'limpieza'].includes(user.role)) return ceros

  try {
    const [[fila]] = await db.query(
      `SELECT
         (SELECT COUNT(*) FROM bouncer_rentals r
            JOIN bouncer_bookings bk ON bk.rental_id = r.id
           WHERE r.status = 'agendada' AND bk.booking_date <= ?) AS recibir,
         (SELECT COUNT(*) FROM bouncer_rentals
           WHERE status = 'en_verificacion' AND verification_result IS NULL) AS verificar,
         (SELECT COUNT(*) FROM bouncers
           WHERE status = 'danado' AND active = 1 AND repair_notified_at IS NULL) AS danos,
         (SELECT COUNT(*) FROM bouncers
           WHERE status = 'danado' AND active = 1 AND repair_notified_at IS NOT NULL) AS avisados,
         (SELECT COUNT(*) FROM approval_requests
           WHERE status = 'pendiente' AND type IN ('cancelacion_renta', 'cancelacion_evento')) AS cancelaciones`,
      [hoyMexico()]
    )
    return {
      limpiezaRecibir: Number(fila.recibir),
      limpiezaVerificar: Number(fila.verificar),
      limpiezaDanos: Number(fila.danos),
      // Las burbujas de Garantias y Cancelaciones son solo del administrador
      garantias: user.role === 'administrador' ? Number(fila.avisados) : 0,
      cancelaciones: user.role === 'administrador' ? Number(fila.cancelaciones) : 0
    }
  } catch (error) {
    console.error('No se pudieron contar los pendientes de limpieza', error)
    return ceros
  }
}

module.exports = { contarLimpieza }