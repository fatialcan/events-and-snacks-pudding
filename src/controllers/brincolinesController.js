const conexion = require('../database/db')
const { hoyMexico } = require('../utils/fechas')
const { borrarFoto } = require('../middlewares/uploadBrincolin')

// Version con promesas del pool, igual que en los demas controladores
const db = conexion.promise()

// Mensajes que se muestran despues de una accion (llegan en la URL: ?ok=creado)
const MENSAJES_OK = {
  creado: 'Brincolín registrado correctamente',
  actualizado: 'Cambios guardados',
  desactivado: 'Brincolín dado de baja',
  activado: 'Brincolín activado',
  catCreada: 'Categoría creada',
  catActualizada: 'Categoría actualizada',
  catEliminada: 'Categoría eliminada. Sus brincolines quedaron sin categoría.'
}
const MENSAJES_ERROR = {
  noExiste: 'El brincolín no existe',
  ocupado: 'No se puede dar de baja: el brincolín está rentado, en verificación o en limpieza.',
  conRentas: 'No se puede dar de baja: tiene rentas o eventos agendados de hoy en adelante.',
  catNombre: 'El nombre de la categoría es obligatorio (máximo 50 caracteres).',
  catRepetida: 'Ya existe una categoría con ese nombre.',
  catNoExiste: 'La categoría no existe.'
}

// Estado FISICO del brincolin (bouncers.status). Las fechas ocupadas viven en bouncer_bookings.
const ETIQUETAS_ESTADO = {
  disponible: 'Disponible',
  rentado: 'Rentado',
  en_verificacion: 'En verificación',
  en_limpieza: 'En limpieza',
  danado: 'Dañado'
}

// Convierte el texto del formulario a numero. Acepta "350", "350.5" y "350,50".
// Devuelve null si no es un precio valido mayor a 0 (DECIMAL(10,2): hasta 5 enteros y 2 decimales).
function leerPrecio(valor) {
  const texto = String(valor == null ? '' : valor).trim().replace(',', '.')
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(texto)) return null
  const precio = Number(texto)
  return precio > 0 ? precio : null
}

// Una medida en metros: numero mayor a 0, hasta 2 enteros y 2 decimales ("4", "2.5", "3,5")
const limpiarMedida = (v) => String(v == null ? '' : v).trim().replace(',', '.')
const medidaValida = (v) => /^\d{1,2}(\.\d{1,2})?$/.test(v) && Number(v) > 0

// El formulario captura ancho, largo y alto por separado; en la BD se guarda como un solo texto
// "4 × 4 × 3 m" (columna measures). Si alguna medida no es valida, measures queda vacio y la
// validacion avisa. Ancho, largo y alto se devuelven aparte para volver a pintar el formulario.
function leerMedidas(body) {
  const ancho = limpiarMedida(body.ancho)
  const largo = limpiarMedida(body.largo)
  const alto = limpiarMedida(body.alto)
  const todasValidas = medidaValida(ancho) && medidaValida(largo) && medidaValida(alto)
  return { ancho, largo, alto, measures: todasValidas ? `${ancho} × ${largo} × ${alto} m` : '' }
}

// Al editar, separa el texto guardado ("4 × 4 × 3 m", "3x4x3"...) en sus tres medidas
function separarMedidas(texto) {
  const m = String(texto || '').replace(/,/g, '.').match(
    /(\d+(?:\.\d+)?)\s*[x×X]\s*(\d+(?:\.\d+)?)\s*[x×X]\s*(\d+(?:\.\d+)?)/
  )
  return m ? { ancho: m[1], largo: m[2], alto: m[3] } : { ancho: '', largo: '', alto: '' }
}

// Lee y limpia lo que llega del formulario (todo queda como texto, para volver a mostrarlo igual)
function leerFormulario(body) {
  return {
    name: String(body.name || '').trim(),
    ...leerMedidas(body),
    motors: String(body.motors || '').trim(),
    install_requirements: String(body.install_requirements || '').trim(),
    price: String(body.price || '').trim(),
    category_id: String(body.category_id || '').trim()
  }
}

// Validaciones en el SERVIDOR (las del navegador se pueden saltar)
async function validar(datos, idActual, errorFoto) {
  const errores = []

  if (!datos.name) errores.push('El nombre es obligatorio')
  else if (datos.name.length > 100) errores.push('El nombre no puede pasar de 100 caracteres')

  if (!datos.measures) errores.push('Escribe el ancho, el largo y el alto en metros (números mayores a 0, ej. 4, 4 y 3)')

  const motores = Number(datos.motors)
  if (!/^\d{1,2}$/.test(datos.motors) || motores < 1 || motores > 10) {
    errores.push('Los motores deben ser un número entero de 1 a 10')
  }

  if (!datos.install_requirements) errores.push('Escribe los requisitos de instalación (espacio, toma de corriente, etc.)')
  else if (datos.install_requirements.length > 255) errores.push('Los requisitos de instalación no pueden pasar de 255 caracteres')

  const precio = leerPrecio(datos.price)
  if (precio === null) errores.push('El precio por día debe ser un número mayor a 0, hasta 99999.99 y con máximo 2 decimales')

  if (datos.category_id) {
    const [cat] = await db.query('SELECT id FROM bouncer_categories WHERE id = ?', [Number(datos.category_id)])
    if (cat.length === 0) errores.push('La categoría elegida no existe')
  }

  if (errorFoto) errores.push(errorFoto)

  // Dos brincolines con el mismo nombre se confundirian en la agenda
  if (errores.length === 0) {
    const [repetido] = await db.query('SELECT id FROM bouncers WHERE name = ? AND id <> ?', [datos.name, idActual])
    if (repetido.length > 0) errores.push('Ya existe un brincolín con ese nombre')
  }

  return { errores, precio, motores }
}

// Si el formulario trae errores, la foto que se alcanzo a subir ya no sirve: se borra del disco
const descartarFotoSubida = (req) => { if (req.file) borrarFoto(req.file.filename) }

// Categorias para el selector del formulario
const listaCategorias = async () => {
  const [rows] = await db.query('SELECT id, name FROM bouncer_categories ORDER BY name')
  return rows
}


// ======================= INVENTARIO (HU-19) =======================

// GET /brincolines?estado=activos|inactivos|todos
exports.listar = async (req, res) => {
  const filtroEstado = ['activos', 'inactivos'].includes(req.query.estado) ? req.query.estado : 'todos'

  let where = ''
  if (filtroEstado === 'activos') where = 'WHERE b.active = 1'
  if (filtroEstado === 'inactivos') where = 'WHERE b.active = 0'

  const [brincolines] = await db.query(
    `SELECT b.id, b.name, b.measures, b.motors, b.install_requirements, b.price, b.image, b.status, b.active,
            c.name AS categoria
       FROM bouncers b
       LEFT JOIN bouncer_categories c ON c.id = b.category_id
       ${where}
      ORDER BY b.active DESC, b.name`
  )

  res.render('brincolines', {
    brincolines,
    filtroEstado,
    etiquetasEstado: ETIQUETAS_ESTADO,
    mensajeOk: MENSAJES_OK[req.query.ok] || '',
    mensajeError: MENSAJES_ERROR[req.query.error] || ''
  })
}

exports.mostrarAgregar = async (req, res) => {
  res.render('brincolin-form', {
    modo: 'agregar',
    brincolin: { name: '', ancho: '', largo: '', alto: '', measures: '', motors: '', install_requirements: '', price: '', image: null, category_id: '' },
    categorias: await listaCategorias(),
    errores: []
  })
}

// POST /brincolines/agregar  (multipart: pasa antes por subirFoto, que deja la foto en req.file)
exports.agregar = async (req, res) => {
  const datos = leerFormulario(req.body)
  const { errores, precio, motores } = await validar(datos, 0, req.errorFoto)

  if (errores.length > 0) {
    descartarFotoSubida(req)
    return res.status(400).render('brincolin-form', {
      modo: 'agregar', brincolin: { ...datos, image: null }, categorias: await listaCategorias(), errores
    })
  }

  // status y active no se capturan: nace 'disponible' y activo (valores por defecto de la tabla)
  await db.query(
    `INSERT INTO bouncers (name, measures, motors, install_requirements, price, image, category_id)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [datos.name, datos.measures, motores, datos.install_requirements, precio,
     req.file ? req.file.filename : null, datos.category_id ? Number(datos.category_id) : null]
  )
  res.redirect('/brincolines?ok=creado')
}

exports.mostrarEditar = async (req, res) => {
  const [rows] = await db.query(
    'SELECT id, name, measures, motors, install_requirements, price, image, category_id FROM bouncers WHERE id = ?',
    [Number(req.params.id)]
  )
  if (rows.length === 0) return res.redirect('/brincolines?error=noExiste')

  const b = rows[0]
  res.render('brincolin-form', {
    modo: 'editar',
    brincolin: { ...b, ...separarMedidas(b.measures), motors: String(b.motors), price: Number(b.price).toFixed(2), category_id: b.category_id || '' },
    categorias: await listaCategorias(),
    errores: []
  })
}

// POST /brincolines/editar/:id  (multipart)
exports.actualizar = async (req, res) => {
  const id = Number(req.params.id)
  const [existe] = await db.query('SELECT id, image FROM bouncers WHERE id = ?', [id])
  if (existe.length === 0) {
    descartarFotoSubida(req)
    return res.redirect('/brincolines?error=noExiste')
  }
  const fotoActual = existe[0].image

  const datos = leerFormulario(req.body)
  const { errores, precio, motores } = await validar(datos, id, req.errorFoto)

  if (errores.length > 0) {
    descartarFotoSubida(req)
    return res.status(400).render('brincolin-form', {
      modo: 'editar', brincolin: { ...datos, id, image: fotoActual }, categorias: await listaCategorias(), errores
    })
  }

  // Foto nueva = reemplaza a la anterior. Casilla "quitar foto" = se queda sin foto.
  // Si no pasa ninguna de las dos, se conserva la actual.
  let foto = fotoActual
  if (req.file) foto = req.file.filename
  else if (req.body.quitar_foto === '1') foto = null

  // Cambiar el precio NO altera rentas pasadas: bouncer_rentals guarda el precio al rentar
  await db.query(
    `UPDATE bouncers
        SET name = ?, measures = ?, motors = ?, install_requirements = ?, price = ?, image = ?, category_id = ?
      WHERE id = ?`,
    [datos.name, datos.measures, motores, datos.install_requirements, precio, foto,
     datos.category_id ? Number(datos.category_id) : null, id]
  )

  // Hasta que el UPDATE salio bien se borra del disco la foto vieja (si ya no se usa)
  if (fotoActual && fotoActual !== foto) borrarFoto(fotoActual)

  res.redirect('/brincolines?ok=actualizado')
}


// ======================= ALTA Y BAJA =======================

// Baja LOGICA: el brincolin no se borra, solo deja de ofrecerse (las rentas viejas siguen
// apuntando a un brincolin que existe). No se puede dar de baja si esta en uso o agendado.
exports.desactivar = async (req, res) => {
  const id = Number(req.params.id)

  const cx = await db.getConnection()
  try {
    await cx.beginTransaction()

    // FOR UPDATE: bloquea la fila del brincolin. Cuando exista la renta (HU-21) tambien debe
    // bloquearla, asi no se puede dar de baja y rentar el mismo brincolin al mismo tiempo.
    const [filas] = await cx.query('SELECT id, status FROM bouncers WHERE id = ? FOR UPDATE', [id])
    if (filas.length === 0) {
      await cx.rollback()
      return res.redirect('/brincolines?error=noExiste')
    }
    if (['rentado', 'en_verificacion', 'en_limpieza'].includes(filas[0].status)) {
      await cx.rollback()
      return res.redirect('/brincolines?error=ocupado')
    }

    // Agenda de hoy en adelante: rentas que siguen vivas y eventos de salon
    const [agendado] = await cx.query(
      `SELECT COUNT(*) AS total
         FROM bouncer_bookings bk
         LEFT JOIN bouncer_rentals r ON r.id = bk.rental_id
        WHERE bk.bouncer_id = ? AND bk.booking_date >= ?
          AND (bk.rental_id IS NULL OR r.status NOT IN ('cancelada', 'finalizada'))`,
      [id, hoyMexico()]
    )
    if (agendado[0].total > 0) {
      await cx.rollback()
      return res.redirect('/brincolines?error=conRentas')
    }

    await cx.query('UPDATE bouncers SET active = 0 WHERE id = ?', [id])
    await cx.commit()
    return res.redirect('/brincolines?ok=desactivado')
  } catch (error) {
    await cx.rollback()
    throw error
  } finally {
    cx.release()
  }
}

exports.activar = async (req, res) => {
  const [result] = await db.query('UPDATE bouncers SET active = 1 WHERE id = ?', [Number(req.params.id)])
  if (result.affectedRows === 0) return res.redirect('/brincolines?error=noExiste')
  res.redirect('/brincolines?ok=activado')
}


// ======================= CATEGORIAS DE BRINCOLINES =======================

// GET /brincolines/categorias
exports.categorias = async (req, res) => {
  const [categorias] = await db.query(
    `SELECT c.id, c.name, COUNT(b.id) AS total
       FROM bouncer_categories c
       LEFT JOIN bouncers b ON b.category_id = c.id
      GROUP BY c.id, c.name
      ORDER BY c.name`
  )
  res.render('brincolin-categorias', {
    categorias,
    sel: Number(req.query.sel) || 0, // categoria que se vuelve a seleccionar despues de guardar
    mensajeOk: MENSAJES_OK[req.query.ok] || '',
    mensajeError: MENSAJES_ERROR[req.query.error] || ''
  })
}

const leerNombreCategoria = (v) => String(v || '').trim().replace(/\s+/g, ' ')

// POST /brincolines/categorias/agregar
exports.agregarCategoria = async (req, res) => {
  const nombre = leerNombreCategoria(req.body.name)
  if (!nombre || nombre.length > 50) return res.redirect('/brincolines/categorias?error=catNombre')
  let nuevoId
  try {
    const [r] = await db.query('INSERT INTO bouncer_categories (name) VALUES (?)', [nombre])
    nuevoId = r.insertId
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') return res.redirect('/brincolines/categorias?error=catRepetida')
    throw e
  }
  res.redirect('/brincolines/categorias?ok=catCreada&sel=' + nuevoId)
}

// POST /brincolines/categorias/:id/editar
exports.editarCategoria = async (req, res) => {
  const nombre = leerNombreCategoria(req.body.name)
  if (!nombre || nombre.length > 50) return res.redirect('/brincolines/categorias?error=catNombre')
  try {
    const [r] = await db.query('UPDATE bouncer_categories SET name = ? WHERE id = ?', [nombre, Number(req.params.id)])
    if (r.affectedRows === 0) return res.redirect('/brincolines/categorias?error=catNoExiste')
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') return res.redirect('/brincolines/categorias?error=catRepetida')
    throw e
  }
  res.redirect('/brincolines/categorias?ok=catActualizada&sel=' + Number(req.params.id))
}

// POST /brincolines/categorias/:id/eliminar  (los brincolines quedan sin categoria: ON DELETE SET NULL)
exports.eliminarCategoria = async (req, res) => {
  const [r] = await db.query('DELETE FROM bouncer_categories WHERE id = ?', [Number(req.params.id)])
  if (r.affectedRows === 0) return res.redirect('/brincolines/categorias?error=catNoExiste')
  res.redirect('/brincolines/categorias?ok=catEliminada')
}