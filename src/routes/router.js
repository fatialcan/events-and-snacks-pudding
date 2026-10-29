const express = require('express')
const router = express.Router()
const authController = require('../controllers/authController')
const usersController = require('../controllers/usersController')
const menuController = require('../controllers/menuController')
const comandasController = require('../controllers/comandasController')
const { requireRole, requireArea } = require('../middlewares/authorization')

const { isAuthenticated } = authController


// solo el admin crea usuarios.
router.get('/login', authController.mostrarLogin)
router.post('/login', authController.login)
router.get('/logout', authController.logout)


// Inicio: todos los usuarios con sesion, pero primero se valida que tengan sesion (isAuthenticated)
router.get('/', isAuthenticated, (req, res) => res.render('index'))


// Usuarios (HU-01, HU-02): solo administrador
// Cadena: isAuthenticated -> requireRole -> controlador
const soloAdmin = [isAuthenticated, requireRole('administrador')]

router.get('/usuarios', soloAdmin, usersController.listar)
router.get('/usuarios/agregar', soloAdmin, usersController.mostrarAgregar)
router.post('/usuarios/agregar', soloAdmin, usersController.agregar)
router.get('/usuarios/editar/:id', soloAdmin, usersController.mostrarEditar)
router.post('/usuarios/editar/:id', soloAdmin, usersController.actualizar)
router.post('/usuarios/:id/desactivar', soloAdmin, usersController.desactivar)
router.post('/usuarios/:id/activar', soloAdmin, usersController.activar)

// Menu: solo administrador
router.get('/menu', soloAdmin, menuController.listar)
router.get('/menu/agregar', soloAdmin, menuController.mostrarAgregar)
router.post('/menu/agregar', soloAdmin, menuController.agregar)
router.get('/menu/editar/:id', soloAdmin, menuController.mostrarEditar)
router.post('/menu/editar/:id', soloAdmin, menuController.actualizar)
router.post('/menu/:id/desactivar', soloAdmin, menuController.desactivar)
router.post('/menu/:id/activar', soloAdmin, menuController.activar)

// Catalogos del menu: categorias, ingredientes y toppings
router.get('/menu/catalogos', soloAdmin, menuController.catalogos)
router.post('/menu/categorias/agregar', soloAdmin, menuController.agregarCategoria)
router.post('/menu/categorias/:id/estado', soloAdmin, menuController.estadoCategoria)
router.post('/menu/ingredientes/agregar', soloAdmin, menuController.agregarIngrediente)
router.post('/menu/ingredientes/:id/eliminar', soloAdmin, menuController.eliminarIngrediente)
router.post('/menu/toppings/agregar', soloAdmin, menuController.agregarTopping)
router.post('/menu/toppings/:id/precio', soloAdmin, menuController.precioTopping)
router.post('/menu/toppings/:id/estado', soloAdmin, menuController.estadoTopping)

// Modulos de los siguientes sprints. Por ahora muestran una pantalla
// "en construccion", pero sus PERMISOS ya se validan en el servidor
function modulo(titulo, icono, sprint) {
  return (req, res) => res.render('modulo', { titulo, icono, sprint })
}

const cajaComida = [isAuthenticated, requireArea('comida_rapida')]
router.get('/caja/comida-rapida', cajaComida, comandasController.mostrar)
router.post('/caja/comida-rapida/cobrar', cajaComida, comandasController.cobrar)
router.get('/comandas/:id/ticket.pdf', cajaComida, comandasController.ticket)

router.get('/caja/brincolines', isAuthenticated, requireArea('brincolines'),
  modulo('Renta de brincolines', 'bi-balloon-fill', 4))
router.get('/caja/espacios', isAuthenticated, requireArea('espacios'),
  modulo('Renta de espacios', 'bi-house-heart-fill', 5))
router.get('/cocina', isAuthenticated, requireRole('administrador', 'cocinero'),
  modulo('Cocina', 'bi-fire', 3))
router.get('/entregas', isAuthenticated, requireRole('administrador', 'mesero'),
  modulo('Entregas', 'bi-bag-check-fill', 3))

module.exports = router