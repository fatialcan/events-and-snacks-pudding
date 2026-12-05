# Events and Snacks Pudding

Sistema de información para un negocio de comida rápida, renta de brincolines y renta de salones para fiestas.
Node.js 18 + Express + EJS + Bootstrap 5, MySQL 8, todo en contenedores Docker.

## Requisitos
- Docker Desktop (con Docker Compose)
- Puertos libres: 3000 (app) y 3308 (MySQL)

## Arquitectura en Docker
| Contenedor | Imagen | Función |
|---|---|---|
| `pudding_mysql` | mysql:8.0 | Motor de base de datos (esquema en `database/`) |
| `pudding_app` | node:18-alpine (ver `Dockerfile`) | Lógica de negocio: Express, EJS y JWT |

Para comprobarlo con el proyecto levantado:
```powershell
docker ps
```

## Cómo levantarlo
1. Crear el archivo `src/env/.env` (no se sube al repositorio) con este contenido:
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
En PowerShell, desde la raíz del proyecto, se puede crear así:
```powershell
New-Item -ItemType Directory -Force src/env | Out-Null
@"
DB_HOST=mysql
DB_USER=root
DB_PASSWORD=blanquita
DB_PORT=3306
DB_DATABASE=events_snacks
JWT_SECRETO=mi_clave_secreta
JWT_TIEMPO_EXPIRA=1d
JWT_COOKIE_EXPIRES=1
"@ | Set-Content src/env/.env
```
2. Levantar los contenedores:
```powershell
docker compose up --build
```
La primera vez, MySQL crea solo la base `events_snacks` con las tablas y catálogos (carpeta `database/`).
Espera a ver la app escuchando en el puerto 3000.

## Crear los usuarios de prueba
En otra terminal, con los contenedores arriba:
```powershell
docker exec -it pudding_app npm run seed
```
Abre http://localhost:3000

| Perfil          | Correo |         Contraseña |

| Administrador | administrador@pudding.com | admin123 |
| Cajero (comida) | cajero.comida@pudding.com | pudding123 |
| Cajero (general) | cajero.general@pudding.com | pudding123 |
| Cocinero | cocinero@pudding.com | pudding123 |
| Mesero | mesero@pudding.com | pudding123 |
| Limpieza | limpieza@pudding.com | pudding123 |

## Seguridad
- Contraseñas con bcrypt.
- Sesión con JWT en cookie httpOnly.
- Cada perfil solo accede a sus secciones (middlewares `isAuthenticated` y `requireRole`).

## Reiniciar desde cero
```powershell
docker compose down -v
docker compose up --build
```