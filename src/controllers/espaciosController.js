const conexion = require('../database/db')
const { hoyMexico } = require('../utils/fechas')
const { borrarFoto } = require('../middlewares/uploadSalon')

// Version con promesas del pool, igual que en los demas controladores
const db = conexion.promise()

// Mensajes que se muestran despues de una accion (llegan en la URL: ?ok=actualizado)
const MENSAJES_OK = {
  creado: 'Salón registrado correctamente',
  actualizado: 'Salón actualizado correctamente',
  desactivado: 'Salón dado de baja',
  activado: 'Salón activado',
  catCreada: 'Categoría creada',
  catActualizada: 'Categoría actualizada',
  catEliminada: 'Categoría eliminada. Sus salones quedaron sin categoría.'
}
const MENSAJES_ERROR = {
  noExiste: 'El salón no existe',
  conEventos: 'No se puede dar de baja: el salón tiene eventos apartados de hoy en adelante.',
  catNombre: 'El nombre de la categoría es obligatorio (máximo 50 caracteres).',
  catRepetida: 'Ya existe una categoría con ese nombre.',
  catNoExiste: 'La categoría no existe.'
}

// Convierte el texto del formulario a numero. Acepta "2500", "2500.5" y "2500,50".
// Devuelve null si no es un precio valido mayor a 0 (hasta 5 enteros y 2 decimales).
function leerPrecio(valor) {
  const texto = String(valor == null ? '' : valor).trim().replace(',', '.')
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(texto)) return null
  const precio = Number(texto)
  return precio > 0 ? precio : null
}

// Garantia: cualquier monto desde $0, con hasta 2 decimales. Devuelve null si no es un numero valido.
// (8 enteros porque la columna es DECIMAL(10,2).)
function leerGarantia(valor) {
  const texto = String(valor == null ? '' : valor).trim().replace(',', '.')
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(texto)) return null
  return Number(texto)
}

// Lee y limpia lo que llega del formulario (todo queda como texto, para volver a mostrarlo igual)
function leerFormulario(body) {
  return {
    name: String(body.name || '').trim(),
    price: String(body.price || '').trim(),
    deposit_amount: String(body.deposit_amount == null ? '' : body.deposit_amount).trim(),
    capacity: String(body.capacity || '').trim(),
    included_bouncers: String(body.included_bouncers || '').trim(),
    furniture: String(body.furniture || '').trim(),
    category_id: String(body.category_id || '').trim(),
    // Brincolines que este salon puede ofrecer (casillas del formulario): lista de ids sin repetir
    permitidos: [...new Set([].concat(body.permitidos || []).map(Number))].filter((n) => Number.isInteger(n) && n > 0)
  }
}

// Validaciones en el SERVIDOR (las del navegador se pueden saltar)
async function validar(datos, idActual, errorFoto) {
  const errores = []

  if (!datos.name) errores.push('El nombre es obligatorio')
  else if (datos.name.length > 30) errores.push('El nombre no puede pasar de 30 caracteres')

  const precio = leerPrecio(datos.price)
  if (precio === null) errores.push('El precio debe ser un número mayor a 0, hasta 99999.99 y con máximo 2 decimales')

  const garantia = leerGarantia(datos.deposit_amount)
  if (garantia === null) errores.push('La garantía debe ser un número (puede ser 0) con máximo 2 decimales')

  const capacidad = Number(datos.capacity)
  if (!/^\d{1,3}$/.test(datos.capacity) || capacidad < 1 || capacidad > 500) {
    errores.push('La capacidad debe ser un número entero de 1 a 500 personas')
  }

  const brincolines = Number(datos.included_bouncers)
  if (!/^\d$/.test(datos.included_bouncers) || brincolines > 5) {
    errores.push('Los brincolines incluidos deben ser un número entero de 0 a 5')
  }

  // Un salon que incluye brincolines necesita al menos esa cantidad de brincolines permitidos
  // (no hay "todos por defecto": un brincolin grande no cabe en un salon chico). Con 0 incluidos no se marca nada.
  if (brincolines > 0 && datos.permitidos.length < brincolines) {
    errores.push('El salón incluye ' + brincolines + ' brincolín(es): marca al menos ' + brincolines +
                 ' en "Brincolines que se pueden elegir" (o pon 0 en brincolines incluidos).')
  }

  if (!datos.furniture) errores.push('Escribe el inmobiliario incluido (mesas, sillas, manteles, bocina, etc.)')
  else if (datos.furniture.length > 255) errores.push('El inmobiliario no puede pasar de 255 caracteres')

  // La categoria es opcional, pero si se elige debe existir
  if (datos.category_id) {
    const [cat] = await db.query('SELECT id FROM space_categories WHERE id = ?', [Number(datos.category_id)])
    if (cat.length === 0) errores.push('La categoría elegida no existe')
  }

  // Error de la foto (tipo o tamano): lo deja el middleware subirFoto en req.errorFoto
  if (errorFoto) errores.push(errorFoto)

  // Dos salones con el mismo nombre se confundirian en la agenda
  if (errores.length === 0) {
    const [repetido] = await db.query('SELECT id FROM spaces WHERE name = ? AND id <> ?', [datos.name, idActual])
    if (repetido.length > 0) errores.push('Ya existe un salón con ese nombre')
  }

  return { errores, precio, garantia, capacidad, brincolines }
}

// Si el formulario trae errores, la foto que se alcanzo a subir ya no sirve: se borra del disco
const descartarFotoSubida = (req) => { if (req.file) borrarFoto(req.file.filename) }

// Categorias para el selector del formulario
const listaCategorias = async () => {
  const [rows] = await db.query('SELECT id, name FROM space_categories ORDER BY name')
  return rows
}

// Brincolines activos para las casillas del formulario (con su categoria)
async function listaBrincolines() {
  const [rows] = await db.query(
    `SELECT b.id, b.name, b.measures, c.name AS categoria
       FROM bouncers b
       LEFT JOIN bouncer_categories c ON c.id = b.category_id
      WHERE b.active = 1
      ORDER BY b.name`
  )
  return rows
}

// Guarda los brincolines permitidos de un salon (tabla space_bouncers). Reemplaza la lista anterior.
// Sin ninguno marcado el salon no ofrece brincolines. 'cx' es la conexion de la transaccion.
async function guardarPermitidos(cx, idSalon, ids) {
  await cx.query('DELETE FROM space_bouncers WHERE space_id = ?', [idSalon])
  if (ids.length === 0) return
  const [validos] = await cx.query('SELECT id FROM bouncers WHERE id IN (?) AND active = 1', [ids])
  if (validos.length === 0) return
  await cx.query('INSERT INTO space_bouncers (space_id, bouncer_id) VALUES ?', [validos.map((v) => [idSalon, v.id])])
}


// ======================= CONFIGURACION DE SALONES (HU-25) =======================

// GET /espacios
// Muestra los salones con su paquete (foto, precio, capacidad, brincolines e inmobiliario).
// Los dados de baja se muestran al final y ya no se ofrecen al cajero.
exports.listar = async (req, res) => {
  const [salones] = await db.query(
    `SELECT s.id, s.name, s.capacity, s.price, s.deposit_amount, s.included_bouncers, s.furniture, s.image, s.active,
            c.name AS categoria
       FROM spaces s
       LEFT JOIN space_categories c ON c.id = s.category_id
      ORDER BY s.active DESC, s.capacity, s.name`
  )

  res.render('espacios', {
    salones,
    mensajeOk: MENSAJES_OK[req.query.ok] || '',
    mensajeError: MENSAJES_ERROR[req.query.error] || ''
  })
}

// GET /espacios/agregar
exports.mostrarAgregar = async (req, res) => {
  res.render('espacio-form', {
    modo: 'agregar',
    salon: { name: '', price: '', deposit_amount: '1000.00', capacity: '', included_bouncers: '1', furniture: 'Mesas, sillas, manteles, juegos y bocina', category_id: '', image: null, permitidos: [] },
    brincolines: await listaBrincolines(),
    categorias: await listaCategorias(),
    errores: []
  })
}

// POST /espacios/agregar  (multipart: pasa antes por subirFoto, que deja la foto en req.file)
exports.agregar = async (req, res) => {
  const datos = leerFormulario(req.body)
  const { errores, precio, garantia, capacidad, brincolines } = await validar(datos, 0, req.errorFoto)

  if (errores.length > 0) {
    descartarFotoSubida(req)
    return res.status(400).render('espacio-form', {
      modo: 'agregar', salon: { ...datos, image: null }, brincolines: await listaBrincolines(), categorias: await listaCategorias(), errores
    })
  }

  // El salon y sus brincolines permitidos se guardan juntos (o no se guarda nada)
  const cx = await db.getConnection()
  try {
    await cx.beginTransaction()
    const [nuevo] = await cx.query(
      `INSERT INTO spaces (name, capacity, price, deposit_amount, included_bouncers, furniture, image, category_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [datos.name, capacidad, precio, garantia, brincolines, datos.furniture, req.file ? req.file.filename : null,
       datos.category_id ? Number(datos.category_id) : null]
    )
    await guardarPermitidos(cx, nuevo.insertId, brincolines > 0 ? datos.permitidos : [])
    await cx.commit()
  } catch (error) {
    await cx.rollback()
    throw error
  } finally {
    cx.release()
  }
  res.redirect('/espacios?ok=creado')
}

// GET /espacios/editar/:id
exports.mostrarEditar = async (req, res) => {
  const [filas] = await db.query(
    'SELECT id, name, capacity, price, deposit_amount, included_bouncers, furniture, image, category_id FROM spaces WHERE id = ?',
    [Number(req.params.id)]
  )
  if (filas.length === 0) return res.redirect('/espacios?error=noExiste')

  const s = filas[0]
  const [permitidos] = await db.query('SELECT bouncer_id FROM space_bouncers WHERE space_id = ?', [s.id])
  res.render('espacio-form', {
    modo: 'editar',
    salon: {
      id: s.id,
      name: s.name,
      price: Number(s.price).toFixed(2),
      deposit_amount: Number(s.deposit_amount).toFixed(2),
      capacity: String(s.capacity),
      included_bouncers: String(s.included_bouncers),
      furniture: s.furniture,
      category_id: s.category_id || '',
      image: s.image,
      permitidos: permitidos.map((p) => p.bouncer_id)
    },
    brincolines: await listaBrincolines(),
    categorias: await listaCategorias(),
    errores: []
  })
}

// POST /espacios/editar/:id  (multipart)
exports.actualizar = async (req, res) => {
  const id = Number(req.params.id)
  const [existe] = await db.query('SELECT id, image FROM spaces WHERE id = ?', [id])
  if (existe.length === 0) {
    descartarFotoSubida(req)
    return res.redirect('/espacios?error=noExiste')
  }
  const fotoActual = existe[0].image

  const datos = leerFormulario(req.body)
  const { errores, precio, garantia, capacidad, brincolines } = await validar(datos, id, req.errorFoto)

  if (errores.length > 0) {
    descartarFotoSubida(req)
    return res.status(400).render('espacio-form', {
      modo: 'editar', salon: { ...datos, id, image: fotoActual }, brincolines: await listaBrincolines(), categorias: await listaCategorias(), errores
    })
  }

  // Foto nueva = reemplaza a la anterior. Casilla "quitar foto" = se queda sin foto.
  // Si no pasa ninguna de las dos, se conserva la actual.
  let foto = fotoActual
  if (req.file) foto = req.file.filename
  else if (req.body.quitar_foto === '1') foto = null

  // Cambiar el precio o la garantia NO altera eventos ya apartados: events.space_price y
  // events.deposit_amount guardan lo que valia el salon al apartar (igual que en brincolines)
  const cx = await db.getConnection()
  try {
    await cx.beginTransaction()
    await cx.query(
      `UPDATE spaces
          SET name = ?, price = ?, deposit_amount = ?, capacity = ?, included_bouncers = ?, furniture = ?, image = ?, category_id = ?
        WHERE id = ?`,
      [datos.name, precio, garantia, capacidad, brincolines, datos.furniture, foto,
       datos.category_id ? Number(datos.category_id) : null, id]
    )
    await guardarPermitidos(cx, id, brincolines > 0 ? datos.permitidos : [])
    await cx.commit()
  } catch (error) {
    await cx.rollback()
    throw error
  } finally {
    cx.release()
  }

  // Hasta que el UPDATE salio bien se borra del disco la foto vieja (si ya no se usa)
  if (fotoActual && fotoActual !== foto) borrarFoto(fotoActual)

  res.redirect('/espacios?ok=actualizado')
}


// ======================= ALTA Y BAJA =======================

// Baja LOGICA: el salon no se borra, solo deja de ofrecerse (los eventos viejos siguen
// apuntando a un salon que existe). No se puede dar de baja si tiene eventos de hoy en adelante.
exports.desactivar = async (req, res) => {
  const id = Number(req.params.id)
  const [existe] = await db.query('SELECT id FROM spaces WHERE id = ?', [id])
  if (existe.length === 0) return res.redirect('/espacios?error=noExiste')

  const [eventos] = await db.query(
    "SELECT id FROM events WHERE space_id = ? AND event_date >= ? AND status <> 'cancelado' LIMIT 1",
    [id, hoyMexico()]
  )
  if (eventos.length > 0) return res.redirect('/espacios?error=conEventos')

  await db.query('UPDATE spaces SET active = 0 WHERE id = ?', [id])
  res.redirect('/espacios?ok=desactivado')
}

exports.activar = async (req, res) => {
  const id = Number(req.params.id)
  const [resultado] = await db.query('UPDATE spaces SET active = 1 WHERE id = ?', [id])
  if (resultado.affectedRows === 0) return res.redirect('/espacios?error=noExiste')
  res.redirect('/espacios?ok=activado')
}


// ======================= CATEGORIAS DE SALONES =======================

// GET /espacios/categorias
exports.categorias = async (req, res) => {
  const [categorias] = await db.query(
    `SELECT c.id, c.name, COUNT(s.id) AS total
       FROM space_categories c
       LEFT JOIN spaces s ON s.category_id = c.id
      GROUP BY c.id, c.name
      ORDER BY c.name`
  )
  res.render('espacio-categorias', {
    categorias,
    sel: Number(req.query.sel) || 0, // categoria que se vuelve a seleccionar despues de guardar
    mensajeOk: MENSAJES_OK[req.query.ok] || '',
    mensajeError: MENSAJES_ERROR[req.query.error] || ''
  })
}

const leerNombreCategoria = (v) => String(v || '').trim().replace(/\s+/g, ' ')

// POST /espacios/categorias/agregar
exports.agregarCategoria = async (req, res) => {
  const nombre = leerNombreCategoria(req.body.name)
  if (!nombre || nombre.length > 50) return res.redirect('/espacios/categorias?error=catNombre')
  let nuevoId
  try {
    const [r] = await db.query('INSERT INTO space_categories (name) VALUES (?)', [nombre])
    nuevoId = r.insertId
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') return res.redirect('/espacios/categorias?error=catRepetida')
    throw e
  }
  res.redirect('/espacios/categorias?ok=catCreada&sel=' + nuevoId)
}

// POST /espacios/categorias/:id/editar
exports.editarCategoria = async (req, res) => {
  const nombre = leerNombreCategoria(req.body.name)
  if (!nombre || nombre.length > 50) return res.redirect('/espacios/categorias?error=catNombre')
  try {
    const [r] = await db.query('UPDATE space_categories SET name = ? WHERE id = ?', [nombre, Number(req.params.id)])
    if (r.affectedRows === 0) return res.redirect('/espacios/categorias?error=catNoExiste')
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') return res.redirect('/espacios/categorias?error=catRepetida')
    throw e
  }
  res.redirect('/espacios/categorias?ok=catActualizada&sel=' + Number(req.params.id))
}

// POST /espacios/categorias/:id/eliminar  (los salones quedan sin categoria: ON DELETE SET NULL)
exports.eliminarCategoria = async (req, res) => {
  const [r] = await db.query('DELETE FROM space_categories WHERE id = ?', [Number(req.params.id)])
  if (r.affectedRows === 0) return res.redirect('/espacios/categorias?error=catNoExiste')
  res.redirect('/espacios/categorias?ok=catEliminada')
}