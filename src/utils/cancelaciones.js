// Dinero de una RENTA de brincolin o de un EVENTO en salon, para cancelarlos (punto 11).
// Lo usa cancelacionesController (el administrador decide cuanto se devuelve).
//
// DINERO EN CENTAVOS (enteros), igual que utils/caja.js.
//
// Regla del negocio: la devolucion sale por el MISMO medio con que se pago. Si se pago con dos medios,
// se devuelve primero por el del pago mas reciente y, si no alcanza, se sigue con el anterior
// (la misma regla de utils/eventos.repartirDevolucion, pero contando TODO lo cobrado: renta, anticipo,
// saldo y garantia).
const { aCentavos } = require('./caja')

// 'columna' es rental_id o event_id. Siempre la escribe el codigo, nunca el usuario.
const COLUMNAS = ['rental_id', 'event_id']

// Lo que sigue en poder del negocio (cobros - devoluciones), por medio de pago.
// Devuelve { total (centavos), medios: [{ method, disponible, ultimoId, concept }] } con el medio del
// pago mas reciente primero. 'concept' es el del cobro mas reciente de ese medio.
async function pagadoNeto(cx, columna, id) {
  if (!COLUMNAS.includes(columna)) throw new Error('Columna no valida: ' + columna)
  const [pagos] = await cx.query(
    `SELECT id, kind, concept, method, amount FROM payments WHERE ${columna} = ? ORDER BY id`,
    [id]
  )
  const porMedio = new Map()
  pagos.forEach((p) => {
    if (!porMedio.has(p.method)) porMedio.set(p.method, { method: p.method, disponible: 0, ultimoId: 0, concept: p.concept })
    const medio = porMedio.get(p.method)
    if (p.kind === 'cobro') {
      medio.disponible += aCentavos(p.amount)
      medio.ultimoId = p.id
      medio.concept = p.concept
    } else {
      medio.disponible -= aCentavos(p.amount)
    }
  })
  const medios = [...porMedio.values()].filter((m) => m.disponible > 0).sort((a, b) => b.ultimoId - a.ultimoId)
  return { total: medios.reduce((t, m) => t + m.disponible, 0), medios }
}

// Reparte 'centavos' entre los medios. Devuelve [{ method, concept, centavos }] o null si no alcanza.
function repartir(medios, centavos) {
  const partes = []
  let falta = centavos
  for (const medio of medios) {
    if (falta <= 0) break
    const monto = Math.min(medio.disponible, falta)
    partes.push({ method: medio.method, concept: medio.concept, centavos: monto })
    falta -= monto
  }
  return falta > 0 ? null : partes
}

module.exports = { pagadoNeto, repartir }