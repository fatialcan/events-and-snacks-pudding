const conexion = require('../database/db')
const { hoyMexico } = require('../utils/fechas')
const { leerMonto, sesionAbierta } = require('../utils/caja')
const { cuentasEvento } = require('../utils/eventos')

// Version con promesas del pool, igual que en los demas controladores
const db = conexion.promise()

const formatoDinero = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' })

// =====================================================================================
// CIERRE DE EVENTOS EN SALON (sprint 7)
//   HU-32: entregar el salon al responsable, recibirlo y decidir que pasa con la garantia
//   HU-33: solicitar la cancelacion de los alimentos del evento (la aprueba el administrador)
//
// Ciclo del evento (events.status):
//     apartado --(Entregar)--> en_curso --(Recibir)--> finalizado
//
// Las tres acciones salen de botones del RESUMEN del evento (renta-espacio-listo.ejs) y, al terminar,
// regresan a ese mismo resumen con ?ok=... (exito) o ?error=... (los textos estan en
// rentaEspaciosController: MENSAJES_OK_EVENTO y ERRORES_SALDO).
// =====================================================================================

// Cada accion bloquea la fila del evento (FOR UPDATE) dentro de una transaccion: si dos cajeros
// pulsan a la vez, o alguien cobra el saldo al mismo tiempo, uno espera al otro y el segundo ya ve
// el estado nuevo. Nada se guarda a medias.

// '12' -> '000012' (el folio que ve el cajero)
const folio = (id) => String(id).padStart(6, '0')


// ===================== ENTREGAR EL SALON (HU-32) =====================

// POST /caja/espacios/eventos/:id/entregar     (llega: presente = 'si')
// Reglas, TODAS validadas aqui en el servidor (el boton deshabilitado de la vista no basta):
//   - el cajero confirmo que el responsable esta PRESENTE,
//   - el evento sigue 'apartado',
//   - hoy es el DIA del evento,
//   - el saldo esta LIQUIDADO (un evento con saldo vencido ya no se puede cobrar, asi que no se entrega).
// Resultado: status 'en_curso' y se guarda cuando y quien lo entrego.
exports.entregar = async (req, res) => {
  const id = Number(req.params.id)
  const volver = (codigo) => res.redirect('/caja/espacios/eventos/' + id + '?error=' + codigo)

  if (req.body.presente !== 'si') return volver('sinPresente')

  const hoy = hoyMexico()
  const cx = await db.getConnection()
  try {
    await cx.beginTransaction()

    const [eventos] = await cx.query(
      "SELECT status, DATE_FORMAT(event_date, '%Y-%m-%d') AS fecha FROM events WHERE id = ? FOR UPDATE",
      [id]
    )
    if (eventos.length === 0 || eventos[0].status !== 'apartado') {
      await cx.rollback()
      return volver('noApartado')
    }
    if (eventos[0].fecha !== hoy) {
      await cx.rollback()
      return volver('noEsHoy')
    }

    // El saldo se recalcula AQUI, con el evento bloqueado (lo calculado en la pantalla pudo cambiar)
    const cuentas = await cuentasEvento(cx, id)
    if (cuentas.saldo > 0) {
      await cx.rollback()
      return volver('conSaldo')
    }

    await cx.query(
      "UPDATE events SET status = 'en_curso', delivered_at = NOW(), delivered_by = ? WHERE id = ?",
      [req.user.id, id]
    )
    await cx.commit()
    return res.redirect('/caja/espacios/eventos/' + id + '?ok=entregado')
  } catch (error) {
    await cx.rollback()
    throw error
  } finally {
    cx.release()
  }
}


// ===================== RECIBIR EL SALON (HU-32) =====================

// POST /caja/espacios/eventos/:id/recibir
// Llega: presente = 'si', limpio = 'si' | 'no' y, si limpio = 'no': descripcion y costo.
// El cajero revisa el salon CON el responsable presente y confirma si quedo limpio y sin danos:
//
//  - LIMPIO Y SIN DANOS: el evento queda 'finalizado' (clean_ok = 1) y se crea una SOLICITUD de
//    devolucion de la garantia ('devolucion_garantia_evento'). El administrador la aprueba y elige la
//    caja de donde sale el dinero (Garantias y devoluciones > Salones). Si el evento no tenia garantia
//    cobrada, no hay nada que devolver y no se crea solicitud.
//  - CON DANOS O SIN LIMPIAR: la garantia se RETIENE completa (deposit_result = 'retenida') y el dano
//    queda en event_damages (descripcion y costo). Si el costo es MAYOR que la garantia, la diferencia
//    (excedente = costo - garantia) se cobra en efectivo al responsable y entra a la caja de este cajero
//    como una 'entrada' ligada al evento. Solo en ese caso hace falta tener la caja abierta.
//    El excedente no se guarda como dato: se calcula (3FN).
exports.recibir = async (req, res) => {
  const id = Number(req.params.id)
  const volver = (codigo) => res.redirect('/caja/espacios/eventos/' + id + '?error=' + codigo)

  if (req.body.presente !== 'si') return volver('sinPresente')

  const limpio = req.body.limpio
  if (limpio !== 'si' && limpio !== 'no') return volver('limpieza')

  // Los datos del dano solo se piden (y se validan) cuando NO quedo limpio y sin danos
  let descripcion = ''
  let costoCent = 0
  if (limpio === 'no') {
    descripcion = String(req.body.descripcion || '').trim()
    if (!descripcion || descripcion.length > 255) return volver('danoDescripcion')
    costoCent = leerMonto(req.body.costo, true) // puede ser $0
    if (costoCent === null) return volver('danoCosto')
  }

  const cx = await db.getConnection()
  try {
    await cx.beginTransaction()

    const [eventos] = await cx.query("SELECT status FROM events WHERE id = ? FOR UPDATE", [id])
    if (eventos.length === 0 || eventos[0].status !== 'en_curso') {
      await cx.rollback()
      return volver('noEnCurso')
    }

    // La garantia que se cobro al apartar (sale de payments, no de un dato guardado)
    const cuentas = await cuentasEvento(cx, id)
    const garantiaCent = cuentas.garantiaCobrada

    if (limpio === 'si') {
      await cx.query(
        `UPDATE events SET status = 'finalizado', received_at = NOW(), received_by = ?, clean_ok = 1
          WHERE id = ?`,
        [req.user.id, id]
      )
      if (garantiaCent > 0) {
        await cx.query(
          `INSERT INTO approval_requests (type, reason, amount, event_id, requested_by)
           VALUES ('devolucion_garantia_evento', 'Salón limpio y sin daños', ?, ?, ?)`,
          [(garantiaCent / 100).toFixed(2), id, req.user.id]
        )
      }
    } else {
      const excedenteCent = Math.max(0, costoCent - garantiaCent)

      // El excedente se cobra en efectivo y entra a la caja de quien recibe el salon
      let sesionId = null
      if (excedenteCent > 0) {
        sesionId = await sesionAbierta(cx, req.user.id, true)
        if (!sesionId) {
          await cx.rollback()
          return volver('sinCajaDano')
        }
      }

      await cx.query(
        `UPDATE events SET status = 'finalizado', received_at = NOW(), received_by = ?,
                           clean_ok = 0, deposit_result = 'retenida'
          WHERE id = ?`,
        [req.user.id, id]
      )
      await cx.query(
        'INSERT INTO event_damages (event_id, description, cost) VALUES (?, ?, ?)',
        [id, descripcion, (costoCent / 100).toFixed(2)]
      )
      if (excedenteCent > 0) {
        await cx.query(
          `INSERT INTO cash_movements (cash_session_id, type, amount, reason, event_id, created_by)
           VALUES (?, 'entrada', ?, ?, ?, ?)`,
          [
            sesionId,
            (excedenteCent / 100).toFixed(2),
            `Cobro de daño, evento #${folio(id)}: costo ${formatoDinero.format(costoCent / 100)} menos garantía ${formatoDinero.format(garantiaCent / 100)}`,
            id,
            req.user.id
          ]
        )
      }
    }

    await cx.commit()
    return res.redirect('/caja/espacios/eventos/' + id + '?ok=recibido')
  } catch (error) {
    await cx.rollback()
    throw error
  } finally {
    cx.release()
  }
}


// ===================== SOLICITAR LA CANCELACION DE ALIMENTOS (HU-33) =====================

// POST /caja/espacios/eventos/:id/cancelar-alimentos     (llega: motivo)
// El cajero pide cancelar el PEDIDO COMPLETO de alimentos del evento. No cancela nada todavia: crea una
// solicitud 'cancelacion_alimentos_evento' (ligada a la comanda del evento, order_id) que el
// administrador aprueba o rechaza en Solicitudes.
// Reglas (misma idea que HU-16, cancelar una comanda):
//   - el evento sigue 'apartado',
//   - cocina aun NO empieza el pedido (status 'pendiente'),
//   - no hay ya otra solicitud pendiente de ese pedido.
// Mientras la solicitud espera, cocina ve el aviso "Cancelacion solicitada" y no puede empezar el
// pedido (cocinaController.iniciar ya revisa las solicitudes pendientes de cualquier comanda).
exports.solicitarCancelacionAlimentos = async (req, res) => {
  const id = Number(req.params.id)
  const volver = (codigo) => res.redirect('/caja/espacios/eventos/' + id + '?error=' + codigo)

  const motivo = String(req.body.motivo || '').trim()
  if (!motivo || motivo.length > 255) return volver('motivo')

  const cx = await db.getConnection()
  try {
    await cx.beginTransaction()

    const [eventos] = await cx.query("SELECT status FROM events WHERE id = ? FOR UPDATE", [id])
    if (eventos.length === 0 || eventos[0].status !== 'apartado') {
      await cx.rollback()
      return volver('noApartado')
    }

    // FOR UPDATE sobre el pedido: si cocina pulsa "Empezar a preparar" al mismo tiempo, uno espera al otro
    const [pedidos] = await cx.query(
      "SELECT id, status FROM orders WHERE event_id = ? AND type = 'evento' ORDER BY id LIMIT 1 FOR UPDATE",
      [id]
    )
    if (pedidos.length === 0 || pedidos[0].status !== 'pendiente') {
      await cx.rollback()
      return volver('pedidoNoPendiente')
    }

    const [abiertas] = await cx.query(
      "SELECT id FROM approval_requests WHERE order_id = ? AND status = 'pendiente'",
      [pedidos[0].id]
    )
    if (abiertas.length > 0) {
      await cx.rollback()
      return volver('yaSolicitada')
    }

    await cx.query(
      `INSERT INTO approval_requests (type, reason, order_id, requested_by)
       VALUES ('cancelacion_alimentos_evento', ?, ?, ?)`,
      [motivo, pedidos[0].id, req.user.id]
    )
    await cx.commit()
    return res.redirect('/caja/espacios/eventos/' + id + '?ok=solicitud')
  } catch (error) {
    await cx.rollback()
    throw error
  } finally {
    cx.release()
  }
}