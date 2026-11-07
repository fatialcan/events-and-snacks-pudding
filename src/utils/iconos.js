// Icono (emoji) por categoria. Los platillos no tienen foto en la BD, asi que el icono
// se decide por el nombre de la categoria. Lo usan la barra lateral y las tarjetas de la caja.
function iconoDe(categoria) {
  const c = String(categoria).toLowerCase()
  if (c.includes('hamburg')) return '🍔'
  if (c.includes('hot')) return '🌭'
  if (c.includes('pizza')) return '🍕'
  if (c.includes('papa') || c.includes('snack')) return '🍟'
  if (c.includes('bebida') || c.includes('refresco')) return '🥤'
  if (c.includes('dulce') || c.includes('postre')) return '🍰'
  return '🍽️'
}

module.exports = { iconoDe }