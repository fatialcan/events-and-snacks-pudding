// Datos de prueba para las demos.
// Se ejecuta con: docker exec -it pudding_app npm run seed
// Se puede correr varias veces: no duplica usuarios (los busca por email).
const bcrypt = require('bcryptjs')
const conexion = require('./db')

const db = conexion.promise()

// ---------------------------------------------------------------- Sprint 1: usuarios
const usuarios = [
  { name: 'Administrador', email: 'administrador@pudding.com', phone: '4451000001', password: 'admin123', role: 'administrador', areas: [] },
  { name: 'Ana Cajera', email: 'cajero.comida@pudding.com', phone: '4451000002', password: 'pudding123', role: 'cajero', areas: ['comida_rapida'] },
  { name: 'Luis Cajero', email: 'cajero.general@pudding.com', phone: '4451000003', password: 'pudding123', role: 'cajero', areas: ['comida_rapida', 'brincolines', 'espacios'] },
  { name: 'Carlos Cocinero', email: 'cocinero@pudding.com', phone: '4451000004', password: 'pudding123', role: 'cocinero', areas: [] },
  { name: 'Marta Mesera', email: 'mesero@pudding.com', phone: '4451000005', password: 'pudding123', role: 'mesero', areas: [] },
  { name: 'Laura Limpieza', email: 'limpieza@pudding.com', phone: '4451000007', password: 'pudding123', role: 'limpieza', areas: [] },
  { name: 'Pedro Inactivo', email: 'cajero.inactivo@pudding.com', phone: '4451000006', password: 'pudding123', role: 'cajero', areas: ['comida_rapida'], active: 0 }
]

async function seedUsuarios() {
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

// ---------------------------------------------------------------- Sprint 2: menu de prueba
// Ingredientes: [nombre]. Toppings: [nombre, precio extra].
const categorias = ['Hamburguesas', 'Hot dogs', 'Snacks', 'Bebidas']
 
const ingredientes = [
  'Pan', 'Carne de res', 'Salchicha', 'Lechuga', 'Jitomate', 'Cebolla', 'Crema',
  'Catsup', 'Mostaza', 'Mayonesa', 'Papa', 'Sal'
]
 
const toppings = [
  ['Queso', 12], ['Tocino', 15], ['Piña', 8], ['Jalapeños', 6], ['Champiñones', 10], ['Queso derretido', 15]
]
 
// fijos = no se pueden quitar; removibles = el cliente puede pedirlos "sin"
const platillos = [
  {
    categoria: 'Hamburguesas', nombre: 'Hamburguesa sencilla', descripcion: 'Carne de res con vegetales y aderezos', precio: 65,
    fijos: ['Pan', 'Carne de res'],
    removibles: ['Lechuga', 'Jitomate', 'Cebolla', 'Crema', 'Catsup', 'Mostaza', 'Mayonesa'],
    toppings: ['Queso', 'Tocino', 'Piña', 'Jalapeños', 'Champiñones']
  },
  {
    categoria: 'Hamburguesas', nombre: 'Hamburguesa doble', descripcion: 'Doble carne de res', precio: 90,
    fijos: ['Pan', 'Carne de res'],
    removibles: ['Lechuga', 'Jitomate', 'Cebolla', 'Crema', 'Catsup', 'Mostaza', 'Mayonesa'],
    toppings: ['Queso', 'Tocino', 'Piña', 'Jalapeños', 'Champiñones']
  },
  {
    categoria: 'Hot dogs', nombre: 'Hot dog clásico', descripcion: 'Salchicha con aderezos', precio: 40,
    fijos: ['Pan', 'Salchicha'],
    removibles: ['Cebolla', 'Catsup', 'Mostaza', 'Mayonesa'],
    toppings: ['Queso', 'Tocino', 'Jalapeños', 'Piña']
  },
  {
    categoria: 'Snacks', nombre: 'Papas a la francesa', descripcion: 'Porción mediana', precio: 45,
    fijos: ['Papa'],
    removibles: ['Sal', 'Catsup'],
    toppings: ['Queso derretido', 'Jalapeños']
  },
  { categoria: 'Bebidas', nombre: 'Refresco', descripcion: '600 ml', precio: 25, fijos: [], removibles: [], toppings: [] },
  { categoria: 'Bebidas', nombre: 'Agua de sabor', descripcion: '500 ml', precio: 20, fijos: [], removibles: [], toppings: [] }
]
 
async function seedMenu() {
  // INSERT IGNORE: si el nombre ya existe (columna UNIQUE) no hace nada ni marca error
  // Catálogos primero. Se insertan las tablas “simples”, que no dependen de nadie
  for (const nombre of categorias) {
    await db.query('INSERT IGNORE INTO categories (name) VALUES (?)', [nombre])
  }
  for (const nombre of ingredientes) {
    await db.query('INSERT IGNORE INTO ingredients (name) VALUES (?)', [nombre])
  }
  for (const [nombre, precio] of toppings) {
    await db.query('INSERT IGNORE INTO toppings (name, price) VALUES (?, ?)', [nombre, precio])
  }
 
  for (const p of platillos) {
    const [existe] = await db.query('SELECT id FROM products WHERE name = ?', [p.nombre])
    if (existe.length > 0) {
      console.log('Ya existe el platillo:', p.nombre)
      continue
    }
 
    // Los ids se buscan por nombre con subconsultas (igual que las areas de los usuarios)
    const [result] = await db.query(
      'INSERT INTO products (category_id, name, description, price) SELECT id, ?, ?, ? FROM categories WHERE name = ?',
      [p.nombre, p.descripcion, p.precio, p.categoria]
    )
    for (const [lista, removible] of [[p.fijos, 0], [p.removibles, 1]]) {
      for (const ingrediente of lista) {
        await db.query(
          `INSERT INTO product_ingredients (product_id, ingredient_id, removable)
           SELECT ?, id, ? FROM ingredients WHERE name = ?`,
          [result.insertId, removible, ingrediente]
        )
      }
    }
    for (const topping of p.toppings) {
      await db.query(
        'INSERT INTO product_toppings (product_id, topping_id) SELECT ?, id FROM toppings WHERE name = ?',
        [result.insertId, topping]
      )
    }
    console.log('Creado el platillo:', p.nombre)
  }
}
 
async function seed() {
  await seedUsuarios()
  await seedMenu()
}

seed()
  .then(() => console.log('Datos de prueba listos'))
  .catch((error) => console.log('Error en seed:', error.message))
  .finally(() => conexion.end())
