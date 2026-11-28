// Regla compartida de DISPONIBILIDAD de brincolines: cuando se ofrece uno a un cliente.
//
// FECHAS FUTURAS (de manana en adelante): se ofrece si no esta danado y no esta apartado ese dia.
//   Aunque hoy este rentado, en verificacion o en limpieza, para entonces ya habra regresado y
//   estara listo; si no se ofreciera, la tienda perderia ventas mientras Limpieza lo libera.
// HOY: ademas hay que revisar que ya este en la tienda. Se ofrece si su estado es 'disponible',
//   'en_limpieza' o 'en_verificacion' (Limpieza lo deja listo antes de la entrega) y NO esta
//   'fuera': una renta a domicilio suya con fecha de hoy o anterior que Limpieza aun no recibe
//   (status 'agendada'). Rentado o danado no se ofrecen.
//
// Es un dato CALCULADO a partir de las rentas (no se guarda en bouncers.status), asi que no hay un
// segundo dato que mantener sincronizado.
//
// Se usa dentro de un WHERE/SELECT donde la tabla de brincolines tiene el alias 'b'.

const { sumarDias } = require('./fechas')

// AVISO AL CAJERO: un brincolin que acaba de regresar de otra renta se puede ofrecer, pero puede
// no estar verificado ni limpio (humedo) cuando le toque salir. El cajero lo sabe y avisa al cliente.
//   - HOY: el brincolin sigue en verificacion o en limpieza (aun no lo deja listo Limpieza).
//   - Fechas futuras: tiene otra renta o evento el DIA ANTERIOR (regresa justo antes de salir de nuevo).
const AVISO_SIN_VERIFICAR = 'Regresa de otra renta: podría llegar húmedo, sin verificar ni limpiar. Avisa al cliente.'

// Dato "tiene una reserva el dia anterior". Lleva UN parametro (?): el dia anterior a la fecha
// consultada, que se calcula con diaAnterior(fecha).
const SQL_VIENE_DE_OTRA = `EXISTS (
  SELECT 1 FROM bouncer_bookings bp
   WHERE bp.bouncer_id = b.id AND bp.booking_date = ?)`
const diaAnterior = (fecha) => sumarDias(fecha, -1)

// 'b' trae status y viene_de_otra (el valor de SQL_VIENE_DE_OTRA)
function sinVerificar(fecha, hoy, b) {
  if (fecha === hoy) return ['en_limpieza', 'en_verificacion'].includes(b.status)
  return Boolean(Number(b.viene_de_otra))
}

// Estados fisicos con los que SI se puede ofrecer un brincolin HOY
const RENTABLES_HOY = ['disponible', 'en_limpieza', 'en_verificacion']

// "Fuera" = salio en una renta a domicilio con fecha IGUAL O ANTERIOR a la consultada y Limpieza
// todavia no lo recibe ('agendada'). Una renta ya recibida ('en_verificacion') significa que el
// brincolin esta de regreso en la tienda. Lleva UN parametro (?): la fecha consultada (AAAA-MM-DD).
const SQL_FUERA = `EXISTS (
  SELECT 1 FROM bouncer_rentals rf
    JOIN bouncer_bookings bf ON bf.rental_id = rf.id
   WHERE bf.bouncer_id = b.id
     AND rf.status = 'agendada'
     AND rf.verification_result IS NULL
     AND bf.booking_date <= ?)`

// Condicion SQL (sin contar las reservas de esa fecha) para saber si se ofrece en 'fecha'.
// Devuelve { sql, params }: se escribe  WHERE ... AND ${regla.sql}  y se pasan  [...regla.params, ...]
function reglaOfrecer(fecha, hoy) {
  if (fecha > hoy) return { sql: "b.status <> 'danado'", params: [] }
  return {
    sql: `b.status IN ('disponible', 'en_limpieza', 'en_verificacion') AND NOT ${SQL_FUERA}`,
    params: [fecha]
  }
}

module.exports = { RENTABLES_HOY, SQL_FUERA, reglaOfrecer, AVISO_SIN_VERIFICAR, SQL_VIENE_DE_OTRA, diaAnterior, sinVerificar }