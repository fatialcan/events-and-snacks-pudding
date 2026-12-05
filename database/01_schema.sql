SET NAMES utf8mb4;
CREATE DATABASE IF NOT EXISTS events_snacks
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE events_snacks;


-- =====================================================================
-- MODULO 1. USUARIOS Y PERMISOS                         
-- =====================================================================

-- Catalogo de roles: administrador, cajero, cocinero, mesero, limpieza (sprint 6)
CREATE TABLE roles (
  id    TINYINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name  VARCHAR(30) NOT NULL UNIQUE
);

-- Catalogo de areas que puede operar un cajero
CREATE TABLE areas (
  id    TINYINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name  VARCHAR(30) NOT NULL UNIQUE
);

-- Personal del sistema 
CREATE TABLE users (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  role_id     TINYINT UNSIGNED NOT NULL,
  name        VARCHAR(100) NOT NULL,
  email       VARCHAR(150) NOT NULL UNIQUE,
  phone       VARCHAR(20) NULL,
  password    VARCHAR(255) NOT NULL,              -- hash bcrypt
  active      TINYINT(1) NOT NULL DEFAULT 1,      -- se desactiva el usuario, no se borra 
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_users_role FOREIGN KEY (role_id) REFERENCES roles(id)
);

-- Relacion N:M usuario-area (solo se llena para cajeros)
CREATE TABLE user_areas (
  user_id  INT UNSIGNED NOT NULL,
  area_id  TINYINT UNSIGNED NOT NULL,
  PRIMARY KEY (user_id, area_id),
  CONSTRAINT fk_user_areas_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_user_areas_area FOREIGN KEY (area_id) REFERENCES areas(id)
);


-- =====================================================================
-- MODULO 2. MENU                                    
-- =====================================================================

CREATE TABLE categories (
  id      INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name    VARCHAR(60) NOT NULL UNIQUE,
  active  TINYINT(1) NOT NULL DEFAULT 1
);

-- Platillos. available_from/until = temporada (NULL = siempre disponible)
CREATE TABLE products (
  id               INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  category_id      INT UNSIGNED NOT NULL,
  name             VARCHAR(100) NOT NULL,
  description      VARCHAR(255) NULL,
  image            VARCHAR(255) NULL,           -- nombre del archivo de la foto
  price            DECIMAL(10,2) NOT NULL,
  available_from   DATE NULL,
  available_until  DATE NULL,
  active           TINYINT(1) NOT NULL DEFAULT 1,
  created_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_products_category FOREIGN KEY (category_id) REFERENCES categories(id),
  CONSTRAINT chk_products_price CHECK (price >= 0),
  CONSTRAINT chk_products_season CHECK (available_until IS NULL OR available_from IS NULL
                                        OR available_until >= available_from)
);

-- Catalogo de ingredientes (se escriben una sola vez)
CREATE TABLE ingredients (
  id    INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name  VARCHAR(60) NOT NULL UNIQUE
);

-- Relacion N:M platillo-ingrediente. removable depende de AMBOS (2FN)
CREATE TABLE product_ingredients (
  product_id     INT UNSIGNED NOT NULL,
  ingredient_id  INT UNSIGNED NOT NULL,
  removable      TINYINT(1) NOT NULL DEFAULT 1,   -- 1 = se puede quitar, 0 = fijo
  PRIMARY KEY (product_id, ingredient_id),
  CONSTRAINT fk_pi_product    FOREIGN KEY (product_id)    REFERENCES products(id) ON DELETE CASCADE,
  CONSTRAINT fk_pi_ingredient FOREIGN KEY (ingredient_id) REFERENCES ingredients(id)
);

-- Extras con costo. El precio es el mismo en cualquier platillo
CREATE TABLE toppings (
  id      INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name    VARCHAR(60) NOT NULL UNIQUE,
  price   DECIMAL(10,2) NOT NULL,
  active  TINYINT(1) NOT NULL DEFAULT 1,
  CONSTRAINT chk_toppings_price CHECK (price >= 0)
);

-- Relacion N:M: (muchos a muchos) que toppings admite cada platillo //HASTA AQUI SPRINT 2: MENU QUE ARMA EL ADMIN
CREATE TABLE product_toppings (
  product_id  INT UNSIGNED NOT NULL,
  topping_id  INT UNSIGNED NOT NULL,
  PRIMARY KEY (product_id, topping_id),
  CONSTRAINT fk_pt_product FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
  CONSTRAINT fk_pt_topping FOREIGN KEY (topping_id) REFERENCES toppings(id)
);

-- Ofertas: precio especial por un lapso definido por el administrador // SPRINT 3: OFERTAS
CREATE TABLE offers (
  id             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  product_id     INT UNSIGNED NOT NULL,
  special_price  DECIMAL(10,2) NOT NULL,
  start_date     DATE NOT NULL,
  end_date       DATE NOT NULL,
  active         TINYINT(1) NOT NULL DEFAULT 1,
  created_by     INT UNSIGNED NOT NULL,
  created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_offers_product FOREIGN KEY (product_id) REFERENCES products(id),
  CONSTRAINT fk_offers_user    FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT chk_offers_dates  CHECK (end_date >= start_date),
  CONSTRAINT chk_offers_price  CHECK (special_price >= 0)
);


-- =====================================================================
-- MODULO 5 y 6 (parte 1). CLIENTES, SALONES Y BRINCOLINES
-- Se crean antes que las comandas porque estas apuntan a events.
-- =====================================================================

-- Clientes / responsables de rentas y eventos 
CREATE TABLE customers (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name        VARCHAR(100) NOT NULL,
  phone       VARCHAR(20)  NOT NULL,
  address     VARCHAR(255) NOT NULL,
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE space_categories (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name        VARCHAR(50) NOT NULL UNIQUE,
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO space_categories (name) VALUES ('Chico'), ('Mediano'), ('Grande'), ('Sin brincolines');

-- Salones: chico (30), mediano (60), grande (100)          
CREATE TABLE spaces (
  id                 TINYINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name               VARCHAR(30) NOT NULL UNIQUE,
  capacity           SMALLINT UNSIGNED NOT NULL,
  price              DECIMAL(10,2) NOT NULL,
  deposit_amount     DECIMAL(10,2) NOT NULL DEFAULT 1000.00, -- cuota de garantia; la define el administrador
  included_bouncers  TINYINT UNSIGNED NOT NULL,          -- chico/mediano 1, grande 2
  furniture          VARCHAR(255) NOT NULL,              -- mesas, sillas, manteles, bocina
  image              VARCHAR(255) NULL,                  -- nombre del archivo de la foto (opcional)
  category_id        INT UNSIGNED NULL,                  -- categoria (opcional); NULL = sin categoria
  active             TINYINT(1) NOT NULL DEFAULT 1,
  CONSTRAINT chk_spaces_price CHECK (price >= 0),
  CONSTRAINT chk_spaces_deposit CHECK (deposit_amount >= 0),
  CONSTRAINT fk_spaces_categoria FOREIGN KEY (category_id) REFERENCES space_categories(id) ON DELETE SET NULL
);

-- Eventos en salon. UNIQUE(space_id, event_date): un evento por salon por dia
CREATE TABLE events (
  id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  space_id        TINYINT UNSIGNED NOT NULL,
  customer_id     INT UNSIGNED NOT NULL,            -- responsable del evento
  event_date      DATE NOT NULL,                    -- horario fijo del evento: de 10:00 am a 10:00 pm de este mismo dia
  -- SPRINT 8: la fecha mientras el evento este vigente y NULL si esta cancelado (asi la fecha vuelve a quedar libre)
  active_date     DATE AS (IF(status = 'cancelado', NULL, event_date)) STORED,
  space_price     DECIMAL(10,2) NOT NULL,           -- precio del salon al apartar (historico)
  deposit_amount  DECIMAL(10,2) NOT NULL DEFAULT 1000.00,
  status          ENUM('apartado','en_curso','finalizado','cancelado') NOT NULL DEFAULT 'apartado',
  delivered_at    DATETIME NULL,                    -- entrega del salon al responsable
  delivered_by    INT UNSIGNED NULL,                -- SPRINT 7: quien lo entrego
  received_at     DATETIME NULL,                    -- recepcion al terminar
  received_by     INT UNSIGNED NULL,                -- SPRINT 7: quien lo recibio
  clean_ok        TINYINT(1) NULL,                  -- NULL = aun no se revisa
  deposit_result  ENUM('devuelta','retenida') NULL, -- decision sobre la cuota de garantia
  notes           VARCHAR(255) NULL,
  created_by      INT UNSIGNED NOT NULL,
  created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_events_space_active (space_id, active_date),   -- un salon, un evento vigente por dia
  CONSTRAINT fk_events_space    FOREIGN KEY (space_id)    REFERENCES spaces(id),
  CONSTRAINT fk_events_customer FOREIGN KEY (customer_id) REFERENCES customers(id),
  CONSTRAINT fk_events_user     FOREIGN KEY (created_by)  REFERENCES users(id),
  CONSTRAINT fk_events_deliverer FOREIGN KEY (delivered_by) REFERENCES users(id),
  CONSTRAINT fk_events_receiver  FOREIGN KEY (received_by)  REFERENCES users(id),
  -- la hora y quien lo hizo van juntos (los dos o ninguno)
  CONSTRAINT chk_events_delivery  CHECK ((delivered_at IS NULL) = (delivered_by IS NULL)),
  CONSTRAINT chk_events_reception CHECK ((received_at  IS NULL) = (received_by  IS NULL))
);

-- SPRINT 7: dano que el cajero encontro al recibir el salon. Relacion 1 a 1 OPCIONAL con el evento:
-- solo existe una fila cuando el salon NO quedo limpio y sin danos (igual que rental_damages).
-- El excedente que se cobra (costo - garantia) NO se guarda: se calcula, y el cobro queda en cash_movements.
CREATE TABLE event_damages (
  event_id     INT UNSIGNED PRIMARY KEY,         -- PK y FK a la vez = relacion 1 a 1
  description  VARCHAR(255) NOT NULL,            -- que paso (limpieza, dano, objeto roto...)
  cost         DECIMAL(10,2) NOT NULL,           -- costo total del dano; la garantia se descuenta de aqui
  CONSTRAINT fk_event_damages_event FOREIGN KEY (event_id) REFERENCES events(id),
  CONSTRAINT chk_event_damages_cost CHECK (cost >= 0)
);

-- SPRINT 8 (pulido): categorias de brincolines (ninos, ninas, acuaticos...), las administra el administrador.
-- Cada brincolin tiene UNA categoria (opcional). Si se elimina la categoria, sus brincolines quedan sin categoria.
CREATE TABLE bouncer_categories (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name        VARCHAR(50) NOT NULL UNIQUE,
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO bouncer_categories (name) VALUES
  ('Niños'), ('Niñas'), ('Acuáticos'), ('Pequeños'), ('Grandes');

-- Inventario de brincolines                               
-- status = estado FISICO; las fechas ocupadas viven en bouncer_bookings
CREATE TABLE bouncers (
  id                    INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name                  VARCHAR(100) NOT NULL,
  measures              VARCHAR(60)  NOT NULL,        -- ej. "4 x 4 x 3 m"
  motors                TINYINT UNSIGNED NOT NULL,
  install_requirements  VARCHAR(255) NOT NULL,
  price                 DECIMAL(10,2) NOT NULL,       -- precio por dia
  image                 VARCHAR(255) NULL,            -- nombre del archivo de la foto
  category_id           INT UNSIGNED NULL,            -- categoria (opcional); NULL = sin categoria
  status                ENUM('disponible','rentado','en_verificacion','en_limpieza','danado')
                        NOT NULL DEFAULT 'disponible',
  active                TINYINT(1) NOT NULL DEFAULT 1, -- 0 = dado de baja
  -- Aviso de Limpieza: "ya esta reparado y limpio". Solo tiene valor mientras status = 'danado';
  -- el administrador lo ve en Garantias y sube el brincolin a 'disponible' (ahi se borra el aviso)
  repair_notified_at    DATETIME NULL,
  repair_notified_by    INT UNSIGNED NULL,
  created_at            TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at            TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT chk_bouncers_price CHECK (price >= 0),
  CONSTRAINT fk_bouncers_repair_by FOREIGN KEY (repair_notified_by) REFERENCES users(id),
  CONSTRAINT fk_bouncers_categoria FOREIGN KEY (category_id) REFERENCES bouncer_categories(id) ON DELETE SET NULL
);

-- SPRINT 8 (pulido): brincolines que cada salon puede ofrecer (relacion N:M salon-brincolin).
-- Un salon SIN filas aqui acepta todos los brincolines libres (como antes). Lo configura el administrador en Editar salon.
CREATE TABLE space_bouncers (
  space_id    TINYINT UNSIGNED NOT NULL,
  bouncer_id  INT UNSIGNED NOT NULL,
  PRIMARY KEY (space_id, bouncer_id),
  CONSTRAINT fk_sb_space   FOREIGN KEY (space_id)   REFERENCES spaces(id)   ON DELETE CASCADE,
  CONSTRAINT fk_sb_bouncer FOREIGN KEY (bouncer_id) REFERENCES bouncers(id) ON DELETE CASCADE
);

-- Renta de brincolin a domicilio. El brincolin y la fecha estan en bouncer_bookings
--
-- SPRINT 6: la revision del brincolin al regresar a la tienda la hace LIMPIEZA (rol nuevo).
-- Ciclo de status de una renta normal:
--   agendada -> (Limpieza pulsa "Recibido") en_verificacion -> (Limpieza pulsa "Listo") finalizada
--   si Limpieza lo encuentra danado, la renta se queda en en_verificacion hasta que el
--   ADMINISTRADOR decide el origen del dano (cliente o negocio) y, si es del cliente, su costo.
--   'cancelada' = el negocio devolvio el pago completo (HU-24). 'entregada' no se usa.
CREATE TABLE bouncer_rentals (
  id                   INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  customer_id          INT UNSIGNED NOT NULL,
  delivery_address     VARCHAR(255) NOT NULL,         -- depende de la renta, no del cliente
  price                DECIMAL(10,2) NOT NULL,        -- precio al rentar (historico)
  deposit_amount       DECIMAL(10,2) NOT NULL DEFAULT 800.00,
  status               ENUM('agendada','entregada','en_verificacion','finalizada','cancelada')
                       NOT NULL DEFAULT 'agendada',
  -- Recibido: Limpieza registra que el brincolin ya regreso a la tienda
  received_by          INT UNSIGNED NULL,
  received_at          DATETIME NULL,
  -- Verificacion y limpieza lista (o dano encontrado), tambien de Limpieza.
  -- Si es 'danado', el detalle vive en rental_damages (tabla de abajo).
  verification_result  ENUM('funciona','danado') NULL,
  verified_by          INT UNSIGNED NULL,
  verified_at          DATETIME NULL,
  -- SPRINT 8: al cancelar la renta se borra su reserva (la fecha queda libre); aqui queda lo que tenia, para el historico
  cancelled_bouncer_id INT UNSIGNED NULL,
  cancelled_date       DATE NULL,
  created_by           INT UNSIGNED NOT NULL,
  created_at           TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_rentals_customer FOREIGN KEY (customer_id) REFERENCES customers(id),
  CONSTRAINT fk_rentals_receiver FOREIGN KEY (received_by) REFERENCES users(id),
  CONSTRAINT fk_rentals_verifier FOREIGN KEY (verified_by) REFERENCES users(id),
  CONSTRAINT fk_rentals_cancelled_bouncer FOREIGN KEY (cancelled_bouncer_id) REFERENCES bouncers(id),
  CONSTRAINT fk_rentals_creator  FOREIGN KEY (created_by)  REFERENCES users(id)
);

-- SPRINT 6: dano de un brincolin rentado. Relacion 1 a 1 OPCIONAL con la renta: solo existe
-- una fila cuando Limpieza encontro dano (asi bouncer_rentals no carga columnas casi siempre NULL).
-- Paso 1 (Limpieza): crea la fila con 'description'.
-- Paso 2 (ADMINISTRADOR): llena origin y, si fue del cliente, cost. El cobro NO se guarda: se calcula
-- (excedente = cost - deposit_amount, si es positivo) y queda en cash_movements.
CREATE TABLE rental_damages (
  rental_id    INT UNSIGNED PRIMARY KEY,               -- PK y FK a la vez = relacion 1 a 1
  description  VARCHAR(255) NOT NULL,                  -- lo que vio Limpieza
  origin       ENUM('cliente','negocio') NULL,         -- NULL = el administrador aun no decide
  cost         DECIMAL(10,2) NULL,                     -- costo total del dano, solo si es del cliente
  assessed_by  INT UNSIGNED NULL,
  assessed_at  DATETIME NULL,
  CONSTRAINT fk_damages_rental   FOREIGN KEY (rental_id)   REFERENCES bouncer_rentals(id),
  CONSTRAINT fk_damages_assessor FOREIGN KEY (assessed_by) REFERENCES users(id),
  CONSTRAINT chk_damages_cost   CHECK (cost IS NULL OR (origin = 'cliente' AND cost >= 0)),
  -- decidir el origen y dejar constancia de quien lo decidio van juntos
  CONSTRAINT chk_damages_assessed CHECK ((origin IS NULL) = (assessed_by IS NULL))
);

-- AGENDA UNICA de brincolines (rentas y eventos comparten inventario)
-- UNIQUE(bouncer_id, booking_date): MySQL impide apartar dos veces el mismo dia
CREATE TABLE bouncer_bookings (
  id            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  bouncer_id    INT UNSIGNED NOT NULL,
  booking_date  DATE NOT NULL,
  rental_id     INT UNSIGNED NULL UNIQUE,   -- 1:1 con la renta
  event_id      INT UNSIGNED NULL,          -- 1:N con el evento (1 o 2 brincolines)
  UNIQUE KEY uq_bookings_bouncer_date (bouncer_id, booking_date),
  CONSTRAINT fk_bookings_bouncer FOREIGN KEY (bouncer_id) REFERENCES bouncers(id),
  CONSTRAINT fk_bookings_rental  FOREIGN KEY (rental_id)  REFERENCES bouncer_rentals(id),
  CONSTRAINT fk_bookings_event   FOREIGN KEY (event_id)   REFERENCES events(id),
  -- la reserva es de una renta O de un evento, nunca de ambos ni de ninguno
  CONSTRAINT chk_bookings_owner CHECK ((rental_id IS NULL) <> (event_id IS NULL))
);

-- SPRINT 6 (HU-24): cambios de brincolin por un dano causado por el NEGOCIO antes del evento
-- (falla al instalarlo). Es el historial: la agenda (bouncer_bookings) solo guarda el brincolin
-- ACTUAL de la renta, aqui queda cual era el original, cual lo sustituyo y por que.
CREATE TABLE bouncer_replacements (
  id               INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  rental_id        INT UNSIGNED NOT NULL,
  old_bouncer_id   INT UNSIGNED NOT NULL,            -- el que fallo (queda como 'danado')
  new_bouncer_id   INT UNSIGNED NOT NULL,            -- el que lo sustituye ese mismo dia
  reason           VARCHAR(255) NOT NULL,
  created_by       INT UNSIGNED NOT NULL,            -- cajero que atendio el dano
  created_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_repl_rental FOREIGN KEY (rental_id)      REFERENCES bouncer_rentals(id),
  CONSTRAINT fk_repl_old    FOREIGN KEY (old_bouncer_id) REFERENCES bouncers(id),
  CONSTRAINT fk_repl_new    FOREIGN KEY (new_bouncer_id) REFERENCES bouncers(id),
  CONSTRAINT fk_repl_user   FOREIGN KEY (created_by)     REFERENCES users(id),
  CONSTRAINT chk_repl_distinct CHECK (old_bouncer_id <> new_bouncer_id)
);


-- =====================================================================
-- MODULO 3. COMANDAS                                 
-- =====================================================================

-- La comanda. type 'evento' = alimentos de un evento (event_id + deliver_at)
-- El total NO se guarda: es la suma de sus partidas y toppings
CREATE TABLE orders (
  id             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  type           ENUM('aqui','llevar','evento') NOT NULL,
  customer_name  VARCHAR(100) NULL,           -- aqui / llevar
  table_number   SMALLINT UNSIGNED NULL,      -- solo 'aqui'
  event_id       INT UNSIGNED NULL,           -- solo 'evento'
  deliver_at     DATETIME NULL,               -- hora de entrega de alimentos del evento
  notes          VARCHAR(200) NULL,           -- nota general del pedido de evento (ej. "sin picante"); sin personalizar platillos
  status         ENUM('pendiente','en_preparacion','lista','entregada','cancelada')
                 NOT NULL DEFAULT 'pendiente',
  cashier_id     INT UNSIGNED NOT NULL,
  cook_id        INT UNSIGNED NULL,
  waiter_id      INT UNSIGNED NULL,
  created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  started_at     DATETIME NULL,
  ready_at       DATETIME NULL,
  delivered_at   DATETIME NULL,
  cancelled_at   DATETIME NULL,
  KEY idx_orders_kitchen (status, created_at),  -- pantalla de cocina en orden de llegada
  CONSTRAINT fk_orders_event   FOREIGN KEY (event_id)   REFERENCES events(id),
  CONSTRAINT fk_orders_cashier FOREIGN KEY (cashier_id) REFERENCES users(id),
  CONSTRAINT fk_orders_cook    FOREIGN KEY (cook_id)    REFERENCES users(id),
  CONSTRAINT fk_orders_waiter  FOREIGN KEY (waiter_id)  REFERENCES users(id),
  CONSTRAINT chk_orders_type CHECK (
       (type = 'aqui'   AND table_number IS NOT NULL AND event_id IS NULL)
    OR (type = 'llevar' AND table_number IS NULL     AND event_id IS NULL)
    OR (type = 'evento' AND event_id IS NOT NULL     AND deliver_at IS NOT NULL)
  )
);

-- Equipo de cocina de un pedido de EVENTO (relacion N:M cocinero-pedido).
-- Un pedido grande (ej. 100 hamburguesas) lo preparan varios cocineros: el que lo empieza y los que
-- se unen despues. Las comandas normales NO usan esta tabla: las prepara un solo cocinero (orders.cook_id).
CREATE TABLE order_cooks (
  order_id   INT UNSIGNED NOT NULL,
  cook_id    INT UNSIGNED NOT NULL,
  joined_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (order_id, cook_id),
  CONSTRAINT fk_oc_order FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
  CONSTRAINT fk_oc_cook  FOREIGN KEY (cook_id)  REFERENCES users(id)
);

-- Cada platillo de la comanda
CREATE TABLE order_items (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  order_id    INT UNSIGNED NOT NULL,
  product_id  INT UNSIGNED NOT NULL,
  quantity    SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  unit_price  DECIMAL(10,2) NOT NULL,        -- precio (u oferta) al vender: historico
  CONSTRAINT fk_items_order   FOREIGN KEY (order_id)   REFERENCES orders(id) ON DELETE CASCADE,
  CONSTRAINT fk_items_product FOREIGN KEY (product_id) REFERENCES products(id),
  CONSTRAINT chk_items_quantity CHECK (quantity > 0)
);

-- Relacion N:M: ingredientes que el cliente pidio quitar ("sin cebolla")
CREATE TABLE order_item_removed_ingredients (
  order_item_id  INT UNSIGNED NOT NULL,
  ingredient_id  INT UNSIGNED NOT NULL,
  PRIMARY KEY (order_item_id, ingredient_id),
  CONSTRAINT fk_oiri_item       FOREIGN KEY (order_item_id) REFERENCES order_items(id) ON DELETE CASCADE,
  CONSTRAINT fk_oiri_ingredient FOREIGN KEY (ingredient_id) REFERENCES ingredients(id)
);

-- Relacion N:M: toppings agregados a una partida
CREATE TABLE order_item_toppings (
  order_item_id  INT UNSIGNED NOT NULL,
  topping_id     INT UNSIGNED NOT NULL,
  price          DECIMAL(10,2) NOT NULL,     -- precio del topping al vender: historico
  PRIMARY KEY (order_item_id, topping_id),
  CONSTRAINT fk_oit_item    FOREIGN KEY (order_item_id) REFERENCES order_items(id) ON DELETE CASCADE,
  CONSTRAINT fk_oit_topping FOREIGN KEY (topping_id)    REFERENCES toppings(id)
);


-- =====================================================================
-- MODULO 4. CAJA Y AUTORIZACIONES               
-- =====================================================================

-- Turno de caja de cada cajero. Al cerrarse es el CORTE DEL DIA.
-- Abierta = closed_at IS NULL. Esperado y diferencia se calculan.
CREATE TABLE cash_sessions (
  id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id         INT UNSIGNED NOT NULL,
  opening_amount  DECIMAL(10,2) NOT NULL,   -- fondo inicial
  opened_at       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  closed_at       DATETIME NULL,
  counted_cash    DECIMAL(10,2) NULL,       -- efectivo contado al cerrar
  CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT chk_sessions_opening CHECK (opening_amount >= 0)
);

-- Solicitudes de cancelacion y devolucion que aprueba el administrador
CREATE TABLE approval_requests (
  id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  -- SPRINT 6: tres tipos nuevos, todos de brincolines y todos ligados a una renta (rental_id):
  --   devolucion_garantia      -> Limpieza dejo el brincolin listo: se devuelve la garantia
  --   devolucion_pago_completo -> dano del negocio (HU-24): se devuelve renta + garantia
  --   devolucion_diferencia    -> dano del negocio (HU-24): cambio a un brincolin mas barato
  -- ('devolucion' queda sin uso)
  type            ENUM('cancelacion_comanda','devolucion','cancelacion_alimentos_evento',
                       'devolucion_garantia','devolucion_pago_completo','devolucion_diferencia',
                       'devolucion_garantia_evento',             -- SPRINT 7: garantia de un salon (event_id)
                       'cancelacion_renta','cancelacion_evento') NOT NULL,   -- SPRINT 8: cancelar una renta de brincolin / un evento
  reason          VARCHAR(255) NOT NULL,
  amount          DECIMAL(10,2) NULL,        -- monto a devolver (puede ser parcial)
  order_id        INT UNSIGNED NULL,         -- comanda o alimentos de evento a cancelar
  payment_id      INT UNSIGNED NULL,         -- pago a devolver
  rental_id       INT UNSIGNED NULL,         -- renta de brincolin a la que pertenece la devolucion
  event_id        INT UNSIGNED NULL,         -- SPRINT 7: evento al que pertenece la devolucion de garantia del salon
  status          ENUM('pendiente','aprobada','rechazada') NOT NULL DEFAULT 'pendiente',
  requested_by    INT UNSIGNED NOT NULL,
  reviewed_by     INT UNSIGNED NULL,
  review_comment  VARCHAR(255) NULL,
  created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reviewed_at     DATETIME NULL,
  CONSTRAINT fk_requests_order     FOREIGN KEY (order_id)     REFERENCES orders(id),
  CONSTRAINT fk_requests_rental    FOREIGN KEY (rental_id)    REFERENCES bouncer_rentals(id),
  CONSTRAINT fk_requests_requester FOREIGN KEY (requested_by) REFERENCES users(id),
  CONSTRAINT fk_requests_reviewer  FOREIGN KEY (reviewed_by)  REFERENCES users(id),
  CONSTRAINT fk_requests_event     FOREIGN KEY (event_id)     REFERENCES events(id),
  CONSTRAINT chk_requests_target CHECK (order_id IS NOT NULL OR payment_id IS NOT NULL OR rental_id IS NOT NULL OR event_id IS NOT NULL)
);

-- Todo el dinero de clientes: cobros y devoluciones de las tres lineas de venta.
-- El area se deduce de que columna esta llena (order / rental / event), por eso no
-- hay columna "area". El cajero se obtiene de la sesion (3FN).
CREATE TABLE payments (
  id                   INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  cash_session_id      INT UNSIGNED NOT NULL,
  kind                 ENUM('cobro','devolucion') NOT NULL DEFAULT 'cobro',
  concept              ENUM('comanda','renta_brincolin','anticipo_evento','saldo_evento',
                            'pago_total_evento','garantia') NOT NULL,
  method               ENUM('efectivo','transferencia','tarjeta') NOT NULL,
  amount               DECIMAL(10,2) NOT NULL,
  received_amount      DECIMAL(10,2) NULL,   -- efectivo entregado por el cliente (cambio = received - amount)
  reference            VARCHAR(50) NULL,     -- folio de tarjeta o transferencia
  order_id             INT UNSIGNED NULL,
  rental_id            INT UNSIGNED NULL,
  event_id             INT UNSIGNED NULL,
  approval_request_id  INT UNSIGNED NULL,    -- solo devoluciones: la solicitud que la autorizo
  created_at           TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_payments_session FOREIGN KEY (cash_session_id)     REFERENCES cash_sessions(id),
  CONSTRAINT fk_payments_order   FOREIGN KEY (order_id)            REFERENCES orders(id),
  CONSTRAINT fk_payments_rental  FOREIGN KEY (rental_id)           REFERENCES bouncer_rentals(id),
  CONSTRAINT fk_payments_event   FOREIGN KEY (event_id)            REFERENCES events(id),
  CONSTRAINT fk_payments_request FOREIGN KEY (approval_request_id) REFERENCES approval_requests(id),
  CONSTRAINT chk_payments_amount CHECK (amount > 0),
  -- cada pago pertenece exactamente a una venta
  CONSTRAINT chk_payments_owner CHECK (
    (order_id IS NOT NULL) + (rental_id IS NOT NULL) + (event_id IS NOT NULL) = 1
  ),
  -- una devolucion siempre lleva la autorizacion del administrador
  CONSTRAINT chk_payments_refund CHECK (kind = 'cobro' OR approval_request_id IS NOT NULL)
);

-- approval_requests apunta a payments, que se crea despues: se agrega la llave aqui
ALTER TABLE approval_requests
  ADD CONSTRAINT fk_requests_payment FOREIGN KEY (payment_id) REFERENCES payments(id);

-- Entradas y salidas manuales de la caja, siempre con motivo
-- (ej. cobro por dano de brincolin causado por el cliente = entrada)
CREATE TABLE cash_movements (
  id               INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  cash_session_id  INT UNSIGNED NOT NULL,
  type             ENUM('entrada','salida') NOT NULL,
  amount           DECIMAL(10,2) NOT NULL,
  reason           VARCHAR(255) NOT NULL,
  rental_id        INT UNSIGNED NULL,        -- SPRINT 6: renta de brincolin cuyo dano (del cliente) origino la entrada
  event_id         INT UNSIGNED NULL,        -- SPRINT 7: evento en salon cuyo dano (del cliente) origino la entrada
  created_by       INT UNSIGNED NULL,        -- NUEVO: administrador que registró el movimiento
  created_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  -- una renta tiene como maximo UN cobro de dano (los NULL no cuentan: las demas entradas/salidas no se ven afectadas)
  UNIQUE KEY uq_movements_rental (rental_id),
  UNIQUE KEY uq_movements_event (event_id),   -- maximo UN cobro de dano por evento
  CONSTRAINT fk_movements_session FOREIGN KEY (cash_session_id) REFERENCES cash_sessions(id),
  CONSTRAINT fk_movements_rental  FOREIGN KEY (rental_id)       REFERENCES bouncer_rentals(id),
  CONSTRAINT fk_movements_creator FOREIGN KEY (created_by)      REFERENCES users(id),  -- NUEVO
  CONSTRAINT fk_movements_event   FOREIGN KEY (event_id)        REFERENCES events(id),
  CONSTRAINT chk_movements_amount CHECK (amount > 0),
  -- un movimiento es de una renta O de un evento, nunca de ambos
  CONSTRAINT chk_movements_owner  CHECK (rental_id IS NULL OR event_id IS NULL)
);