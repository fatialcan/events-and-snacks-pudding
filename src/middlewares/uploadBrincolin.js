const multer = require('multer')
const path = require('path')
const fs = require('fs')
const crypto = require('crypto')

// Misma idea que uploadPlatillo.js, pero con su propia carpeta. Las fotos se guardan DENTRO de
// public/ porque app.js ya sirve esa carpeta con express.static: un archivo en
// src/public/uploads/brincolines/abc.jpg se pide en el navegador como /uploads/brincolines/abc.jpg
const CARPETA = path.join(__dirname, '..', 'public', 'uploads', 'brincolines')
fs.mkdirSync(CARPETA, { recursive: true }) // la crea si no existe

// Solo estos tipos. La extension se toma de AQUI, nunca del nombre que trae el archivo.
const EXTENSIONES = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' }

const subir = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, CARPETA),
    // Nombre inventado por nosotros (fecha + texto al azar): dos brincolines con "castillo.jpg"
    // no se pisan y nadie puede mandar un nombre raro como "../../app.js"
    filename: (req, file, cb) =>
      cb(null, Date.now() + '-' + crypto.randomBytes(6).toString('hex') + EXTENSIONES[file.mimetype])
  }),
  limits: { fileSize: 2 * 1024 * 1024, files: 1 }, // 2 MB, una sola foto
  fileFilter: (req, file, cb) => {
    const valido = Boolean(EXTENSIONES[file.mimetype])
    if (!valido) req.fotoRechazada = true // multer solo la ignora; asi sabemos avisar al usuario
    cb(null, valido)
  }
}).single('foto') // 'foto' = name del <input type="file"> del formulario

// El tipo que dice el navegador se puede falsificar; los primeros bytes del archivo no.
function esImagenReal(ruta, tipo) {
  const bytes = Buffer.alloc(12)
  const fd = fs.openSync(ruta, 'r')
  fs.readSync(fd, bytes, 0, 12, 0)
  fs.closeSync(fd)
  if (tipo === 'image/jpeg') return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  if (tipo === 'image/png') return bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  if (tipo === 'image/webp') return bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP'
  return false
}

// Middleware para las rutas de agregar / editar brincolin (formularios con enctype multipart).
// NO responde con el error: lo deja en req.errorFoto y sigue (next), para que el controlador
// vuelva a mostrar el formulario con los demas errores, igual que con cualquier otra validacion.
exports.subirFoto = (req, res, next) => {
  subir(req, res, (error) => {
    if (error) {
      req.errorFoto = error.code === 'LIMIT_FILE_SIZE' ? 'La foto no puede pasar de 2 MB' : 'No se pudo subir la foto'
    } else if (req.fotoRechazada) {
      req.errorFoto = 'La foto debe ser JPG, PNG o WEBP'
    } else if (req.file && !esImagenReal(req.file.path, req.file.mimetype)) {
      fs.unlink(req.file.path, () => {})
      req.file = undefined
      req.errorFoto = 'El archivo no es una imagen válida'
    }
    next()
  })
}

// Borra una foto del disco. path.basename evita que un valor raro salga de la carpeta.
exports.borrarFoto = (nombre) => {
  if (!nombre) return
  fs.unlink(path.join(CARPETA, path.basename(nombre)), () => {}) // si ya no existe, no pasa nada
}