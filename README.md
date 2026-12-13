<div align="center">

# Events and Snacks Pudding

**Comida, brincolines y salones, controlados desde un solo sistema.**

![Node.js](https://img.shields.io/badge/Node.js-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)
![Express](https://img.shields.io/badge/Express-000000?style=for-the-badge&logo=express&logoColor=white)
![MySQL](https://img.shields.io/badge/MySQL-4479A1?style=for-the-badge&logo=mysql&logoColor=white)
![Bootstrap](https://img.shields.io/badge/Bootstrap-7952B3?style=for-the-badge&logo=bootstrap&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-2496ED?style=for-the-badge&logo=docker&logoColor=white)

</div>

Sistema web para un negocio de comida rápida, renta de brincolines y renta de salones para fiestas.

---

## Problema

El negocio llevaba a mano el calendario de rentas, los anticipos, las cuotas de garantía y las devoluciones, con riesgo de rentar dos veces el mismo salón o brincolín y sin un registro de qué cajero cobró qué.

## Qué incluye

- Control de acceso por roles, con permisos por área.
- Comandas que van de caja a cocina y a entrega.
- Disponibilidad por fecha: al elegir el día del evento, el cajero solo ve los brincolines y salones libres, así que no hay traslapes. El administrador ve además el estado de cada uno (libre, ocupado o no disponible).
- Caja por cajero con corte del día.
- Cancelaciones y devoluciones con aprobación del administrador.
- Tickets y generación de contratos.

## Capturas

| Inicio de sesión | Panel principal |
|---|---|
| ![Inicio de sesión](docs/login.png) | ![Panel principal](docs/panel-principal.png) |

| Caja de comida rápida (cajero) | Salones disponibles para la fecha (cajero) |
|---|---|
| ![Caja de comida rápida](docs/caja-comida-rapida.png) | ![Salones del cajero](docs/salones-cajero.png) |

| Historial de rentas de brincolines | Disponibilidad por fecha (administrador) |
|---|---|
| ![Rentas](docs/rentas.png) | ![Disponibilidad](docs/disponibilidad.png) |

| Cancelaciones y devoluciones (administrador) |
|---|
| ![Cancelaciones](docs/cancelaciones.png) |

## Tecnologías

| Capa | Herramientas |
|---|---|
| Backend | Node.js 18, Express |
| Vistas | EJS, Bootstrap 5 |
| Base de datos | MySQL 8 (diseño relacional hasta tercera forma normal) |
| Seguridad | Contraseñas con bcrypt, sesión con JWT en cookie httpOnly, permisos validados en el servidor |
| Infraestructura | Docker y Docker Compose; despliegue planeado en Railway |

## Mi contribución

Proyecto individual. Realicé el levantamiento de la problemática y de los requisitos funcionales y no funcionales, las historias de usuario, el diseño de la base de datos, el cronograma de sprints y el desarrollo del backend y el frontend.

---

## Arquitectura en Docker

| Contenedor | Imagen | Función |
|---|---|---|
| `pudding_mysql` | mysql:8.0 | Motor de base de datos (esquema en `database/`) |
| `pudding_app` | node:18-alpine (ver `Dockerfile`) | Lógica de negocio: Express, EJS y JWT |

## Cómo levantarlo

**Requisitos:** Docker Desktop (con Docker Compose) y los puertos 3000 (app) y 3308 (MySQL) libres.

1. Crear el archivo `src/env/.env` (no se sube al repositorio) con este contenido. Son valores de desarrollo, solo para correr el proyecto en tu computadora; no los uses en un servidor real.

```
DB_HOST=mysql
DB_USER=root
DB_PASSWORD=blanquita
DB_PORT=3306
DB_DATABASE=events_snacks
JWT_SECRETO=mi_clave_secreta
JWT_TIEMPO_EXPIRA=1d
JWT_COOKIE_EXPIRES=1
```

2. Levantar los contenedores:

```powershell
docker compose up --build
```

La primera vez, MySQL crea la base `events_snacks` con las tablas y catálogos (carpeta `database/`). Espera a ver la app escuchando en el puerto 3000.

3. Crear los usuarios de prueba, en otra terminal y con los contenedores arriba:

```powershell
docker exec -it pudding_app npm run seed
```

4. Abrir http://localhost:3000

## Usuarios de prueba (solo desarrollo local)

| Perfil | Correo | Contraseña |
|---|---|---|
| Administrador | administrador@pudding.com | admin123 |
| Cajero (comida) | cajero.comida@pudding.com | pudding123 |
| Cajero (general) | cajero.general@pudding.com | pudding123 |
| Cocinero | cocinero@pudding.com | pudding123 |
| Mesero | mesero@pudding.com | pudding123 |
| Limpieza | limpieza@pudding.com | pudding123 |

Estas cuentas existen solo para probar el sistema en local; no corresponden a datos reales.

## Seguridad

- Contraseñas cifradas con bcrypt.
- Sesión con JWT en cookie httpOnly.
- Cada perfil solo accede a sus secciones (middlewares `isAuthenticated` y `requireRole`).

## Reiniciar desde cero

```powershell
docker compose down -v
docker compose up --build
```

---

## Aprendizajes

- Empaquetar una aplicación y su base de datos con Docker y Docker Compose.
- Diseñar una base de datos relacional normalizada hasta tercera forma normal.
- Controlar el acceso por roles con JWT y middlewares.
- Planear un proyecto por sprints a partir de requisitos e historias de usuario.