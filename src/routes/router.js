const express = require('express')
const router = express.Router()
const authController = require('../controllers/authController')
const usersController = require('../controllers/usersController')
const menuController = require('../controllers/menuController')
const comandasController = require('../controllers/comandasController')
const cocinaController = require('../controllers/cocinaController')
const entregasController = require('../controllers/entregasController')
const limpiezaController = require('../controllers/limpiezaController')
const garantiasController = require('../controllers/garantiasController')
const solicitudesController = require('../controllers/SolicitudesController')
const ofertasController = require('../controllers/ofertasController')
const cajaController = require('../controllers/cajaController')
const corteController = require('../controllers/corteController')
const { subirFoto } = require('../middlewares/uploadPlatillo')
const brincolinesController = require('../controllers/brincolinesController')
const rentaBrincolinesController = require('../controllers/rentaBrincolinesController')
const espaciosController = require('../controllers/espaciosController')
const rentaEspaciosController = require('../controllers/rentaEspaciosController')
const { requireRole, requireArea } = require('../middlewares/authorization')
const { subirFoto: subirFotoBrincolin } = require('../middlewares/uploadBrincolin')
const { subirFoto: subirFotoSalon } = require('../middlewares/uploadSalon')
const { requireCajaAbierta } = require('../middlewares/cajaAbierta')
const movimientosController = require('../controllers/movimientosController')
const cierreEventosController = require('../controllers/cierreEventosController')
const garantiasSalonesController = require('../controllers/garantiasSalonesController')
const dashboardController = require('../controllers/dashboardController')
const cancelacionesController = require('../controllers/cancelacionesController')
const { isAuthenticated } = authController


// solo el admin crea usuarios.
router.get('/login', authController.mostrarLogin)
router.post('/login', authController.login)
router.get('/logout', authController.logout)


// Inicio: todos los usuarios con sesion, pero primero se valida que tengan sesion (isAuthenticated)
router.get('/', isAuthenticated, dashboardController.mostrar)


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
router.post('/menu/agregar', soloAdmin, subirFoto, menuController.agregar)
router.get('/menu/editar/:id', soloAdmin, menuController.mostrarEditar)
router.post('/menu/editar/:id', soloAdmin, subirFoto, menuController.actualizar)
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

router.get('/brincolines/categorias', soloAdmin, brincolinesController.categorias)
router.post('/brincolines/categorias/agregar', soloAdmin, brincolinesController.agregarCategoria)
router.post('/brincolines/categorias/:id/editar', soloAdmin, brincolinesController.editarCategoria)
router.post('/brincolines/categorias/:id/eliminar', soloAdmin, brincolinesController.eliminarCategoria)

// Salones (HU-25): solo administrador
router.get('/espacios', soloAdmin, espaciosController.listar)
router.get('/espacios/agregar', soloAdmin, espaciosController.mostrarAgregar)
router.post('/espacios/agregar', soloAdmin, subirFotoSalon, espaciosController.agregar)
router.get('/espacios/editar/:id', soloAdmin, espaciosController.mostrarEditar)
router.post('/espacios/editar/:id', soloAdmin, subirFotoSalon, espaciosController.actualizar)
router.post('/espacios/:id/desactivar', soloAdmin, espaciosController.desactivar)
router.post('/espacios/:id/activar', soloAdmin, espaciosController.activar)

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
router.get('/mis-cortes/:id', miCaja, corteController.detalleCajero)
router.get('/cortes/:id', soloAdmin, corteController.detalle)
router.get('/cortes', soloAdmin, corteController.listar)

// Movimientos de dinero: solo administrador
router.get('/movimientos', soloAdmin, movimientosController.mostrar)
router.post('/movimientos', soloAdmin, movimientosController.registrar)

const cajaComida = [isAuthenticated, requireArea('comida_rapida')]
router.get('/caja/comida-rapida', [...cajaComida, requireCajaAbierta], comandasController.mostrar)
router.post('/caja/comida-rapida/cobrar', cajaComida, comandasController.cobrar)
router.get('/comandas/:id/ticket.pdf', cajaComida, comandasController.ticket)

// sprint 3: solicitar cancelacion de comanda. Solo cajero de comida rapida puede solicitarla
router.post('/comandas/:id/solicitar-cancelacion', cajaComida, solicitudesController.solicitarCancelacion)

// Solicitudes de cancelación (HU-10): solo administrador
router.get('/solicitudes', soloAdmin, solicitudesController.listar)
router.post('/solicitudes/:id/aprobar', soloAdmin, solicitudesController.aprobar)
router.post('/solicitudes/:id/rechazar', soloAdmin, solicitudesController.rechazar)
router.get('/solicitudes/:id/detalle', soloAdmin, solicitudesController.detalle)

router.get('/cancelaciones', soloAdmin, cancelacionesController.listar)
router.post('/cancelaciones/:id/aprobar', soloAdmin, cancelacionesController.aprobar)
router.post('/cancelaciones/:id/rechazar', soloAdmin, cancelacionesController.rechazar)
router.get('/cancelaciones/:id/detalle', soloAdmin, cancelacionesController.detalle)
// Garantias y devoluciones de brincolines: solo administrador
router.post('/garantias/salones/:id/aprobar', soloAdmin, garantiasSalonesController.aprobar)
router.post('/garantias/salones/:id/rechazar', soloAdmin, garantiasSalonesController.rechazar)
router.get('/garantias', soloAdmin, garantiasController.mostrar)
router.get('/garantias/:id/detalle', soloAdmin, garantiasController.detalle)
router.get('/garantias/rentas/:id/detalle', soloAdmin, garantiasController.detalleRenta)   
router.post('/garantias/:id/aprobar', soloAdmin, garantiasController.aprobar)
router.post('/garantias/:id/rechazar', soloAdmin, garantiasController.rechazar)
router.post('/garantias/danos/:id/decidir', soloAdmin, garantiasController.decidirDano)
router.post('/garantias/afectadas/:id/atender', soloAdmin, garantiasController.atenderAfectada)
router.post('/garantias/brincolines/:id/reparado', soloAdmin, garantiasController.reparado)

const cocina = [isAuthenticated, requireRole('administrador', 'cocinero')]
router.get('/cocina', cocina, cocinaController.mostrar)                 // cola compartida
router.get('/cocina/preparando', cocina, cocinaController.preparando)   // lo que yo estoy cocinando
router.get('/cocina/eventos', cocina, cocinaController.eventos)         // pedidos de eventos (equipo)
router.post('/cocina/:id/iniciar', cocina, cocinaController.iniciar)
router.post('/cocina/:id/unirse', cocina, cocinaController.unirse)
router.post('/cocina/:id/lista', cocina, cocinaController.lista)

const mesero = [isAuthenticated, requireRole('administrador', 'mesero')]
router.get('/entregas', mesero, entregasController.mostrar)
router.get('/entregas/eventos', mesero, entregasController.eventos)
router.post('/entregas/:id/entregar', mesero, entregasController.entregar)

// Limpieza (HU-23): recibe el brincolin que regresa de la renta, lo verifica y lo limpia
const limpieza = [isAuthenticated, requireRole('administrador', 'limpieza')]
router.get('/limpieza', limpieza, limpiezaController.mostrar)
router.get('/limpieza/verificar', limpieza, limpiezaController.verificar)
router.get('/limpieza/danos', limpieza, limpiezaController.danos)
router.post('/limpieza/danos/:id/reparado', limpieza, limpiezaController.reparado)
router.post('/limpieza/:id/recibido', limpieza, limpiezaController.recibido)
router.post('/limpieza/:id/listo', limpieza, limpiezaController.listo)
router.post('/limpieza/:id/danado', limpieza, limpiezaController.danado)

// Renta de un brincolin (HU-21) y contrato en PDF (HU-22)
const cajaBrincolines = [isAuthenticated, requireArea('brincolines')]
// Las pantallas para OFRECER y RENTAR exigen caja abierta (igual que comida rapida).
// Ver una renta ya hecha y su contrato no la exigen: son consultas.
const cajaBrincolinesAbierta = [...cajaBrincolines, requireCajaAbierta]
router.get('/caja/brincolines', cajaBrincolinesAbierta, rentaBrincolinesController.agenda)
router.get('/caja/brincolines/rentas/:id', cajaBrincolines, rentaBrincolinesController.verRenta)
router.get('/caja/brincolines/rentas/:id/contrato.pdf', cajaBrincolines, rentaBrincolinesController.contrato)
router.post('/caja/brincolines/rentas/:id/cancelar', cajaBrincolines, cancelacionesController.solicitarRenta)
router.get('/caja/brincolines/:id/rentar', cajaBrincolinesAbierta, rentaBrincolinesController.mostrarRentar)
router.post('/caja/brincolines/:id/rentar', cajaBrincolines, rentaBrincolinesController.rentar)

// Disponibilidad de salones por fecha (HU-26) y, en los siguientes pasos, apartado y contrato
const cajaEspacios = [isAuthenticated, requireArea('espacios')]
const cajaEspaciosAbierta = [...cajaEspacios, requireCajaAbierta]
router.get('/caja/espacios', cajaEspaciosAbierta, rentaEspaciosController.agenda)
router.get('/caja/espacios/saldos', cajaEspacios, rentaEspaciosController.saldos)
router.get('/caja/espacios/eventos/:id', cajaEspacios, rentaEspaciosController.verEvento)
router.post('/caja/espacios/eventos/:id/saldo', cajaEspacios, rentaEspaciosController.pagarSaldo)
router.post('/caja/espacios/eventos/:id/entregar', cajaEspacios, cierreEventosController.entregar)
router.post('/caja/espacios/eventos/:id/recibir', cajaEspacios, cierreEventosController.recibir)
router.post('/caja/espacios/eventos/:id/cancelar-alimentos', cajaEspacios, cierreEventosController.solicitarCancelacionAlimentos)
router.get('/caja/espacios/eventos/:id/contrato.pdf', cajaEspacios, rentaEspaciosController.contrato)
router.post('/caja/espacios/eventos/:id/cancelar', cajaEspacios, cancelacionesController.solicitarEvento)
router.get('/caja/espacios/:id/apartar', cajaEspaciosAbierta, rentaEspaciosController.mostrarApartar)
router.post('/caja/espacios/:id/apartar', cajaEspacios, rentaEspaciosController.apartar)

router.get('/espacios/categorias', soloAdmin, espaciosController.categorias)
router.post('/espacios/categorias/agregar', soloAdmin, espaciosController.agregarCategoria)
router.post('/espacios/categorias/:id/editar', soloAdmin, espaciosController.editarCategoria)
router.post('/espacios/categorias/:id/eliminar', soloAdmin, espaciosController.eliminarCategoria)


module.exports = router