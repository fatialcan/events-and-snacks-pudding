// Numeros para las burbujas rojas del menu de Limpieza (y de Garantias para el administrador).
//   limpiezaRecibir   = rentas agendadas de hoy (o atrasadas) que aun no se reciben
//   limpiezaVerificar = rentas ya recibidas que faltan por verificar y limpiar
//   limpiezaDanos     = brincolines danados que Limpieza aun no avisa como reparados
//   garantias         = brincolines que Limpieza ya aviso como reparados (el administrador los sube a disponible)
const conexion = require('../database/db')
const { hoyMexico } = require('./fechas')

const db = conexion.promise()

async function contarLimpieza(user) {
  const ceros = { limpiezaRecibir: 0, limpiezaVerificar: 0, limpiezaDanos: 0, garantias: 0 }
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
           WHERE status = 'danado' AND active = 1 AND repair_notified_at IS NOT NULL) AS avisados`,
      [hoyMexico()]
    )
    return {
      limpiezaRecibir: Number(fila.recibir),
      limpiezaVerificar: Number(fila.verificar),
      limpiezaDanos: Number(fila.danos),
      // La burbuja de Garantias es solo del administrador
      garantias: user.role === 'administrador' ? Number(fila.avisados) : 0
    }
  } catch (error) {
    console.error('No se pudieron contar los pendientes de limpieza', error)
    return ceros
  }
}

module.exports = { contarLimpieza }