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
// 'seccion' agrupa las opciones en el menu lateral del ADMINISTRADOR (grupos desplegables).
// 'grupo: caja' marca las areas de cobro: la barra superior las muestra como pestañas
// (con el texto corto de 'etiqueta') cuando el usuario esta dentro de /caja/...
function construirMenu(user) {
  // Secciones del menu lateral (se muestran como grupos desplegables, en este orden).
  // Una opcion sin 'seccion' (Inicio) queda suelta arriba.
  const MOVIMIENTOS = { id: 'movimientos', titulo: 'Movimientos', icono: 'bi-arrow-left-right' }
  const AREAS = { id: 'areas', titulo: 'Áreas', icono: 'bi-shop' }
  // Operacion separada por rol (cocinero, mesero, limpieza): cada uno tiene su propio grupo en el menu del administrador
  const COCINA = { id: 'cocina', titulo: 'Cocina', icono: 'bi-fire' }
  const ENTREGAS = { id: 'entregas', titulo: 'Entregas', icono: 'bi-bag-check-fill' }
  const LIMPIEZA = { id: 'limpieza', titulo: 'Limpieza', icono: 'bi-stars' }
  const CATALOGOS = { id: 'catalogos', titulo: 'Catálogos', icono: 'bi-pencil-square' }
  const ADMINISTRACION = { id: 'administracion', titulo: 'Administración', icono: 'bi-gear-fill' }

  const opciones = [
    { titulo: 'Inicio', icono: 'bi-house-door-fill', ruta: '/', visible: true },

    { seccion: MOVIMIENTOS, titulo: 'Entradas y salidas', icono: 'bi-arrow-left-right', ruta: '/movimientos', visible: tieneRol(user, 'administrador') },
    { seccion: MOVIMIENTOS, titulo: 'Cortes de caja', icono: 'bi-receipt', ruta: '/cortes', visible: tieneRol(user, 'administrador') },
    { seccion: MOVIMIENTOS, titulo: 'Cancelaciones de comida', icono: 'bi-clipboard-check-fill', ruta: '/solicitudes', visible: tieneRol(user, 'administrador') },
    { seccion: MOVIMIENTOS, titulo: 'Cancelaciones brincolines/eventos', icono: 'bi-calendar-x', ruta: '/cancelaciones', cuenta: 'cancelaciones', visible: tieneRol(user, 'administrador') },
    { seccion: MOVIMIENTOS, titulo: 'Garantías y devoluciones', icono: 'bi-arrow-counterclockwise', ruta: '/garantias', cuenta: 'garantias', visible: tieneRol(user, 'administrador') },

    { seccion: AREAS, titulo: 'Mi caja', icono: 'bi-cash-stack', ruta: '/caja', exacta: true, visible: tieneRol(user, 'cajero', 'administrador') },
    { seccion: AREAS, titulo: 'Caja comida rápida', etiqueta: 'Comida rápida', grupo: 'caja', icono: 'bi-fork-knife', ruta: '/caja/comida-rapida', visible: tieneArea(user, 'comida_rapida') },
    { seccion: AREAS, titulo: 'Renta de brincolines', etiqueta: 'Brincolines', grupo: 'caja', icono: 'bi-balloon-fill', ruta: '/caja/brincolines', visible: tieneArea(user, 'brincolines') },
    { seccion: AREAS, titulo: 'Renta de espacios', etiqueta: 'Salón de eventos', grupo: 'caja', icono: 'bi-cake2', ruta: '/caja/espacios', visible: tieneArea(user, 'espacios') },

    // 'cuenta' = que numero de res.locals.cuentas se muestra como burbuja roja junto a la opcion
    // 'exacta' en Cocina: /cocina/preparando y /cocina/eventos tienen su propia opcion
    { seccion: COCINA, titulo: 'Cocina', icono: 'bi-fire', ruta: '/cocina', exacta: true, cuenta: 'cocina', visible: tieneRol(user, 'administrador', 'cocinero') },
    { seccion: COCINA, titulo: 'Preparando', icono: 'bi-hourglass-split', ruta: '/cocina/preparando', visible: tieneRol(user, 'administrador', 'cocinero') },
    { seccion: COCINA, titulo: 'Eventos', icono: 'bi-calendar-event', ruta: '/cocina/eventos', cuenta: 'eventos', visible: tieneRol(user, 'administrador', 'cocinero') },
    // 'exacta' en Entregas: /entregas/eventos tiene su propia opcion
    { seccion: ENTREGAS, titulo: 'Entregas', icono: 'bi-bag-check-fill', ruta: '/entregas', exacta: true, visible: tieneRol(user, 'administrador', 'mesero') },
    { seccion: ENTREGAS, titulo: 'Entregas de eventos', icono: 'bi-calendar-check', ruta: '/entregas/eventos', visible: tieneRol(user, 'administrador', 'mesero') },
    // Limpieza: tres opciones como Cocina. 'exacta' porque /limpieza/verificar y /limpieza/danos tienen la suya
    { seccion: LIMPIEZA, titulo: 'Por recibir', icono: 'bi-box-arrow-in-down', ruta: '/limpieza', exacta: true, cuenta: 'limpiezaRecibir', visible: tieneRol(user, 'administrador', 'limpieza') },
    { seccion: LIMPIEZA, titulo: 'Por verificar y limpiar', icono: 'bi-stars', ruta: '/limpieza/verificar', cuenta: 'limpiezaVerificar', visible: tieneRol(user, 'administrador', 'limpieza') },
    { seccion: LIMPIEZA, titulo: 'Daños', icono: 'bi-exclamation-triangle', ruta: '/limpieza/danos', cuenta: 'limpiezaDanos', visible: tieneRol(user, 'administrador', 'limpieza') },

    { seccion: CATALOGOS, titulo: 'Menú', icono: 'bi-journal-richtext', ruta: '/menu', tambien: ['/ofertas'], visible: tieneRol(user, 'administrador') },
    { seccion: CATALOGOS, titulo: 'Inventario de brincolines', icono: 'bi-box-seam-fill', ruta: '/brincolines', visible: tieneRol(user, 'administrador') },
    { seccion: CATALOGOS, titulo: 'Salones', icono: 'bi-house-heart-fill', ruta: '/espacios', visible: tieneRol(user, 'administrador') },

    { seccion: ADMINISTRACION, titulo: 'Usuarios', icono: 'bi-people-fill', ruta: '/usuarios', visible: tieneRol(user, 'administrador') }
  ]
  const visibles = opciones.filter((o) => o.visible)
  // Los grupos desplegables son solo para el administrador (tiene muchas opciones). Los demas
  // roles ven una lista corta y simple: sin 'seccion', la barra lateral las pinta sueltas.
  if (user.role !== 'administrador') return visibles.map(({ seccion, ...opcion }) => opcion)
  return visibles
}

// Exporta las funciones para que el router pueda usarlas
module.exports = { tieneRol, tieneArea, requireRole, requireArea, construirMenu }
