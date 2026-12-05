const conexion = require('../database/db')
const { sesionAbierta } = require('../utils/caja')
const { hoyMexico, etiquetaFecha } = require('../utils/fechas')

// Version con promesas del pool, igual que en los demas controladores
const db = conexion.promise()

const METODOS = ['efectivo', 'transferencia', 'tarjeta']

const ETIQUETAS_ESTADO = {
  pendiente: 'Pendiente',
  en_preparacion: 'En preparación',
  lista: 'Lista',
  entregada: 'Entregada',
  cancelada: 'Cancelada'
}

// Color del distintivo de cada estado (clases de Bootstrap, las mismas que usan Rentas y Eventos)
const CLASES_ESTADO = {
  pendiente: 'secondary',
  en_preparacion: 'warning',
  lista: 'info',
  entregada: 'success',
  cancelada: 'danger'
}

// DINERO EN CENTAVOS: 0.1 + 0.2 no es 0.3 en JavaScript. Todas las sumas se hacen con
// enteros (centavos) y solo se convierte a pesos al guardar o mostrar.
const aCentavos = (valor) => Math.round(Number(valor) * 100)

// La BD guarda la hora en UTC; el negocio esta en Mexico, asi que se muestra con su zona.
// Si el Node del contenedor no trajera datos de zonas horarias, se usa la hora del servidor
// en lugar de tumbar el sistema.
function crearFormatoFecha() {
  try {
    return new Intl.DateTimeFormat('es-MX', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Mexico_City' })
  } catch (error) {
    return new Intl.DateTimeFormat('es-MX', { dateStyle: 'short', timeStyle: 'short' })
  }
}
const formatoFecha = crearFormatoFecha()
const formatoDinero = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' })


// ===================== PANTALLA DE CAJA (HU-11, HU-12) =====================

// GET /caja/comida-rapida
// Arma el menu completo (platillos + ingredientes + toppings) y lo manda a la vista.
// La vista lo guarda en una variable de JavaScript, asi agregar platillos a la comanda
// no necesita ir al servidor en cada clic. El servidor vuelve a validar todo al cobrar.
exports.mostrar = async (req, res) => {
     // "hoy" en hora de Mexico (ver utils/fechas.js). Se usa para ofertas y platillos de temporada.
     const hoy = hoyMexico()
     const [productos] = await db.query(
       `SELECT p.id, p.name, p.description, p.image, p.price, p.category_id, c.name AS categoria,
               (SELECT MIN(ofe.special_price) FROM offers ofe
                 WHERE ofe.product_id = p.id AND ofe.active = 1
                   AND ? BETWEEN ofe.start_date AND ofe.end_date) AS precio_oferta,
               (SELECT DATE_FORMAT(MAX(ofe.end_date), '%Y-%m-%d') FROM offers ofe
                 WHERE ofe.product_id = p.id AND ofe.active = 1
                   AND ? BETWEEN ofe.start_date AND ofe.end_date) AS oferta_hasta,
               DATE_FORMAT(p.available_from, '%Y-%m-%d') AS temporada_desde,
               DATE_FORMAT(p.available_until, '%Y-%m-%d') AS temporada_hasta
          FROM products p
          JOIN categories c ON c.id = p.category_id
         WHERE p.active = 1 AND c.active = 1
           AND (p.available_from IS NULL OR p.available_from <= ?)
           AND (p.available_until IS NULL OR p.available_until >= ?)
         ORDER BY c.name, p.name`,
       [hoy, hoy, hoy, hoy]
     )

  // Si no hay platillos se manda [0] para que el IN (...) no quede vacio (error de SQL)
  const ids = productos.length ? productos.map((p) => p.id) : [0]

  const [ingredientes] = await db.query(
    `SELECT pi.product_id, i.id, i.name, pi.removable
       FROM product_ingredients pi
       JOIN ingredients i ON i.id = pi.ingredient_id
      WHERE pi.product_id IN (?)
      ORDER BY i.name`,
    [ids]
  )
  const [toppings] = await db.query(
    `SELECT pt.product_id, t.id, t.name, t.price
       FROM product_toppings pt
       JOIN toppings t ON t.id = pt.topping_id
      WHERE t.active = 1 AND pt.product_id IN (?)
      ORDER BY t.name`,
    [ids]
  )

  // Un objeto por platillo, con sus ingredientes y toppings adentro
  const porId = new Map(productos.map((p) => [p.id, {
    id: p.id,
    nombre: p.name,
    descripcion: p.description || '',
    imagen: p.image || '', // nombre del archivo en /uploads/platillos/ ('' = sin foto: se muestra el icono)
    // precio = el que se cobra hoy (oferta si hay una vigente); precioRegular = el normal
    precio: Number(p.precio_oferta !== null ? p.precio_oferta : p.price),
    precioRegular: Number(p.price),
    enOferta: p.precio_oferta !== null,
    temporada: Boolean(p.temporada_desde || p.temporada_hasta),
    hasta: etiquetaFecha(p.precio_oferta !== null ? p.oferta_hasta : p.temporada_hasta),
    categoria_id: p.category_id,
    categoria: p.categoria,
    ingredientes: [],
    toppings: []
  }]))
  ingredientes.forEach((i) => porId.get(i.product_id).ingredientes.push({
    id: i.id, nombre: i.name, removible: Boolean(i.removable)
  }))
  toppings.forEach((t) => porId.get(t.product_id).toppings.push({
    id: t.id, nombre: t.name, precio: Number(t.price)
  }))

  const menu = [...porId.values()]
  // Todas las categorias ACTIVAS, tengan o no platillos hoy (asi el cajero ve tambien las nuevas, con 0)
  const [categorias] = await db.query('SELECT id, name AS nombre FROM categories WHERE active = 1 ORDER BY name')

  // Ventas de este cajero de los ultimos 365 dias (para reimprimir el ticket o solicitar su cancelacion).
  // El modal las filtra en el navegador por fecha y por texto. El total NO esta guardado
  // en orders: se calcula sumando partidas + toppings (por eso las subconsultas).
  const [ventas] = await db.query(
    `SELECT o.id, o.type, o.table_number, o.customer_name, o.status, o.created_at,
            (SELECT ar.status FROM approval_requests ar
              WHERE ar.order_id = o.id AND ar.type = 'cancelacion_comanda'
              ORDER BY ar.id DESC LIMIT 1) AS solicitud_estado,
            (SELECT ar.review_comment FROM approval_requests ar
              WHERE ar.order_id = o.id AND ar.type = 'cancelacion_comanda'
              ORDER BY ar.id DESC LIMIT 1) AS solicitud_comentario,
            (SELECT COALESCE(SUM(oi.quantity * (oi.unit_price + COALESCE(
                (SELECT SUM(oit.price) FROM order_item_toppings oit WHERE oit.order_item_id = oi.id), 0))), 0)
               FROM order_items oi WHERE oi.order_id = o.id) AS total
       FROM orders o
      WHERE o.cashier_id = ? AND o.type IN ('aqui', 'llevar')
        AND o.created_at >= DATE_SUB(NOW(), INTERVAL 365 DAY)
      ORDER BY o.id DESC
      LIMIT 2000`,
    [req.user.id]
  )
  // Dia de la venta en hora de Mexico (AAAA-MM-DD), para el filtro de fecha del modal
  const diaMexico = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit' })
  const ultimas = ventas.map((v) => ({
    id: v.id,
    dia: diaMexico.format(v.created_at),
    hora: formatoFecha.format(v.created_at),
    destino: v.type === 'aqui' ? 'Mesa ' + v.table_number : 'Para llevar',
    cliente: v.customer_name,
    total: formatoDinero.format(Number(v.total)),
    estado: ETIQUETAS_ESTADO[v.status],
    claseEstado: CLASES_ESTADO[v.status] || 'secondary',
    cancelada: v.status === 'cancelada',
    solicitud: v.solicitud_estado,
    comentario: v.solicitud_comentario,
    puedeCancelar: v.status === 'pendiente' && v.solicitud_estado !== 'pendiente'
  }))

  res.render('comida-rapida', {
    platillos: menu, categorias, ultimas, hoy,
    ventasDelDia: ultimas.filter((v) => v.dia === hoy && !v.cancelada).length
  })
}


// ===================== COBRO (HU-08, HU-11, HU-12) =====================



// POST /caja/comida-rapida/cobrar   (JSON, lo llama el JavaScript de la vista con fetch)
// Llega:  { tipo, mesa, nombre, items: [{ producto_id, cantidad, quitar: [ids], toppings: [ids] }],
//           metodo, recibido, folio }
// Regla de oro: el servidor NUNCA confia en precios que manda el navegador. Solo recibe ids
// y cantidades; los precios se leen de la BD y el total se calcula aqui.
exports.cobrar = async (req, res) => {
  try {
    const body = req.body || {}
    const errores = []

    // ---- 1. Datos de la comanda (HU-12) ----
    const tipo = body.tipo
    const nombre = String(body.nombre || '').trim()
    const mesa = Number(body.mesa)
    const lineas = Array.isArray(body.items) ? body.items : []

    if (!['aqui', 'llevar'].includes(tipo)) errores.push('Indica si el pedido es para comer aquí o para llevar')
    if (!nombre) errores.push('Captura el nombre del cliente')
    else if (nombre.length > 100) errores.push('El nombre no puede pasar de 100 caracteres')
    if (tipo === 'aqui' && !(Number.isInteger(mesa) && mesa >= 1 && mesa <= 999)) {
      errores.push('Captura un número de mesa válido (1 a 999)')
    }
    if (lineas.length === 0 || lineas.length > 50) errores.push('Agrega al menos un platillo a la comanda')
    if (errores.length > 0) return res.status(400).json({ ok: false, errores })

    // ---- 2. Lo que el servidor SI sabe de la BD: platillos, ingredientes removibles y toppings ----
    const idsProductos = [...new Set(lineas.map((l) => Number(l.producto_id)).filter(Number.isInteger))]
    const lista = idsProductos.length ? idsProductos : [0]

    // El precio que se cobra sale de AQUI: la oferta vigente de hoy o, si no hay, el precio normal.
    // Se llama "price" para que el resto del cobro (totales y unit_price) no cambie.
    // Un platillo fuera de su temporada no se encuentra, y la validacion de abajo lo rechaza.
    const hoy = hoyMexico()
    const [productos] = await db.query(
         `SELECT p.id, p.name,
                 COALESCE((SELECT MIN(ofe.special_price) FROM offers ofe
                            WHERE ofe.product_id = p.id AND ofe.active = 1
                              AND ? BETWEEN ofe.start_date AND ofe.end_date), p.price) AS price
            FROM products p JOIN categories c ON c.id = p.category_id
           WHERE p.active = 1 AND c.active = 1
             AND (p.available_from IS NULL OR p.available_from <= ?)
             AND (p.available_until IS NULL OR p.available_until >= ?)
             AND p.id IN (?)`,
         [hoy, hoy, hoy, lista]
       )
       
    const [removibles] = await db.query(
      'SELECT product_id, ingredient_id FROM product_ingredients WHERE removable = 1 AND product_id IN (?)',
      [lista]
    )
    const [extras] = await db.query(
      `SELECT pt.product_id, t.id, t.price
         FROM product_toppings pt JOIN toppings t ON t.id = pt.topping_id
        WHERE t.active = 1 AND pt.product_id IN (?)`,
      [lista]
    )

    const productoPorId = new Map(productos.map((p) => [p.id, p]))
    const removiblesDe = (idProducto) =>
      new Set(removibles.filter((r) => r.product_id === idProducto).map((r) => r.ingredient_id))
    const toppingsDe = (idProducto) =>
      new Map(extras.filter((e) => e.product_id === idProducto).map((e) => [e.id, e.price]))

    // ---- 3. Validar cada partida y calcular el total ----
    const partidas = []
    let totalCentavos = 0

    lineas.forEach((linea, indice) => {
      const numero = indice + 1
      const producto = productoPorId.get(Number(linea.producto_id))
      const cantidad = Number(linea.cantidad)

      if (!producto) return errores.push(`El platillo de la línea ${numero} ya no está disponible`)
      if (!Number.isInteger(cantidad) || cantidad < 1 || cantidad > 50) {
        return errores.push(`La cantidad de ${producto.name} debe ser de 1 a 50`)
      }

      // Solo se puede quitar un ingrediente que el platillo lleva Y que es removible (la carne no)
      const quitar = [...new Set((Array.isArray(linea.quitar) ? linea.quitar : []).map(Number))]
      const permitidos = removiblesDe(producto.id)
      if (quitar.some((id) => !permitidos.has(id))) {
        return errores.push(`No se puede quitar ese ingrediente de ${producto.name}`)
      }

      // Solo toppings que el platillo admite; su precio sale de la BD
      const idsToppings = [...new Set((Array.isArray(linea.toppings) ? linea.toppings : []).map(Number))]
      const admitidos = toppingsDe(producto.id)
      if (idsToppings.some((id) => !admitidos.has(id))) {
        return errores.push(`Un topping elegido no está disponible para ${producto.name}`)
      }
      const toppingsElegidos = idsToppings.map((id) => ({ id, precio: admitidos.get(id) }))

      const extraCentavos = toppingsElegidos.reduce((suma, t) => suma + aCentavos(t.precio), 0)
      totalCentavos += cantidad * (aCentavos(producto.price) + extraCentavos)
      partidas.push({ producto, cantidad, quitar, toppings: toppingsElegidos })
    })

    if (errores.length === 0 && totalCentavos <= 0) errores.push('El total debe ser mayor a $0.00')

    // ---- 4. Validar el pago (HU-08) ----
    const metodo = body.metodo
    let recibidoCentavos = null
    let folio = null

    if (!METODOS.includes(metodo)) {
      errores.push('Elige la forma de pago')
    } else if (metodo === 'efectivo') {
      recibidoCentavos = aCentavos(body.recibido)
      if (!Number.isFinite(recibidoCentavos) || recibidoCentavos < totalCentavos) {
        errores.push('El efectivo recibido no cubre el total')
      } else if (recibidoCentavos > 99999999) {
        errores.push('El efectivo recibido no es válido')
      }
    } else {
      // tarjeta o transferencia: se registra el folio del voucher / de la operacion
      folio = String(body.folio || '').trim()
      if (!folio) errores.push('Captura el folio del pago')
      else if (folio.length > 50) errores.push('El folio no puede pasar de 50 caracteres')
    }

    if (errores.length > 0) return res.status(400).json({ ok: false, errores })

    // ---- 5. Guardar TODO en una transaccion ----
    // Comanda + partidas + ingredientes quitados + toppings + pago se guardan juntos.
    // Si algo falla a la mitad (rollback) no queda una comanda sin pago ni un pago sin comanda.
    const cx = await db.getConnection()
    let idComanda
    try {
      await cx.beginTransaction()

      // Sin caja abierta no se puede cobrar (se abre en "Mi caja"). El true final bloquea la
      // sesión: si en otra pestaña se hace el corte, el cobro espera y no cae en una caja cerrada.
      const sesionId = await sesionAbierta(cx, req.user.id, true)
      if (!sesionId) {
        await cx.rollback()
        return res.status(409).json({ ok: false, errores: ['Primero abre tu caja en "Mi caja" para poder cobrar.'] })
      }

      // La comanda nace 'pendiente': asi la vera cocina en el sprint 3 (orden de llegada)
      const [comanda] = await cx.query(
        'INSERT INTO orders (type, customer_name, table_number, cashier_id) VALUES (?, ?, ?, ?)',
        [tipo, nombre, tipo === 'aqui' ? mesa : null, req.user.id]
      )
      idComanda = comanda.insertId

      for (const partida of partidas) {
        // unit_price guarda el precio de HOY: si manana cambia el platillo, esta venta no cambia
        const [item] = await cx.query(
          'INSERT INTO order_items (order_id, product_id, quantity, unit_price) VALUES (?, ?, ?, ?)',
          [idComanda, partida.producto.id, partida.cantidad, partida.producto.price]
        )
        for (const idIngrediente of partida.quitar) {
          await cx.query(
            'INSERT INTO order_item_removed_ingredients (order_item_id, ingredient_id) VALUES (?, ?)',
            [item.insertId, idIngrediente]
          )
        }
        for (const topping of partida.toppings) {
          await cx.query(
            'INSERT INTO order_item_toppings (order_item_id, topping_id, price) VALUES (?, ?, ?)',
            [item.insertId, topping.id, topping.precio]
          )
        }
      }

      await cx.query(
        `INSERT INTO payments (cash_session_id, kind, concept, method, amount, received_amount, reference, order_id)
         VALUES (?, 'cobro', 'comanda', ?, ?, ?, ?, ?)`,
        [
          sesionId, metodo, totalCentavos / 100,
          recibidoCentavos === null ? null : recibidoCentavos / 100,
          folio, idComanda
        ]
      )

      await cx.commit()
    } catch (error) {
      await cx.rollback()
      throw error
    } finally {
      cx.release() // devuelve la conexion al pool
    }

    return res.json({
      ok: true,
      id: idComanda,
      total: totalCentavos / 100,
      cambio: recibidoCentavos === null ? 0 : (recibidoCentavos - totalCentavos) / 100
    })
  } catch (error) {
    console.error(error)
    return res.status(500).json({ ok: false, errores: ['Error del servidor. La venta no se registró; intenta de nuevo.'] })
  }
}


// ===================== TICKET EN PDF (HU-13) =====================

// GET /comandas/:id/ticket.pdf
exports.ticket = async (req, res) => {
  // pdfkit se carga aqui (y no arriba) para que, si todavia no esta instalado,
  // el resto del sistema siga funcionando y solo el ticket avise que falta
  let PDFDocument
  try {
    PDFDocument = require('pdfkit')
  } catch (error) {
    return res.status(500).render('error', {
      titulo: 'Falta instalar pdfkit',
      mensaje: 'Para generar tickets ejecuta: docker exec -it pudding_app npm install pdfkit'
    })
  }

  const id = Number(req.params.id)
  const [comandas] = await db.query(
    `SELECT o.id, o.type, o.customer_name, o.table_number, o.created_at, u.name AS cajero
       FROM orders o JOIN users u ON u.id = o.cashier_id
      WHERE o.id = ? AND o.type IN ('aqui', 'llevar')`,
    [id]
  )
  if (comandas.length === 0) {
    return res.status(404).render('error', { titulo: 'Ticket no encontrado', mensaje: 'Esa comanda no existe.' })
  }

  const [pagos] = await db.query(
    `SELECT method, amount, received_amount, reference
       FROM payments WHERE order_id = ? AND kind = 'cobro' ORDER BY id LIMIT 1`,
    [id]
  )
  const [items] = await db.query(
    `SELECT oi.id, oi.quantity, oi.unit_price, p.name
       FROM order_items oi JOIN products p ON p.id = oi.product_id
      WHERE oi.order_id = ? ORDER BY oi.id`,
    [id]
  )
  const idsItems = items.length ? items.map((i) => i.id) : [0]
  const [quitados] = await db.query(
    `SELECT r.order_item_id, i.name
       FROM order_item_removed_ingredients r JOIN ingredients i ON i.id = r.ingredient_id
      WHERE r.order_item_id IN (?) ORDER BY i.name`,
    [idsItems]
  )
  const [toppings] = await db.query(
    `SELECT t.order_item_id, tp.name, t.price
       FROM order_item_toppings t JOIN toppings tp ON tp.id = t.topping_id
      WHERE t.order_item_id IN (?) ORDER BY tp.name`,
    [idsItems]
  )

  const comanda = comandas[0]
  const pago = pagos[0] || null
  const partidas = items.map((item) => ({
    ...item,
    quitados: quitados.filter((q) => q.order_item_id === item.id).map((q) => q.name),
    toppings: toppings.filter((t) => t.order_item_id === item.id)
  }))

  const ANCHO = 226.77 // 80 mm, el ancho de un ticket de impresora termica

  // El alto de un ticket depende de cuantas partidas tenga. Se dibuja una vez en una hoja
  // muy alta solo para MEDIR hasta donde llega el texto, y luego se dibuja de verdad
  // en una hoja de ese alto exacto.
  const medidor = new PDFDocument({ size: [ANCHO, 4000], margin: 12 })
  dibujarTicket(medidor, { comanda, pago, partidas })
  const alto = Math.ceil(medidor.y) + 16
  medidor.end()

  const doc = new PDFDocument({
    size: [ANCHO, alto],
    margin: 12,
    info: { Title: 'Ticket ' + String(id).padStart(6, '0') + ' - Events and Snacks Pudding' }
  })
  res.setHeader('Content-Type', 'application/pdf')
  res.setHeader('Content-Disposition', 'inline; filename="ticket-' + id + '.pdf"')
  doc.pipe(res) // el PDF se va mandando al navegador conforme se genera
  dibujarTicket(doc, { comanda, pago, partidas })
  doc.end()
}

// Dibuja el contenido del ticket en el documento recibido
function dibujarTicket(doc, { comanda, pago, partidas }) {
  const M = 12                              // margen
  const ancho = doc.page.width - M * 2      // ancho util

  const centrado = (texto) => doc.text(texto, M, doc.y, { width: ancho, align: 'center' })
  const separador = () => {
    doc.moveDown(0.3)
    doc.strokeColor('#999999').dash(2, { space: 2 }).moveTo(M, doc.y).lineTo(M + ancho, doc.y).stroke().undash()
    doc.moveDown(0.5)
  }
  // Fila con texto a la izquierda y monto a la derecha (si el texto es largo, baja de renglon)
  const fila = (izquierda, derecha) => {
    const y = doc.y
    doc.text(izquierda, M, y, { width: ancho - 62 })
    const yFinal = doc.y
    doc.text(derecha, M, y, { width: ancho, align: 'right' })
    doc.y = Math.max(yFinal, doc.y)
  }

  doc.fillColor('#000000')
  doc.font('Helvetica-Bold').fontSize(12)
  centrado('EVENTS AND SNACKS PUDDING')
  doc.font('Helvetica').fontSize(8)
  centrado('Ticket de venta')
  separador()

  doc.font('Helvetica').fontSize(8.5)
  fila('Folio', '#' + String(comanda.id).padStart(6, '0'))
  fila('Fecha', formatoFecha.format(comanda.created_at))
  fila('Atendió', comanda.cajero)
  fila('Cliente', comanda.customer_name)
  fila('Pedido', comanda.type === 'aqui' ? 'Para comer aquí - Mesa ' + comanda.table_number : 'Para llevar')
  separador()

  let total = 0
  partidas.forEach((partida) => {
    // Se suma en centavos para que el total del ticket coincida exactamente con el cobrado
    const base = aCentavos(partida.unit_price) * partida.quantity
    total += base
    doc.font('Helvetica-Bold').fontSize(9)
    fila(partida.quantity + ' x ' + partida.name, formatoDinero.format(base / 100))

    doc.font('Helvetica').fontSize(8)
    if (partida.quitados.length > 0) {
      doc.text('   Sin: ' + partida.quitados.join(', '), M, doc.y, { width: ancho })
    }
    partida.toppings.forEach((t) => {
      const extra = aCentavos(t.price) * partida.quantity
      total += extra
      fila('   + ' + t.name, formatoDinero.format(extra / 100))
    })
    doc.moveDown(0.3)
  })
  separador()

  doc.font('Helvetica-Bold').fontSize(11)
  fila('TOTAL', formatoDinero.format(total / 100))
  doc.moveDown(0.3)

  doc.font('Helvetica').fontSize(8.5)
  if (pago) {
    const metodos = { efectivo: 'Efectivo', transferencia: 'Transferencia', tarjeta: 'Tarjeta' }
    fila('Forma de pago', metodos[pago.method])
    if (pago.method === 'efectivo') {
      fila('Recibido', formatoDinero.format(Number(pago.received_amount)))
      fila('Cambio', formatoDinero.format(Number(pago.received_amount) - Number(pago.amount)))
    } else {
      fila('Folio del pago', pago.reference)
    }
  }
  separador()

  doc.font('Helvetica-Oblique').fontSize(8.5)
  centrado('¡Gracias por su compra!')
}