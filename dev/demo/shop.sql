-- Demo data for the README screenshots: dev/tour/readme-shots.sh loads it into the
-- compose MySQL. Not part of the test seed.
-- All names are invented. Rows are generated deterministically, so every run looks the same.
SET NAMES utf8mb4;
DROP DATABASE IF EXISTS shop;
CREATE DATABASE shop;
USE shop;

CREATE TABLE customers (
  id         INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name       VARCHAR(80)  NOT NULL,
  email      VARCHAR(120) NOT NULL UNIQUE,
  country    CHAR(2)      NOT NULL,
  created_at DATETIME     NOT NULL
) COMMENT 'People who have placed at least one order';

CREATE TABLE products (
  id    INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  sku   VARCHAR(16)   NOT NULL UNIQUE,
  name  VARCHAR(80)   NOT NULL,
  price DECIMAL(10,2) NOT NULL,
  stock INT           NOT NULL DEFAULT 0
);

CREATE TABLE orders (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  customer_id INT UNSIGNED NOT NULL,
  status      ENUM('pending','paid','shipped','cancelled') NOT NULL DEFAULT 'pending',
  ordered_at  DATETIME(3)  NOT NULL,
  total       DECIMAL(12,2) NOT NULL,
  note        VARCHAR(200) NULL,
  KEY idx_orders_customer (customer_id, ordered_at),
  CONSTRAINT fk_orders_customer FOREIGN KEY (customer_id) REFERENCES customers (id)
);

CREATE TABLE order_items (
  order_id   INT UNSIGNED NOT NULL,
  product_id INT UNSIGNED NOT NULL,
  quantity   SMALLINT UNSIGNED NOT NULL,
  unit_price DECIMAL(10,2) NOT NULL,
  PRIMARY KEY (order_id, product_id),
  CONSTRAINT fk_items_order FOREIGN KEY (order_id) REFERENCES orders (id),
  CONSTRAINT fk_items_product FOREIGN KEY (product_id) REFERENCES products (id)
);

CREATE VIEW customer_revenue AS
  SELECT c.id, c.name, c.country, COUNT(o.id) AS orders, SUM(o.total) AS revenue
  FROM customers c JOIN orders o ON o.customer_id = c.id
  WHERE o.status <> 'cancelled'
  GROUP BY c.id, c.name, c.country;

INSERT INTO customers (name, email, country, created_at) VALUES
  ('Giulia Serra',      'giulia.serra@example.com',     'IT', '2025-01-14 09:12:00'),
  ('Lukas Becker',      'lukas.becker@example.com',     'DE', '2025-01-20 15:40:00'),
  ('Ana Ribeiro',       'ana.ribeiro@example.com',      'PT', '2025-02-02 11:05:00'),
  ('Tomás Navarro',     'tomas.navarro@example.com',    'ES', '2025-02-11 18:22:00'),
  ('Claire Dubois',     'claire.dubois@example.com',    'FR', '2025-02-27 08:47:00'),
  ('Marco Pinna',       'marco.pinna@example.com',      'IT', '2025-03-03 13:30:00'),
  ('Sofia Lindqvist',   'sofia.lindqvist@example.com',  'SE', '2025-03-19 10:10:00'),
  ('Jan Kowalski',      'jan.kowalski@example.com',     'PL', '2025-04-01 16:55:00'),
  ('Emma de Vries',     'emma.devries@example.com',     'NL', '2025-04-12 09:00:00'),
  ('Oliver Hughes',     'oliver.hughes@example.com',    'GB', '2025-04-28 20:15:00'),
  ('Chiara Melis',      'chiara.melis@example.com',     'IT', '2025-05-06 07:45:00'),
  ('Mateo García',      'mateo.garcia@example.com',     'ES', '2025-05-21 12:12:00'),
  ('Ingrid Hansen',     'ingrid.hansen@example.com',    'NO', '2025-06-02 14:30:00'),
  ('Paul Schneider',    'paul.schneider@example.com',   'AT', '2025-06-18 17:05:00'),
  ('Léa Martin',        'lea.martin@example.com',       'FR', '2025-07-01 08:20:00'),
  ('Nikos Papadopoulos','nikos.papadopoulos@example.com','GR', '2025-07-15 19:40:00'),
  ('Eva Novak',         'eva.novak@example.com',        'CZ', '2025-08-03 10:35:00'),
  ('Aoife Byrne',       'aoife.byrne@example.com',      'IE', '2025-08-22 15:15:00'),
  ('Davide Usai',       'davide.usai@example.com',      'IT', '2025-09-09 11:50:00'),
  ('Mia Johansson',     'mia.johansson@example.com',    'SE', '2025-09-30 09:25:00'),
  ('Pieter Janssens',   'pieter.janssens@example.com',  'BE', '2025-10-14 13:05:00'),
  ('Laura Fischer',     'laura.fischer@example.com',    'CH', '2025-11-02 16:45:00'),
  ('Rui Costa',         'rui.costa@example.com',        'PT', '2025-11-20 18:30:00'),
  ('Elena Popescu',     'elena.popescu@example.com',    'RO', '2025-12-05 08:55:00');

INSERT INTO products (sku, name, price, stock) VALUES
  ('KB-75-BRN', 'Mechanical keyboard 75%',       129.00,  42),
  ('MS-ERG-01', 'Ergonomic mouse',                 59.90, 118),
  ('MN-27-4K',  '27" 4K monitor',                 389.00,  15),
  ('DK-USB4',   'USB4 docking station',           219.50,  27),
  ('HP-ANC-02', 'Noise-cancelling headphones',    249.00,  33),
  ('CM-HD-60',  'HD webcam 60 fps',                89.00,  64),
  ('ST-OAK-L',  'Standing desk, oak, large',      649.00,   6),
  ('CH-MESH',   'Mesh office chair',              329.00,  11),
  ('LP-ALU',    'Aluminium laptop stand',          45.00, 210),
  ('CB-C-2M',   'USB-C cable 2 m',                 12.90, 540),
  ('SSD-2TB',   'Portable SSD 2 TB',              179.00,  58),
  ('LT-DESK',   'LED desk lamp',                   39.50,  95);

-- 160 orders, spread over 2025–2026 with a deterministic pattern.
INSERT INTO orders (customer_id, status, ordered_at, total, note)
WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 160)
SELECT 1 + (i * i * 13 + i DIV 3) % 24,
       ELT(1 + (i * 11) % 10, 'shipped','shipped','paid','shipped','pending',
                              'shipped','paid','cancelled','shipped','shipped'),
       TIMESTAMP('2025-02-01') + INTERVAL i * 2 DAY + INTERVAL (i * 37) % 600 MINUTE
                               + INTERVAL ((i * 113) % 1000) * 1000 MICROSECOND,
       0,
       IF(i % 9 = 0, 'Gift wrap, please', NULL)
FROM n;

INSERT INTO order_items (order_id, product_id, quantity, unit_price)
SELECT o.id, p.id, 1 + (o.id + p.id) % 3, p.price
FROM orders o JOIN products p
  ON p.id IN (1 + o.id % 12, 1 + (o.id * 5) % 12, 1 + (o.id * 7 + 3) % 12);

UPDATE orders o
JOIN (SELECT order_id, SUM(quantity * unit_price) AS total FROM order_items GROUP BY order_id) t
  ON t.order_id = o.id
SET o.total = t.total;

-- Read-only demo account shown in the screenshots. Dev-only credentials.
CREATE USER IF NOT EXISTS 'analyst'@'%' IDENTIFIED BY 'analyst-demo';
GRANT SELECT, SHOW VIEW ON shop.* TO 'analyst'@'%';
