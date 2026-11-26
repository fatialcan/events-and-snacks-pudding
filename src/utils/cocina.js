// Numero de pedidos pendientes de cocina, para las burbujas rojas del menu lateral.
//   cocina  = comandas normales (en el lugar / para llevar) que nadie ha tomado
//   eventos = pedidos de comida de eventos que nadie ha empezado
// Solo se calcula para quien ve esas pantallas (administrador y cocinero).
const conexion = require('../database/db')

const db = conexion.promise()

async function contarPendientes(user) {
  const sinNumeros = { cocina: 0, eventos: 0 }
  if (!['administrador', 'cocinero'].includes(user.role)) return sinNumeros

  try {
    // Una sola consulta cuenta las dos cosas. SUM(condicion) suma 1 por cada fila que la cumple.
    const [[fila]] = await db.query(
      `SELECT COALESCE(SUM(type <> 'evento'), 0) AS cocina,
              COALESCE(SUM(type = 'evento'), 0)  AS eventos
         FROM orders
        WHERE status = 'pendiente'`
    )
    return { cocina: Number(fila.cocina), eventos: Number(fila.eventos) }
  } catch (error) {
    // Las burbujas son un adorno: si la consulta falla, la pagina debe seguir funcionando
    console.error('No se pudieron contar los pendientes de cocina', error)
    return sinNumeros
  }
}

module.exports = { contarPendientes }