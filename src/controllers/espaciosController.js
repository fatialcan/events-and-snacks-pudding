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
  activado: 'Salón activado'
}
const MENSAJES_ERROR = {
  noExiste: 'El salón no existe',
  conEventos: 'No se puede dar de baja: el salón tiene eventos apartados de hoy en adelante.'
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
    furniture: String(body.furniture || '').trim()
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

  if (!datos.furniture) errores.push('Escribe el inmobiliario incluido (mesas, sillas, manteles, bocina, etc.)')
  else if (datos.furniture.length > 255) errores.push('El inmobiliario no puede pasar de 255 caracteres')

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


// ======================= CONFIGURACION DE SALONES (HU-25) =======================

// GET /espacios
// Muestra los salones con su paquete (foto, precio, capacidad, brincolines e inmobiliario).
// Los dados de baja se muestran al final y ya no se ofrecen al cajero.
exports.listar = async (req, res) => {
  const [salones] = await db.query(
    `SELECT id, name, capacity, price, deposit_amount, included_bouncers, furniture, image, active
       FROM spaces
      ORDER BY active DESC, capacity, name`
  )

  res.render('espacios', {
    salones,
    mensajeOk: MENSAJES_OK[req.query.ok] || '',
    mensajeError: MENSAJES_ERROR[req.query.error] || ''
  })
}

// GET /espacios/agregar
exports.mostrarAgregar = (req, res) => {
  res.render('espacio-form', {
    modo: 'agregar',
    salon: { name: '', price: '', deposit_amount: '1000.00', capacity: '', included_bouncers: '1', furniture: 'Mesas, sillas, manteles, juegos y bocina', image: null },
    errores: []
  })
}

// POST /espacios/agregar  (multipart: pasa antes por subirFoto, que deja la foto en req.file)
exports.agregar = async (req, res) => {
  const datos = leerFormulario(req.body)
  const { errores, precio, garantia, capacidad, brincolines } = await validar(datos, 0, req.errorFoto)

  if (errores.length > 0) {
    descartarFotoSubida(req)
    return res.status(400).render('espacio-form', { modo: 'agregar', salon: { ...datos, image: null }, errores })
  }

  await db.query(
    `INSERT INTO spaces (name, capacity, price, deposit_amount, included_bouncers, furniture, image)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [datos.name, capacidad, precio, garantia, brincolines, datos.furniture, req.file ? req.file.filename : null]
  )
  res.redirect('/espacios?ok=creado')
}

// GET /espacios/editar/:id
exports.mostrarEditar = async (req, res) => {
  const [filas] = await db.query(
    'SELECT id, name, capacity, price, deposit_amount, included_bouncers, furniture, image FROM spaces WHERE id = ?',
    [Number(req.params.id)]
  )
  if (filas.length === 0) return res.redirect('/espacios?error=noExiste')

  const s = filas[0]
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
      image: s.image
    },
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
      modo: 'editar', salon: { ...datos, id, image: fotoActual }, errores
    })
  }

  // Foto nueva = reemplaza a la anterior. Casilla "quitar foto" = se queda sin foto.
  // Si no pasa ninguna de las dos, se conserva la actual.
  let foto = fotoActual
  if (req.file) foto = req.file.filename
  else if (req.body.quitar_foto === '1') foto = null

  // Cambiar el precio o la garantia NO altera eventos ya apartados: events.space_price y
  // events.deposit_amount guardan lo que valia el salon al apartar (igual que en brincolines)
  await db.query(
    `UPDATE spaces
        SET name = ?, price = ?, deposit_amount = ?, capacity = ?, included_bouncers = ?, furniture = ?, image = ?
      WHERE id = ?`,
    [datos.name, precio, garantia, capacidad, brincolines, datos.furniture, foto, id]
  )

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
    'SELECT id FROM events WHERE space_id = ? AND event_date >= ? LIMIT 1',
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