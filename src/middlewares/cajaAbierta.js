// Exige que el cajero tenga su CAJA ABIERTA antes de entrar a una pantalla de cobro.
// Es la misma regla que ya tenia comida rapida (comandasController.mostrar), pero hecha
// middleware para reutilizarla en brincolines y salones sin repetir codigo.
//
// Se ejecuta DESPUES de isAuthenticated (necesita req.user). Sin caja abierta manda al cajero
// a "Mi caja" con el aviso para que abra su fondo inicial.
const conexion = require('../database/db')
const { sesionAbierta } = require('../utils/caja')

// Version con promesas del pool, igual que en los controladores
const db = conexion.promise()

exports.requireCajaAbierta = async (req, res, next) => {
  if (!(await sesionAbierta(db, req.user.id))) return res.redirect('/caja?error=sinCaja')
  next()
}