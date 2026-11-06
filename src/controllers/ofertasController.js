const conexion = require('../database/db')
const { hoyMexico, leerFecha, etiquetaFecha, estadoVigencia } = require('../utils/fechas')

// Version con promesas del pool, igual que en los demas controladores
const db = conexion.promise()

const MENSAJES_OK = {
  creada: 'Oferta programada',
  desactivada: 'Oferta desactivada',
  activada: 'Oferta activada'
}
const MENSAJES_ERROR = {
  noExiste: 'La oferta no existe',
  platilloInvalido: 'Elige un platillo activo',
  precioInvalido: 'El precio especial debe ser un número mayor a $0 con máximo 2 decimales',
  precioMayor: 'El precio especial debe ser menor al precio normal del platillo',
  fechasInvalidas: 'Captura la fecha inicial y la final (deben ser fechas válidas)',
  fechaOrden: 'La fecha final no puede ser anterior a la inicial',
  vencida: 'La fecha final ya pasó: elige hoy o una fecha posterior',
  traslape: 'Ese platillo ya tiene otra oferta activa en esas fechas'
}

// "65", "65.5" y "65,50" son validos. DECIMAL(10,2): hasta 5 enteros y 2 decimales.
function leerPrecio(valor) {
  const texto = String(valor == null ? '' : valor).trim().replace(',', '.')
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(texto)) return null
  return Number(texto)
}

const formatoDinero = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' })


// ===================== PANTALLA DE OFERTAS Y TEMPORADA (HU-06) =====================

// GET /ofertas
exports.listar = async (req, res) => {
  const hoy = hoyMexico()

  // Platillos activos para el selector del formulario
  const [platillos] = await db.query(
    `SELECT p.id, p.name, p.price, c.name AS categoria
       FROM products p JOIN categories c ON c.id = p.category_id
      WHERE p.active = 1
      ORDER BY c.name, p.name`
  )
  // DATE_FORMAT entrega las fechas como texto AAAA-MM-DD (sin problemas de zona horaria)
  const [ofertas] = await db.query(
    `SELECT o.id, o.special_price, o.active, p.name, p.price,
            DATE_FORMAT(o.start_date, '%Y-%m-%d') AS desde,
            DATE_FORMAT(o.end_date, '%Y-%m-%d') AS hasta
       FROM offers o JOIN products p ON p.id = o.product_id
      ORDER BY o.active DESC, o.end_date DESC, o.id DESC`
  )
  const [temporada] = await db.query(
    `SELECT p.id, p.name, p.active,
            DATE_FORMAT(p.available_from, '%Y-%m-%d') AS desde,
            DATE_FORMAT(p.available_until, '%Y-%m-%d') AS hasta
       FROM products p
      WHERE p.available_from IS NOT NULL OR p.available_until IS NOT NULL
      ORDER BY p.name`
  )

  res.render('ofertas', {
    hoy,
    platillos: platillos.map((p) => ({
      id: p.id, nombre: p.name, categoria: p.categoria, precio: formatoDinero.format(Number(p.price))
    })),
    ofertas: ofertas.map((o) => ({
      id: o.id,
      platillo: o.name,
      precioNormal: formatoDinero.format(Number(o.price)),
      precioEspecial: formatoDinero.format(Number(o.special_price)),
      desde: etiquetaFecha(o.desde, true),
      hasta: etiquetaFecha(o.hasta, true),
      activa: Boolean(o.active),
      // Desactivada manualmente gana sobre las fechas
      estado: o.active ? estadoVigencia(o.desde, o.hasta, hoy) : 'desactivada'
    })),
    temporada: temporada.map((p) => ({
      id: p.id,
      platillo: p.name,
      baja: !p.active,
      desde: p.desde ? etiquetaFecha(p.desde, true) : 'Sin inicio',
      hasta: p.hasta ? etiquetaFecha(p.hasta, true) : 'Sin fin',
      estado: estadoVigencia(p.desde, p.hasta, hoy)
    })),
    mensajeOk: MENSAJES_OK[req.query.ok] || '',
    mensajeError: MENSAJES_ERROR[req.query.error] || ''
  })
}


// ===================== OFERTAS: CREAR, ACTIVAR, DESACTIVAR =====================

const volverError = (res, clave) => res.redirect('/ofertas?error=' + clave)

// ¿Hay otra oferta ACTIVA del mismo platillo que se cruce con estas fechas?
// Dos lapsos se cruzan cuando uno empieza antes de que el otro termine y viceversa.
async function hayTraslape(idProducto, desde, hasta, idIgnorar) {
  const [cruces] = await db.query(
    `SELECT id FROM offers
      WHERE product_id = ? AND active = 1 AND id <> ?
        AND start_date <= ? AND end_date >= ?`,
    [idProducto, idIgnorar, hasta, desde]
  )
  return cruces.length > 0
}

// POST /ofertas/agregar
exports.agregar = async (req, res) => {
  const idProducto = Number(req.body.product_id)
  const precio = leerPrecio(req.body.special_price)
  const desde = leerFecha(req.body.start_date)
  const hasta = leerFecha(req.body.end_date)

  const [productos] = await db.query('SELECT id, price FROM products WHERE id = ? AND active = 1', [idProducto])
  if (productos.length === 0) return volverError(res, 'platilloInvalido')
  if (precio === null || precio <= 0) return volverError(res, 'precioInvalido')
  if (precio >= Number(productos[0].price)) return volverError(res, 'precioMayor')
  if (!desde || !hasta) return volverError(res, 'fechasInvalidas')
  if (hasta < desde) return volverError(res, 'fechaOrden')
  if (hasta < hoyMexico()) return volverError(res, 'vencida')
  if (await hayTraslape(idProducto, desde, hasta, 0)) return volverError(res, 'traslape')

  await db.query(
    'INSERT INTO offers (product_id, special_price, start_date, end_date, created_by) VALUES (?, ?, ?, ?, ?)',
    [idProducto, precio, desde, hasta, req.user.id]
  )
  res.redirect('/ofertas?ok=creada')
}

// POST /ofertas/:id/desactivar  (la oferta deja de aplicarse, pero queda en el historial)
exports.desactivar = async (req, res) => {
  const [resultado] = await db.query('UPDATE offers SET active = 0 WHERE id = ?', [Number(req.params.id)])
  if (resultado.affectedRows === 0) return volverError(res, 'noExiste')
  res.redirect('/ofertas?ok=desactivada')
}

// POST /ofertas/:id/activar  (se revisa otra vez que no este vencida ni se cruce con otra activa)
exports.activar = async (req, res) => {
  const id = Number(req.params.id)
  const [filas] = await db.query(
    `SELECT product_id,
            DATE_FORMAT(start_date, '%Y-%m-%d') AS desde,
            DATE_FORMAT(end_date, '%Y-%m-%d') AS hasta
       FROM offers WHERE id = ?`,
    [id]
  )
  if (filas.length === 0) return volverError(res, 'noExiste')
  const oferta = filas[0]

  if (oferta.hasta < hoyMexico()) return volverError(res, 'vencida')
  if (await hayTraslape(oferta.product_id, oferta.desde, oferta.hasta, id)) return volverError(res, 'traslape')

  await db.query('UPDATE offers SET active = 1 WHERE id = ?', [id])
  res.redirect('/ofertas?ok=activada')
}