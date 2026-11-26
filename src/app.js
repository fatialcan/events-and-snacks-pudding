const express = require('express')
const path = require('path')
const dotenv = require('dotenv')
const cookieParser = require('cookie-parser')

// Las variables de entorno se cargan ANTES de cualquier otro modulo que las use
dotenv.config({ path: './src/env/.env' })

const router = require('./routes/router')
const { iconoDe } = require('./utils/iconos')

const app = express()

app.set('view engine', 'ejs')
app.set('views', path.join(__dirname, 'view'))

// Middleware: se ejecuta en TODAS las rutas, antes de los controladores
app.use(express.static(path.join(__dirname, 'public')))  // ¿pidió un .css o .png? 
app.use(express.urlencoded({ extended: true }))          // no hay formulario ?
app.use(express.json())                                  // req.cookies = {}  ?
app.use(cookieParser())

// Valores por defecto para las vistas (las que no tienen sesion, como login)
app.use((req, res, next) => {
  res.locals.user = null
  res.locals.menu = []
  res.locals.rutaActual = req.path
  res.locals.iconoDe = iconoDe // icono por categoria, disponible en todas las vistas
  // Nombres para mostrar en pantalla (en la BD se guardan sin acentos ni espacios)
  res.locals.etiquetas = {
    roles: { administrador: 'Administrador', cajero: 'Cajero', cocinero: 'Cocinero', mesero: 'Mesero', limpieza: 'Limpieza' },
    areas: { comida_rapida: 'Comida rápida', brincolines: 'Brincolines', espacios: 'Espacios' }
  }
  next()
})

app.use('/', router) // pasa al router

// 404: ninguna ruta coincidio
app.use((req, res) => {
  res.status(404).render('error', {
    titulo: 'Página no encontrada',
    mensaje: 'La dirección que buscas no existe.'
  })
})

// 500: error inesperado (Express 5 trae aqui los errores de los controladores async)
app.use((error, req, res, next) => {
  console.error(error)
  res.status(500).render('error', {
    titulo: 'Ocurrió un error',
    mensaje: 'Algo salió mal en el servidor. Intenta de nuevo.'
  })
})

app.listen(3000, () => {
  console.log('Servidor activo en puerto 3000')
})
