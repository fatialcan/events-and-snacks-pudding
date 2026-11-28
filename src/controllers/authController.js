const jwt = require('jsonwebtoken')
const bcrypt = require('bcryptjs')
const conexion = require('../database/db')
const { promisify } = require('util')
const { construirMenu } = require('../middlewares/authorization')
const { contarPendientes } = require('../utils/cocina')
const { contarLimpieza } = require('../utils/limpieza')

// Version con promesas del pool: permite usar await en lugar de callbacks
const db = conexion.promise()

// Datos que se mandan a login.ejs para mostrar (o no) una alerta de SweetAlert
function vistaLogin(res, alerta) {
  return res.render('login', {
    alert: Boolean(alerta),
    alertTitle: alerta ? alerta.titulo : '',
    alertMessage: alerta ? alerta.mensaje : '',
    alertIcon: alerta ? alerta.icono : '',
    alertShowConfirmButton: true,
    timer: false,
    ruta: 'login'
  })
}

// mostrar login llama a vistaLogin con alerta = null (no hay mensaje)
exports.mostrarLogin = (req, res) => vistaLogin(res, null)

// Busca un usuario con su ROL (JOIN a roles) y sus AREAS (tabla user_areas).
// Se usa en cada peticion protegida para tener los permisos actualizados.
async function cargarUsuario(id) {
  const [rows] = await db.query(
    // consulta 1: para traer el usuario con su rol (JOIN a roles)
    `SELECT u.id, u.name, u.email, u.phone, u.active, r.name AS role
       FROM users u
       JOIN roles r ON r.id = u.role_id
      WHERE u.id = ?`,
    [id]
  )
  if (rows.length === 0) return null
  // el row
  const user = rows[0]
  const [areas] = await db.query(
    // consulta 2: para traer las areas del usuario (JOIN a user_areas y areas)
    `SELECT a.name
       FROM user_areas ua
       JOIN areas a ON a.id = ua.area_id
      WHERE ua.user_id = ?`,
    [id]
  )
  user.areas = areas.map((a) => a.name)
  return user
}


// Inicio de sesion 
exports.login = async (req, res) => {
  const email = (req.body.email || '').trim()
  const password = req.body.password || ''

  if (!email || !password) {
    return vistaLogin(res, { titulo: 'Advertencia', mensaje: 'Ingresa tu correo y contraseña', icono: 'info' })
  }

  // consulta a la BD para ver si el correo existe y obtener su hash de contraseña
  const [rows] = await db.query('SELECT id, password, active FROM users WHERE email = ?', [email])

  // Mismo mensaje si el correo no existe o la contraseña no coincide:
  // asi no se le revela a un intruso que correos estan registrados
  if (rows.length === 0 || !(await bcrypt.compare(password, rows[0].password))) {
    return vistaLogin(res, { titulo: 'Error', mensaje: 'Usuario y/o contraseña incorrectos', icono: 'error' })
  }

  // un usuario desactivado conserva su historial pero ya no puede entrar
  if (rows[0].active !== 1) {
    return vistaLogin(res, { titulo: 'Cuenta desactivada', mensaje: 'Tu usuario está desactivado. Contacta al administrador.', icono: 'warning' })
  }

  // se crea el jafete, un token JWT que contiene el id del usuario y expira en el tiempo configurado
  const token = jwt.sign({ id: rows[0].id }, process.env.JWT_SECRETO, {
    expiresIn: process.env.JWT_TIEMPO_EXPIRA
  })

  res.cookie('jwt', token, {
    expires: new Date(Date.now() + Number(process.env.JWT_COOKIE_EXPIRES) * 24 * 60 * 60 * 1000),
    httpOnly: true,     // JavaScript del navegador no puede leer la cookie
    sameSite: 'lax'     // no se envia desde formularios de otros sitios
  })
  return res.redirect('/')
}


// Middleware: ¿hay una sesion valida? (protege todas las rutas privadas)
exports.isAuthenticated = async (req, res, next) => {
  if (!req.cookies.jwt) return res.redirect('/login')

  try {
    // verifica que el token sea valido y no haya sido alterado (firma)
    const decodificada = await promisify(jwt.verify)(req.cookies.jwt, process.env.JWT_SECRETO)
    const user = await cargarUsuario(decodificada.id) //aqui se ejecutan las dos consultas a la BD para traer el usuario con su rol y areas

    // Si el admin lo desactivo mientras tenia la sesion abierta, se le saca
    if (!user || user.active !== 1) {
      res.clearCookie('jwt')
      return res.redirect('/login')
    }

    req.user = user
    // guarda en res.locals para que la vista pueda acceder a los datos del usuario y construir el menu
    res.locals.user = user
    res.locals.menu = construirMenu(user)
    // burbujas rojas del menu: cocina y limpieza (+ aviso de reparado en Garantias)
    res.locals.cuentas = { ...(await contarPendientes(user)), ...(await contarLimpieza(user)) }
    res.locals.rutaActual = req.path
    return next()
  } catch (error) {
    // Token vencido o alterado
    res.clearCookie('jwt')
    return res.redirect('/login')
  }
}


// Cierre de sesion 
exports.logout = (req, res) => {
  res.clearCookie('jwt')
  return res.redirect('/login')
}