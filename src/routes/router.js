const express = require('express')
const router = express.Router()
const authController = require('../controllers/authController')
const usersController = require('../controllers/usersController')
const menuController = require('../controllers/menuController')
const comandasController = require('../controllers/comandasController')
const cocinaController = require('../controllers/cocinaController')
const entregasController = require('../controllers/entregasController')
const solicitudesController = require('../controllers/SolicitudesController')
const ofertasController = require('../controllers/ofertasController')
const cajaController = require('../controllers/cajaController')
const corteController = require('../controllers/corteController')
const { subirFoto } = require('../middlewares/uploadPlatillo')
const brincolinesController = require('../controllers/brincolinesController')
const rentaBrincolinesController = require('../controllers/rentaBrincolinesController')
const { requireRole, requireArea } = require('../middlewares/authorization')
const { subirFoto: subirFotoBrincolin } = require('../middlewares/uploadBrincolin')
const movimientosController = require('../controllers/movimientosController')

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
router.get('/menu/agregar', soloAdmin, subirFoto, menuController.mostrarAgregar)
router.post('/menu/agregar', soloAdmin, menuController.agregar)
router.get('/menu/editar/:id', soloAdmin, subirFoto, menuController.mostrarEditar)
router.post('/menu/editar/:id', soloAdmin, menuController.actualizar)
router.post('/menu/:id/desactivar', soloAdmin, menuController.desactivar)
router.post('/menu/:id/activar', soloAdmin, menuController.activar)

// Brincolines: solo administrador
router.get('/brincolines', soloAdmin, brincolinesController.listar)
router.get('/brincolines/agregar', soloAdmin, brincolinesController.mostrarAgregar)
router.post('/brincolines/agregar', soloAdmin, subirFotoBrincolin, brincolinesController.agregar)
router.get('/brincolines/editar/:id', soloAdmin, brincolinesController.mostrarEditar)
router.post('/brincolines/editar/:id', soloAdmin, subirFotoBrincolin, brincolinesController.actualizar)
router.post('/brincolines/:id/desactivar', soloAdmin, brincolinesController.desactivar)
router.post('/brincolines/:id/activar', soloAdmin, brincolinesController.activar)

// Ofertas y platillos de temporada: solo administrador
router.get('/ofertas', soloAdmin, ofertasController.listar)
router.post('/ofertas/agregar', soloAdmin, ofertasController.agregar)
router.post('/ofertas/:id/desactivar', soloAdmin, ofertasController.desactivar)
router.post('/ofertas/:id/activar', soloAdmin, ofertasController.activar)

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

// fondo de caja, movimientos, apertura y cierre de caja.
const miCaja = [isAuthenticated, requireRole('cajero', 'administrador')]
router.get('/caja', miCaja, cajaController.mostrar)
router.post('/caja/abrir', miCaja, cajaController.abrir)
router.get('/corte', miCaja, corteController.previa)
router.post('/corte', miCaja, corteController.cerrar)
router.get('/cortes/:id', soloAdmin, corteController.detalle)
router.get('/cortes', soloAdmin, corteController.listar)

// Movimientos de dinero: solo administrador
router.get('/movimientos', soloAdmin, movimientosController.mostrar)
router.post('/movimientos', soloAdmin, movimientosController.registrar)

const cajaComida = [isAuthenticated, requireArea('comida_rapida')]
router.get('/caja/comida-rapida', cajaComida, comandasController.mostrar)
router.post('/caja/comida-rapida/cobrar', cajaComida, comandasController.cobrar)
router.get('/comandas/:id/ticket.pdf', cajaComida, comandasController.ticket)

// sprint 3: solicitar cancelacion de comanda. Solo cajero de comida rapida puede solicitarla
router.post('/comandas/:id/solicitar-cancelacion', cajaComida, solicitudesController.solicitarCancelacion)

// Solicitudes de cancelación (HU-10): solo administrador
router.get('/solicitudes', soloAdmin, solicitudesController.listar)
router.post('/solicitudes/:id/aprobar', soloAdmin, solicitudesController.aprobar)
router.post('/solicitudes/:id/rechazar', soloAdmin, solicitudesController.rechazar)

const cocina = [isAuthenticated, requireRole('administrador', 'cocinero')]
router.get('/cocina', cocina, cocinaController.mostrar)
router.post('/cocina/:id/iniciar', cocina, cocinaController.iniciar)
router.post('/cocina/:id/lista', cocina, cocinaController.lista)

const mesero = [isAuthenticated, requireRole('administrador', 'mesero')]
router.get('/entregas', mesero, entregasController.mostrar)
router.post('/entregas/:id/entregar', mesero, entregasController.entregar)

// Renta de un brincolin (HU-21) y contrato en PDF (HU-22)
const cajaBrincolines = [isAuthenticated, requireArea('brincolines')]
router.get('/caja/brincolines', cajaBrincolines, rentaBrincolinesController.agenda)
router.get('/caja/brincolines/rentas/:id', cajaBrincolines, rentaBrincolinesController.verRenta)
router.get('/caja/brincolines/rentas/:id/contrato.pdf', cajaBrincolines, rentaBrincolinesController.contrato)
router.get('/caja/brincolines/:id/rentar', cajaBrincolines, rentaBrincolinesController.mostrarRentar)
router.post('/caja/brincolines/:id/rentar', cajaBrincolines, rentaBrincolinesController.rentar)

router.get('/caja/espacios', isAuthenticated, requireArea('espacios'),
  modulo('Renta de espacios', 'bi-house-heart-fill', 5))


module.exports = router