const express = require('express')
const router = express.Router()
const authController = require('../controllers/authController')
const usersController = require('../controllers/usersController')
const { requireRole, requireArea } = require('../middlewares/authorization')

const { isAuthenticated } = authController


// solo el admin crea usuarios.
router.get('/login', authController.mostrarLogin)
router.post('/login', authController.login)
router.get('/logout', authController.logout)


// Inicio: todos los usuarios con sesion
router.get('/', isAuthenticated, (req, res) => res.render('index'))


// Usuarios (HU-01, HU-02): solo administrador
// Cadena: isAuthenticated -> requireRole -> controlador
const soloAdmin = [isAuthenticated, requireRole('administrador')]

router.get('/usuarios', soloAdmin, usersController.listar)
router.get('/usuarios/agregar', soloAdmin, usersController.mostrarAgregar)
router.post('/usuarios/agregar', soloAdmin, usersController.agregar)
router.get('/usuarios/editar/:id', soloAdmin, usersController.mostrarEditar)
router.post('/usuarios/editar/:id', soloAdmin, usersController.actualizar)
// Se activan en el paso 5, cuando exista el nuevo usersController:
// router.post('/usuarios/:id/desactivar', soloAdmin, usersController.desactivar)
// router.post('/usuarios/:id/activar', soloAdmin, usersController.activar)


// Modulos de los siguientes sprints. Por ahora muestran una pantalla
// "en construccion", pero sus PERMISOS ya se validan en el servidor
function modulo(titulo, icono, sprint) {
  return (req, res) => res.render('modulo', { titulo, icono, sprint })
}

router.get('/caja/comida-rapida', isAuthenticated, requireArea('comida_rapida'),
  modulo('Caja de comida rápida', 'bi-cup-hot-fill', 2))
router.get('/caja/brincolines', isAuthenticated, requireArea('brincolines'),
  modulo('Renta de brincolines', 'bi-balloon-fill', 4))
router.get('/caja/espacios', isAuthenticated, requireArea('espacios'),
  modulo('Renta de espacios', 'bi-house-heart-fill', 5))
router.get('/cocina', isAuthenticated, requireRole('administrador', 'cocinero'),
  modulo('Cocina', 'bi-fire', 3))
router.get('/entregas', isAuthenticated, requireRole('administrador', 'mesero'),
  modulo('Entregas', 'bi-bag-check-fill', 3))

module.exports = router