const conexion = require('../database/db')
const { leerFecha } = require('../utils/fechas')
const { borrarFoto } = require('../middlewares/uploadPlatillo')

// Version con promesas del pool, igual que en usersController
const db = conexion.promise()

// Mensajes que se muestran despues de una accion (llegan en la URL: ?ok=creado)
const MENSAJES_OK = {
  creado: 'Platillo registrado correctamente',
  actualizado: 'Cambios guardados',
  desactivado: 'Platillo dado de baja',
  activado: 'Platillo activado',
  categoriaCreada: 'Categoría agregada',
  categoriaActualizada: 'Categoría actualizada',
  ingredienteCreado: 'Ingrediente agregado',
  ingredienteEliminado: 'Ingrediente eliminado',
  toppingCreado: 'Topping agregado',
  toppingActualizado: 'Topping actualizado'
}
const MENSAJES_ERROR = {
  noExiste: 'El registro no existe',
  nombreInvalido: 'Escribe un nombre (máximo 60 caracteres)',
  precioInvalido: 'El precio debe ser un número de 0 a 99999.99 con máximo 2 decimales',
  duplicado: 'Ya existe un registro con ese nombre',
  enUso: 'No se puede eliminar: el ingrediente ya se usa en algún platillo o comanda'
}

// Catalogos que usan el formulario del platillo y la pantalla de catalogos
async function cargarCatalogos() {
  const [categorias] = await db.query('SELECT id, name, active FROM categories ORDER BY name')
  const [ingredientes] = await db.query('SELECT id, name FROM ingredients ORDER BY name')
  const [toppings] = await db.query('SELECT id, name, price, active FROM toppings ORDER BY name')
  return { categorias, ingredientes, toppings }
}

// Convierte el texto del formulario a numero. Acepta "65", "65.5" y "65,50".
// Devuelve null si no es un precio valido (DECIMAL(10,2): hasta 5 enteros y 2 decimales).
function leerPrecio(valor) {
  const texto = String(valor == null ? '' : valor).trim().replace(',', '.')
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(texto)) return null
  return Number(texto)
}

// Las casillas llegan como texto (una marcada), arreglo (varias) o nada
function normalizarIds(valor) {
  if (!valor) return []
  const lista = Array.isArray(valor) ? valor : [valor]
  return [...new Set(lista.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
}

// Lee y limpia lo que llega del formulario del platillo.
// ingredientes queda como { idIngrediente: 1 | 0 } donde 1 = removible, 0 = fijo.
// Una casilla sin marcar NO se envia, por eso "removible" solo existe si se marco.
function leerFormulario(body) {
  const ingredientes = {}
  for (const id of normalizarIds(body.ingredientes)) {
    ingredientes[id] = body['removible_' + id] === '1' ? 1 : 0
  }
  return {
    name: (body.name || '').trim(),
    description: (body.description || '').trim(),
    price: String(body.price || '').trim(),
    available_from: String(body.available_from || '').trim(),
    available_until: String(body.available_until || '').trim(),
    category_id: Number(body.category_id),
    ingredientes,
    toppings: normalizarIds(body.toppings)
  }
}

// Validaciones en el SERVIDOR (las del navegador se pueden saltar)
async function validar(datos, catalogos, idActual, errorFoto) {
  const errores = []

  if (!datos.name) errores.push('El nombre es obligatorio')
  else if (datos.name.length > 100) errores.push('El nombre no puede pasar de 100 caracteres')

  if (datos.description.length > 255) errores.push('La descripción no puede pasar de 255 caracteres')

  const precio = leerPrecio(datos.price)
  if (precio === null) errores.push(MENSAJES_ERROR.precioInvalido)
  
  // Temporada (opcional): el platillo solo aparece en caja entre estas fechas
  const desde = leerFecha(datos.available_from)
  const hasta = leerFecha(datos.available_until)
  if (desde === false || hasta === false) errores.push('Las fechas de temporada no son válidas')
  else if (desde && hasta && hasta < desde) errores.push('La fecha final de temporada no puede ser anterior a la inicial')

  if (!catalogos.categorias.find((c) => c.id === datos.category_id)) errores.push('Selecciona una categoría válida')

  // Error de la foto (tipo o tamaño): lo deja el middleware subirFoto en req.errorFoto
  if (errorFoto) errores.push(errorFoto)

  const idsIngredientes = Object.keys(datos.ingredientes).map(Number)
  if (idsIngredientes.some((id) => !catalogos.ingredientes.find((i) => i.id === id))) errores.push('Ingrediente no válido')
  if (datos.toppings.some((id) => !catalogos.toppings.find((t) => t.id === id))) errores.push('Topping no válido')

  // Mismo nombre en la misma categoria = platillo repetido
  if (errores.length === 0) {
    const [repetido] = await db.query(
      'SELECT id FROM products WHERE name = ? AND category_id = ? AND id <> ?',
      [datos.name, datos.category_id, idActual]
    )
    if (repetido.length > 0) errores.push('Ya existe un platillo con ese nombre en esa categoría')
  }

  return { errores, precio, desde, hasta }
}

// Si el formulario trae errores, la foto que se alcanzo a subir ya no sirve: se borra del disco
const descartarFotoSubida = (req) => { if (req.file) borrarFoto(req.file.filename) }

// Guarda las dos relaciones N:M del platillo. Se borran y se vuelven a insertar:
// asi lo que el administrador desmarco en el formulario desaparece de la BD.
// Recibe la conexion de la transaccion (cx), no el pool.
async function guardarRelaciones(cx, productId, datos) {
  await cx.query('DELETE FROM product_ingredients WHERE product_id = ?', [productId])
  await cx.query('DELETE FROM product_toppings WHERE product_id = ?', [productId])

  for (const [ingredienteId, removible] of Object.entries(datos.ingredientes)) {
    await cx.query(
      'INSERT INTO product_ingredients (product_id, ingredient_id, removable) VALUES (?, ?, ?)',
      [productId, Number(ingredienteId), removible]
    )
  }
  for (const toppingId of datos.toppings) {
    await cx.query('INSERT INTO product_toppings (product_id, topping_id) VALUES (?, ?)', [productId, toppingId])
  }
}


// ======================= PLATILLOS  =======================

// Consultar platillos (con filtros por categoria y estado)
exports.listar = async (req, res) => {
  const filtroCategoria = Number(req.query.categoria) || 0
  const filtroEstado = req.query.estado || 'todos'

  const condiciones = []
  const parametros = []
  if (filtroCategoria) { condiciones.push('p.category_id = ?'); parametros.push(filtroCategoria) }
  if (filtroEstado === 'activos') condiciones.push('p.active = 1')
  if (filtroEstado === 'inactivos') condiciones.push('p.active = 0')
  const where = condiciones.length ? 'WHERE ' + condiciones.join(' AND ') : ''

  const [platillos] = await db.query(
    // Las dos subconsultas cuentan cuantos ingredientes y toppings tiene cada platillo
    `SELECT p.id, p.name, p.description, p.price, p.active, p.image, c.name AS categoria,
            (SELECT COUNT(*) FROM product_ingredients pi WHERE pi.product_id = p.id) AS total_ingredientes,
            (SELECT COUNT(*) FROM product_toppings pt WHERE pt.product_id = p.id) AS total_toppings
       FROM products p
       JOIN categories c ON c.id = p.category_id
       ${where}
      ORDER BY p.active DESC, c.name, p.name`,
    parametros
  )
  const [categorias] = await db.query('SELECT id, name FROM categories ORDER BY name')

  res.render('menu', {
    platillos,
    categorias,
    filtroCategoria,
    filtroEstado,
    mensajeOk: MENSAJES_OK[req.query.ok] || '',
    mensajeError: MENSAJES_ERROR[req.query.error] || ''
  })
}

exports.mostrarAgregar = async (req, res) => {
  const catalogos = await cargarCatalogos()
  res.render('menu-form', {
    ...catalogos,
    modo: 'agregar',
    platillo: { name: '', description: '', price: '', available_from: '', available_until: '', category_id: '', image: null, ingredientes: {}, toppings: [] },
    errores: []
  })
}

exports.agregar = async (req, res) => {
  const catalogos = await cargarCatalogos()
  const datos = leerFormulario(req.body)
  const { errores, precio, desde, hasta } = await validar(datos, catalogos, 0, req.errorFoto)

  if (errores.length > 0) {
    descartarFotoSubida(req)
    return res.status(400).render('menu-form', { ...catalogos, modo: 'agregar', platillo: { ...datos, image: null }, errores })
  }

  // TRANSACCION: el platillo y sus ingredientes/toppings se guardan juntos o no se guarda nada
  const cx = await db.getConnection()
  try {
    await cx.beginTransaction()
    const [result] = await cx.query(
      'INSERT INTO products (category_id, name, description, price, available_from, available_until, image) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [datos.category_id, datos.name, datos.description || null, precio, desde, hasta, req.file ? req.file.filename : null]
    )
    await guardarRelaciones(cx, result.insertId, datos)
    await cx.commit()
  } catch (error) {
    await cx.rollback()
    throw error
  } finally {
    cx.release()
  }

  res.redirect('/menu?ok=creado')
}

exports.mostrarEditar = async (req, res) => {
  const id = Number(req.params.id)
  const [rows] = await db.query(
       `SELECT id, category_id, name, description, price, image,
               DATE_FORMAT(available_from, '%Y-%m-%d') AS available_from,
               DATE_FORMAT(available_until, '%Y-%m-%d') AS available_until
          FROM products WHERE id = ?`, [id]
     )
  if (rows.length === 0) return res.redirect('/menu?error=noExiste')

  const [ings] = await db.query('SELECT ingredient_id, removable FROM product_ingredients WHERE product_id = ?', [id])
  const [tops] = await db.query('SELECT topping_id FROM product_toppings WHERE product_id = ?', [id])

  const platillo = {
    ...rows[0],
    ingredientes: Object.fromEntries(ings.map((i) => [i.ingredient_id, i.removable])),
    toppings: tops.map((t) => t.topping_id)
  }
  const catalogos = await cargarCatalogos()
  res.render('menu-form', { ...catalogos, modo: 'editar', platillo, errores: [] })
}

exports.actualizar = async (req, res) => {
  const id = Number(req.params.id)
  const [existe] = await db.query('SELECT id, image FROM products WHERE id = ?', [id])
  if (existe.length === 0) {
    descartarFotoSubida(req)
    return res.redirect('/menu?error=noExiste')
  }
  const fotoActual = existe[0].image

  const catalogos = await cargarCatalogos()
  const datos = leerFormulario(req.body)
  const { errores, precio, desde, hasta } = await validar(datos, catalogos, id, req.errorFoto)

  if (errores.length > 0) {
    descartarFotoSubida(req)
    return res.status(400).render('menu-form', {
      ...catalogos, modo: 'editar', platillo: { ...datos, id, image: fotoActual }, errores
    })
  }

  // Foto nueva = reemplaza a la anterior. Casilla "quitar foto" = se queda sin foto.
  // Si no pasa ninguna de las dos, se conserva la actual.
  let foto = fotoActual
  if (req.file) foto = req.file.filename
  else if (req.body.quitar_foto === '1') foto = null

  const cx = await db.getConnection()
  try {
    await cx.beginTransaction()
    await cx.query(
      'UPDATE products SET category_id = ?, name = ?, description = ?, price = ?, available_from = ?, available_until = ?, image = ? WHERE id = ?',
       [datos.category_id, datos.name, datos.description || null, precio, desde, hasta, foto, id]
    )
    await guardarRelaciones(cx, id, datos)
    await cx.commit()
  } catch (error) {
    await cx.rollback()
    throw error
  } finally {
    cx.release()
  }

  // Hasta que el UPDATE salio bien se borra del disco la foto vieja (si ya no se usa)
  if (fotoActual && fotoActual !== foto) borrarFoto(fotoActual)

  res.redirect('/menu?ok=actualizado')
}

// Baja LOGICA: el platillo no se borra, solo deja de ofrecerse en caja.
// Asi las comandas viejas (order_items) siguen apuntando a un platillo que existe.
async function cambiarEstado(req, res, activo, clave) {
  const [result] = await db.query('UPDATE products SET active = ? WHERE id = ?', [activo, Number(req.params.id)])
  if (result.affectedRows === 0) return res.redirect('/menu?error=noExiste')
  res.redirect('/menu?ok=' + clave)
}
exports.desactivar = (req, res) => cambiarEstado(req, res, 0, 'desactivado')
exports.activar = (req, res) => cambiarEstado(req, res, 1, 'activado')


// ============ CATALOGOS: categorias, ingredientes y toppings  ============

exports.catalogos = async (req, res) => {
  const catalogos = await cargarCatalogos()
  res.render('menu-catalogos', {
    ...catalogos,
    mensajeOk: MENSAJES_OK[req.query.ok] || '',
    mensajeError: MENSAJES_ERROR[req.query.error] || ''
  })
}

const volver = (res, tipo, clave) => res.redirect('/menu/catalogos?' + tipo + '=' + clave)

// Nombre limpio (1 a 60 caracteres) o null
function leerNombre(valor) {
  const nombre = String(valor || '').trim()
  return nombre && nombre.length <= 60 ? nombre : null
}

// INSERT que responde bien cuando el nombre ya existe (columna UNIQUE)
async function insertarCatalogo(res, sql, parametros, claveOk) {
  try {
    await db.query(sql, parametros)
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') return volver(res, 'error', 'duplicado')
    throw error
  }
  return volver(res, 'ok', claveOk)
}

exports.agregarCategoria = async (req, res) => {
  const nombre = leerNombre(req.body.name)
  if (!nombre) return volver(res, 'error', 'nombreInvalido')
  return insertarCatalogo(res, 'INSERT INTO categories (name) VALUES (?)', [nombre], 'categoriaCreada')
}

exports.estadoCategoria = async (req, res) => {
  const activo = req.body.active === '1' ? 1 : 0
  await db.query('UPDATE categories SET active = ? WHERE id = ?', [activo, Number(req.params.id)])
  return volver(res, 'ok', 'categoriaActualizada')
}

exports.agregarIngrediente = async (req, res) => {
  const nombre = leerNombre(req.body.name)
  if (!nombre) return volver(res, 'error', 'nombreInvalido')
  return insertarCatalogo(res, 'INSERT INTO ingredients (name) VALUES (?)', [nombre], 'ingredienteCreado')
}

// Un ingrediente solo se puede eliminar si nadie lo usa: la llave foranea lo impide
exports.eliminarIngrediente = async (req, res) => {
  try {
    await db.query('DELETE FROM ingredients WHERE id = ?', [Number(req.params.id)])
  } catch (error) {
    if (error.code === 'ER_ROW_IS_REFERENCED_2') return volver(res, 'error', 'enUso')
    throw error
  }
  return volver(res, 'ok', 'ingredienteEliminado')
}

exports.agregarTopping = async (req, res) => {
  const nombre = leerNombre(req.body.name)
  const precio = leerPrecio(req.body.price)
  if (!nombre) return volver(res, 'error', 'nombreInvalido')
  if (precio === null) return volver(res, 'error', 'precioInvalido')
  return insertarCatalogo(res, 'INSERT INTO toppings (name, price) VALUES (?, ?)', [nombre, precio], 'toppingCreado')
}

// Cambiar el precio NO altera ventas pasadas: order_item_toppings guarda el precio al vender
exports.precioTopping = async (req, res) => {
  const precio = leerPrecio(req.body.price)
  if (precio === null) return volver(res, 'error', 'precioInvalido')
  await db.query('UPDATE toppings SET price = ? WHERE id = ?', [precio, Number(req.params.id)])
  return volver(res, 'ok', 'toppingActualizado')
}

exports.estadoTopping = async (req, res) => {
  const activo = req.body.active === '1' ? 1 : 0
  await db.query('UPDATE toppings SET active = ? WHERE id = ?', [activo, Number(req.params.id)])
  return volver(res, 'ok', 'toppingActualizado')
}