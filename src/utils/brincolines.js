// Regla compartida: un brincolin que SIGUE FUERA de la tienda no se ofrece.
//
// "Fuera" = tiene una renta a domicilio con fecha IGUAL O ANTERIOR a la fecha que se consulta y que
// Limpieza todavia no cerro (status 'agendada': aun no lo recibe; 'en_verificacion': lo recibio pero
// no lo marca listo). Asi, si el brincolin sale en renta el dia 27 y Limpieza no lo ha dejado listo,
// no se ofrece el 27, ni el 28, ni el 29...: hasta que Limpieza lo marque listo (entonces se libera solo).
// Si Limpieza ya reporto un dano (verification_result = 'danado') el brincolin YA esta en la tienda:
// no cuenta como 'fuera' (su estado es 'danado' y asi se muestra).
// Las rentas con fecha POSTERIOR a la consultada no cuentan: antes de esa renta el brincolin si esta libre.
//
// Es un dato CALCULADO a partir de las rentas (no se guarda en bouncers.status), asi que no hay un
// segundo dato que mantener sincronizado.
//
// Se usa dentro de un WHERE/SELECT donde la tabla de brincolines tiene el alias 'b'.
// Lleva UN parametro (?): la FECHA que se esta consultando (AAAA-MM-DD).
const SQL_FUERA = `EXISTS (
  SELECT 1 FROM bouncer_rentals rf
    JOIN bouncer_bookings bf ON bf.rental_id = rf.id
   WHERE bf.bouncer_id = b.id
     AND rf.status IN ('agendada', 'en_verificacion')
     AND rf.verification_result IS NULL
     AND bf.booking_date <= ?)`

module.exports = { SQL_FUERA }