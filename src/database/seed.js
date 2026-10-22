// Datos de prueba para las demos.
// Se ejecuta con: docker exec -it pudding_app npm run seed
// Se puede correr varias veces: no duplica usuarios (los busca por email).
const bcrypt = require('bcryptjs')
const conexion = require('./db')

const db = conexion.promise()

const usuarios = [
  { name: 'Administrador', email: 'administrador@pudding.com', phone: '4451000001', password: 'admin123', role: 'administrador', areas: [] },
  { name: 'Ana Cajera', email: 'cajero.comida@pudding.com', phone: '4451000002', password: 'pudding123', role: 'cajero', areas: ['comida_rapida'] },
  { name: 'Luis Cajero', email: 'cajero.general@pudding.com', phone: '4451000003', password: 'pudding123', role: 'cajero', areas: ['comida_rapida', 'brincolines', 'espacios'] },
  { name: 'Carlos Cocinero', email: 'cocinero@pudding.com', phone: '4451000004', password: 'pudding123', role: 'cocinero', areas: [] },
  { name: 'Marta Mesera', email: 'mesero@pudding.com', phone: '4451000005', password: 'pudding123', role: 'mesero', areas: [] },
  { name: 'Pedro Inactivo', email: 'cajero.inactivo@pudding.com', phone: '4451000006', password: 'pudding123', role: 'cajero', areas: ['comida_rapida'], active: 0 }
]

async function seed() {
  for (const u of usuarios) {
    const [existe] = await db.query('SELECT id FROM users WHERE email = ?', [u.email])
    if (existe.length > 0) {
      console.log('Ya existe:', u.email)
      continue
    }

    // El rol se guarda como id: se busca por su nombre en el catalogo
    const [rol] = await db.query('SELECT id FROM roles WHERE name = ?', [u.role])
    const passHash = await bcrypt.hash(u.password, 8)

    const [result] = await db.query('INSERT INTO users SET ?', {
      role_id: rol[0].id,
      name: u.name,
      email: u.email,
      phone: u.phone,
      password: passHash,
      active: u.active === 0 ? 0 : 1
    })

    // Las areas tambien se guardan por id (tabla intermedia user_areas)
    for (const area of u.areas) {
      await db.query(
        'INSERT INTO user_areas (user_id, area_id) SELECT ?, id FROM areas WHERE name = ?',
        [result.insertId, area]
      )
    }
    console.log('Creado:', u.email, '(' + u.role + ')')
  }
}

seed()
  .then(() => console.log('Datos de prueba listos'))
  .catch((error) => console.log('Error en seed:', error.message))
  .finally(() => conexion.end())
