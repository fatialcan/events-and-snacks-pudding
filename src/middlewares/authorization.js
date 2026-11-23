// Permisos por rol y por area
// Se ejecutan DESPUES de isAuthenticated, que ya dejo al usuario en req.user
// con la forma: { id, name, email, phone, role, areas: ['comida_rapida', ...] }

// ¿El usuario tiene alguno de estos roles?
function tieneRol(user, ...roles) {
  return roles.includes(user.role)
}

// ¿El usuario puede operar esta area?
// El administrador tiene control total, por eso entra a todas.
// Un cajero solo entra a las areas que el administrador le asigno.
function tieneArea(user, area) {
  if (user.role === 'administrador') return true
  return user.role === 'cajero' && user.areas.includes(area)
}

// Respuesta comun cuando no hay permiso: codigo 403 (prohibido)
function prohibido(res) {
  return res.status(403).render('error', {
    titulo: 'Acceso denegado',
    mensaje: 'Tu usuario no tiene permiso para entrar a esta sección.'
  })
}

// Middleware: deja pasar solo a los roles indicados
function requireRole(...roles) {
  return (req, res, next) => (tieneRol(req.user, ...roles) ? next() : prohibido(res))
}

// Middleware: deja pasar solo a quien puede operar el area indicada
function requireArea(area) {
  return (req, res, next) => (tieneArea(req.user, area) ? next() : prohibido(res))
}

// Menu lateral segun el usuario. Usa las MISMAS reglas que las rutas.
// 'grupo: caja' marca las areas de cobro: la barra superior las muestra como pestañas
// (con el texto corto de 'etiqueta') cuando el usuario esta dentro de /caja/...
function construirMenu(user) {
  const opciones = [
    { titulo: 'Inicio', icono: 'bi-house-door-fill', ruta: '/', visible: true },
    { titulo: 'Usuarios', icono: 'bi-people-fill', ruta: '/usuarios', visible: tieneRol(user, 'administrador') },
    { titulo: 'Entradas y salidas', icono: 'bi-arrow-left-right', ruta: '/movimientos', visible: tieneRol(user, 'administrador') },
    { titulo: 'Cortes de caja', icono: 'bi-receipt', ruta: '/cortes', visible: tieneRol(user, 'administrador') },
    { titulo: 'Solicitudes', icono: 'bi-clipboard-check-fill', ruta: '/solicitudes', visible: tieneRol(user, 'administrador') },
    { titulo: 'Mi caja', icono: 'bi-cash-stack', ruta: '/caja', exacta: true, visible: tieneRol(user, 'cajero', 'administrador') },
    { titulo: 'Caja comida rápida', etiqueta: 'Comida rápida', grupo: 'caja', icono: 'bi-fork-knife', ruta: '/caja/comida-rapida', visible: tieneArea(user, 'comida_rapida') },
    { titulo: 'Menú', icono: 'bi-journal-richtext', ruta: '/menu', visible: tieneRol(user, 'administrador') },
    { titulo: 'Ofertas y temporada', icono: 'bi-tags-fill', ruta: '/ofertas', visible: tieneRol(user, 'administrador') },
    { titulo: 'Cocina', icono: 'bi-fire', ruta: '/cocina', visible: tieneRol(user, 'administrador', 'cocinero') },
    { titulo: 'Entregas', icono: 'bi-bag-check-fill', ruta: '/entregas', visible: tieneRol(user, 'administrador', 'mesero') },
    { titulo: 'Inventario de brincolines', icono: 'bi-box-seam-fill', ruta: '/brincolines', visible: tieneRol(user, 'administrador') },
    { titulo: 'Salones', icono: 'bi-house-heart-fill', ruta: '/espacios', visible: tieneRol(user, 'administrador') },
    { titulo: 'Renta de brincolines', etiqueta: 'Brincolines', grupo: 'caja', icono: 'bi-balloon-fill', ruta: '/caja/brincolines', visible: tieneArea(user, 'brincolines') },
    { titulo: 'Renta de espacios', etiqueta: 'Salón de eventos', grupo: 'caja', icono: 'bi-cake2', ruta: '/caja/espacios', visible: tieneArea(user, 'espacios') },
    
  ]
  return opciones.filter((o) => o.visible)
}

// Exporta las funciones para que el router pueda usarlas
module.exports = { tieneRol, tieneArea, requireRole, requireArea, construirMenu }

