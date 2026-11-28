USE events_snacks;

INSERT INTO roles (name) VALUES
  ('administrador'),
  ('cajero'),
  ('cocinero'),
  ('mesero'),
  ('limpieza');

INSERT INTO areas (name) VALUES
  ('comida_rapida'),
  ('brincolines'),
  ('espacios');

-- Salones. Son tres y fijos; el administrador despues edita precio,
-- capacidad, inmobiliario y brincolines incluidos. PRECIOS DE EJEMPLO para la demo.
INSERT INTO spaces (name, capacity, price, included_bouncers, furniture) VALUES
  ('Chico',    30, 2500.00, 1, 'Mesas, sillas, manteles, juegos y bocina'),
  ('Mediano',  60, 3500.00, 1, 'Mesas, sillas, manteles, juegos y bocina'),
  ('Grande',  100, 5000.00, 2, 'Mesas, sillas, manteles, juegos y bocina');
