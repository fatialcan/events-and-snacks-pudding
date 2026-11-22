// Fechas del negocio.
// La BD y el contenedor trabajan en UTC, pero el negocio esta en Mexico: a las 6 pm en Mexico
// ya es "manana" en UTC, y CURDATE() de MySQL daria el dia equivocado. Por eso el "hoy" se
// calcula aqui con la zona de Mexico y se manda a las consultas como parametro.

// Hoy en Mexico con formato AAAA-MM-DD
function hoyMexico() {
  try {
    const partes = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(new Date())
    const v = Object.fromEntries(partes.map((p) => [p.type, p.value]))
    return `${v.year}-${v.month}-${v.day}`
  } catch (error) {
    // Si el Node del contenedor no trae datos de zonas horarias, se usa la fecha del servidor
    return new Date().toISOString().slice(0, 10)
  }
}

// Lee una fecha de formulario. Devuelve: null = vacia, false = no valida, o el texto AAAA-MM-DD.
// Se comprueba que la fecha EXISTA (31 de febrero no pasa).
function leerFecha(valor) {
  const texto = String(valor == null ? '' : valor).trim()
  if (!texto) return null
  if (!/^\d{4}-\d{2}-\d{2}$/.test(texto)) return false
  const [anio, mes, dia] = texto.split('-').map(Number)
  const fecha = new Date(Date.UTC(anio, mes - 1, dia))
  const existe = fecha.getUTCFullYear() === anio && fecha.getUTCMonth() === mes - 1 && fecha.getUTCDate() === dia
  return existe ? texto : false
}

// '2026-11-15' -> '15 nov'  (con conAnio: '15 nov 2026'). Vacio si no hay fecha.
function etiquetaFecha(texto, conAnio) {
  if (!texto) return ''
  const [anio, mes, dia] = texto.split('-').map(Number)
  const opciones = { day: 'numeric', month: 'short', timeZone: 'UTC' }
  if (conAnio) opciones.year = 'numeric'
  return new Intl.DateTimeFormat('es-MX', opciones).format(new Date(Date.UTC(anio, mes - 1, dia))).replace(/\./g, '')
}

// Estado de un lapso respecto a hoy. desde/hasta pueden ser null (sin limite en ese lado).
// Las fechas AAAA-MM-DD se pueden comparar como texto.
function estadoVigencia(desde, hasta, hoy) {
  if (desde && hoy < desde) return 'programada'
  if (hasta && hoy > hasta) return 'terminada'
  return 'vigente'
}

// Suma (o resta) dias a una fecha AAAA-MM-DD. Se hace en UTC para que el horario del servidor
// no mueva el dia.
function sumarDias(texto, dias) {
  const [anio, mes, dia] = texto.split('-').map(Number)
  return new Date(Date.UTC(anio, mes - 1, dia + dias)).toISOString().slice(0, 10)
}

// Dia de la semana de una fecha AAAA-MM-DD: 0 = lunes ... 6 = domingo
function diaSemanaLunes(texto) {
  const [anio, mes, dia] = texto.split('-').map(Number)
  return (new Date(Date.UTC(anio, mes - 1, dia)).getUTCDay() + 6) % 7
}

// Periodos que ofrecen las pantallas con filtro por fecha (Cortes de caja y Entradas y salidas)
const PERIODOS = ['hoy', 'ayer', 'semana_pasada', 'especifico']

// Convierte el periodo elegido en un rango { desde, hasta } (AAAA-MM-DD).
//   hoy, ayer      -> un solo dia
//   semana_pasada  -> de lunes a domingo de la semana anterior
//   especifico     -> null (las fechas las captura la persona)
function rangoPeriodo(periodo, hoy) {
  if (periodo === 'hoy') return { desde: hoy, hasta: hoy }
  if (periodo === 'ayer') return { desde: sumarDias(hoy, -1), hasta: sumarDias(hoy, -1) }
  if (periodo === 'semana_pasada') {
    const lunesEstaSemana = sumarDias(hoy, -diaSemanaLunes(hoy))
    return { desde: sumarDias(lunesEstaSemana, -7), hasta: sumarDias(lunesEstaSemana, -1) }
  }
  return null
}

// Texto que explica que lapso se esta viendo: "19 nov 2026", "Del 9 nov 2026 al 15 nov 2026"...
function textoPeriodo(desde, hasta) {
  if (desde && hasta && desde === hasta) return etiquetaFecha(desde, true)
  if (desde && hasta) return 'Del ' + etiquetaFecha(desde, true) + ' al ' + etiquetaFecha(hasta, true)
  if (desde) return 'Desde el ' + etiquetaFecha(desde, true)
  if (hasta) return 'Hasta el ' + etiquetaFecha(hasta, true)
  return 'Todas las fechas'
}

module.exports = {
  hoyMexico, leerFecha, etiquetaFecha, estadoVigencia,
  sumarDias, PERIODOS, rangoPeriodo, textoPeriodo
}
