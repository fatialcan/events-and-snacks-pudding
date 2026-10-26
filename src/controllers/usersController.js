const bcrypt = require('bcryptjs')
const conexion = require('../database/db')

// Version con promesas del pool, igual que en authController
const db = conexion.promise()

// Mensajes que se muestran despues de una accion (llegan en la URL: ?ok=creado)
const MENSAJES_OK = {
  creado: 'Usuario registrado correctamente',
  actualizado: 'Cambios guardados',
  desactivado: 'Usuario desactivado',
  activado: 'Usuario activado'
}
const MENSAJES_ERROR = {
  propio: 'No puedes desactivar tu propia cuenta',
  ultimoAdmin: 'Debe quedar al menos un administrador activo',
  noExiste: 'El usuario no existe'
}

// Catalogos para los formularios y filtros (roles y areas)
async function cargarCatalogos() {
  const [roles] = await db.query('SELECT id, name FROM roles ORDER BY id')
  const [areas] = await db.query('SELECT id, name FROM areas ORDER BY id')
  return { roles, areas }
}

// Lee y limpia lo que llega del formulario
function leerFormulario(body) {
  return {
    name: (body.name || '').trim(),
    email: (body.email || '').trim().toLowerCase(),
    phone: (body.phone || '').trim(),
    password: body.password || '',
    role_id: Number(body.role_id),
    areas: normalizarAreas(body.areas)
  }
}

// Las casillas "areas" llegan como texto (una marcada), arreglo (varias) o nada
function normalizarAreas(valor) {
  if (!valor) return []
  const lista = Array.isArray(valor) ? valor : [valor]
  return [...new Set(lista.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
}

// Validaciones del formulario. Se hacen en el SERVIDOR (requisito de seguridad):
// las del navegador se pueden saltar facilmente.
async function validar(datos, { esNuevo, roles, areas }) {
  const errores = []

  if (!datos.name) errores.push('El nombre es obligatorio')
  else if (datos.name.length > 100) errores.push('El nombre no puede pasar de 100 caracteres')

  if (!datos.email) errores.push('El correo es obligatorio')
  else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(datos.email)) errores.push('El correo no tiene un formato válido')

  if (datos.phone && !/^[0-9+()\-\s]{7,20}$/.test(datos.phone)) {
    errores.push('El teléfono solo puede tener números, espacios, +, - y paréntesis (7 a 20 caracteres)')
  }

  if (esNuevo && !datos.password) errores.push('La contraseña es obligatoria')
  if (datos.password && datos.password.length < 6) errores.push('La contraseña debe tener al menos 6 caracteres')

  const rol = roles.find((r) => r.id === datos.role_id)
  if (!rol) errores.push('Selecciona un rol válido')

  // Regla de negocio (HU-01): un cajero debe tener al menos un area.
  if (rol && rol.name === 'cajero') {
    if (datos.areas.length === 0) errores.push('Un cajero debe tener al menos un área asignada')
    if (datos.areas.some((id) => !areas.find((a) => a.id === id))) errores.push('Área no válida')
  }

  return { errores, rol }
}

// ¿Cuantos administradores activos hay sin contar a este usuario?
async function otrosAdminsActivos(idExcluido) {
  const [rows] = await db.query(
    `SELECT COUNT(*) AS total
       FROM users u JOIN roles r ON r.id = u.role_id
      WHERE r.name = 'administrador' AND u.active = 1 AND u.id <> ?`,
    [idExcluido]
  )
  return rows[0].total
}

// Consultar usuarios (con filtros por rol y estado)
exports.listar = async (req, res) => {
  // Filtros que llegan en la URL: /usuarios?rol=cajero&estado=activos
  const filtroRol = req.query.rol || ''
  const filtroEstado = req.query.estado || 'todos'

  // El WHERE se arma segun los filtros. Los valores van como "?" (parametros)
  // para evitar inyeccion SQL; nunca se pegan directo en el texto de la consulta.
  const condiciones = []
  const parametros = []
  if (filtroRol) { condiciones.push('r.name = ?'); parametros.push(filtroRol) }
  if (filtroEstado === 'activos') condiciones.push('u.active = 1')
  if (filtroEstado === 'inactivos') condiciones.push('u.active = 0')
  const where = condiciones.length ? 'WHERE ' + condiciones.join(' AND ') : ''

  const [usuarios] = await db.query(
    // Consulta SQL para obtener los usuarios con sus roles y areas
    `SELECT u.id, u.name, u.email, u.phone, u.active, u.created_at,
            r.name AS role,
            GROUP_CONCAT(a.name ORDER BY a.id SEPARATOR ',') AS areas
       FROM users u
       JOIN roles r ON r.id = u.role_id
       LEFT JOIN user_areas ua ON ua.user_id = u.id
       LEFT JOIN areas a ON a.id = ua.area_id
       ${where}
      GROUP BY u.id
      ORDER BY u.active DESC, u.name`,
    parametros
  )
  const { roles } = await cargarCatalogos()

  res.render('usuarios', {
    usuarios,
    roles,
    filtroRol,
    filtroEstado,
    mensajeOk: MENSAJES_OK[req.query.ok] || '',
    mensajeError: MENSAJES_ERROR[req.query.error] || ''
  })
}

// Mostrar formulario para agregar un usuario nuevo
exports.mostrarAgregar = async (req, res) => {
  const catalogos = await cargarCatalogos()
  res.render('usuario-form', {
    ...catalogos,
    modo: 'agregar',
    usuario: { name: '', email: '', phone: '', role_id: '', areas: [] },
    errores: []
  })
}

exports.agregar = async (req, res) => {
  const catalogos = await cargarCatalogos()
  const datos = leerFormulario(req.body)
  const { errores, rol } = await validar(datos, { esNuevo: true, ...catalogos })

  if (errores.length === 0) {
    const [existe] = await db.query('SELECT id FROM users WHERE email = ?', [datos.email])
    if (existe.length > 0) errores.push('Ya existe un usuario con ese correo')
  }
  if (errores.length > 0) {
    return res.status(400).render('usuario-form', { ...catalogos, modo: 'agregar', usuario: datos, errores })
  }

  const passHash = await bcrypt.hash(datos.password, 8)

  // TRANSACCION: el usuario y sus areas se guardan juntos o no se guarda nada.
  // Se usa UNA conexion del pool para que todas las consultas esten en la misma transaccion.
  const cx = await db.getConnection()
  try {
    await cx.beginTransaction()
    const [result] = await cx.query('INSERT INTO users SET ?', {
      role_id: datos.role_id,
      name: datos.name,
      email: datos.email,
      phone: datos.phone || null,
      password: passHash
    })
    if (rol.name === 'cajero') {
      for (const areaId of datos.areas) {
        await cx.query('INSERT INTO user_areas (user_id, area_id) VALUES (?, ?)', [result.insertId, areaId])
      }
    }
    await cx.commit()
  } catch (error) {
    await cx.rollback()
    if (error.code === 'ER_DUP_ENTRY') {
      return res.status(400).render('usuario-form', {
        ...catalogos, modo: 'agregar', usuario: datos, errores: ['Ya existe un usuario con ese correo']
      })
    }
    throw error
  } finally {
    cx.release() // devuelve la conexion al pool
  }

  res.redirect('/usuarios?ok=creado')
}

// Mostrar formulario de edición de un usuario
exports.mostrarEditar = async (req, res) => {
  const id = Number(req.params.id)
  const [rows] = await db.query('SELECT id, name, email, phone, role_id, active FROM users WHERE id = ?', [id])
  if (rows.length === 0) return res.redirect('/usuarios?error=noExiste')

  const [areas] = await db.query('SELECT area_id FROM user_areas WHERE user_id = ?', [id])
  const usuario = { ...rows[0], areas: areas.map((a) => a.area_id) }
  const catalogos = await cargarCatalogos()

  res.render('usuario-form', { ...catalogos, modo: 'editar', usuario, errores: [] })
}

// actualizar un usuario existente
exports.actualizar = async (req, res) => {
  const id = Number(req.params.id)
  const [actual] = await db.query(
    'SELECT u.id, u.active, r.name AS role FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?',
    [id]
  )
  if (actual.length === 0) return res.redirect('/usuarios?error=noExiste')

  const catalogos = await cargarCatalogos()
  const datos = { ...leerFormulario(req.body), id }
  const { errores, rol } = await validar(datos, { esNuevo: false, ...catalogos })

  if (errores.length === 0) {
    const [existe] = await db.query('SELECT id FROM users WHERE email = ? AND id <> ?', [datos.email, id])
    if (existe.length > 0) errores.push('Ya existe otro usuario con ese correo')

    // No se puede quitar el rol de administrador al ultimo administrador activo
    const dejaDeSerAdmin = actual[0].role === 'administrador' && rol.name !== 'administrador'
    if (dejaDeSerAdmin && actual[0].active === 1 && (await otrosAdminsActivos(id)) === 0) {
      errores.push('Debe quedar al menos un administrador activo: no puedes cambiarle el rol')
    }
  }
  if (errores.length > 0) {
    return res.status(400).render('usuario-form', { ...catalogos, modo: 'editar', usuario: datos, errores })
  }

  const cambios = {
    name: datos.name,
    email: datos.email,
    phone: datos.phone || null,
    role_id: datos.role_id
  }
  // La contraseña solo cambia si se escribio una nueva
  if (datos.password) cambios.password = await bcrypt.hash(datos.password, 8)

  const cx = await db.getConnection()
  try {
    await cx.beginTransaction()
    await cx.query('UPDATE users SET ? WHERE id = ?', [cambios, id])
    // Se reemplazan las areas: se borran todas y se insertan las marcadas.
    // Si ya no es cajero, simplemente quedan sin areas.
    await cx.query('DELETE FROM user_areas WHERE user_id = ?', [id])
    if (rol.name === 'cajero') {
      for (const areaId of datos.areas) {
        await cx.query('INSERT INTO user_areas (user_id, area_id) VALUES (?, ?)', [id, areaId])
      }
    }
    await cx.commit()
  } catch (error) {
    await cx.rollback()
    throw error
  } finally {
    cx.release()
  }

  res.redirect('/usuarios?ok=actualizado')
}

//Desactivar / activar (nunca se borra: se conserva el historial)
exports.desactivar = async (req, res) => {
  const id = Number(req.params.id)
  if (id === req.user.id) return res.redirect('/usuarios?error=propio')

  const [rows] = await db.query(
    'SELECT u.id, r.name AS role FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?',
    [id]
  )
  if (rows.length === 0) return res.redirect('/usuarios?error=noExiste')
  if (rows[0].role === 'administrador' && (await otrosAdminsActivos(id)) === 0) {
    return res.redirect('/usuarios?error=ultimoAdmin')
  }

  await db.query('UPDATE users SET active = 0 WHERE id = ?', [id])
  res.redirect('/usuarios?ok=desactivado')
}

exports.activar = async (req, res) => {
  const id = Number(req.params.id)
  const [result] = await db.query('UPDATE users SET active = 1 WHERE id = ?', [id])
  if (result.affectedRows === 0) return res.redirect('/usuarios?error=noExiste')
  res.redirect('/usuarios?ok=activado')
}