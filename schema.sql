-- Conciliacion bancaria. Base D1 propia; nada se escribe en Odoo.
CREATE TABLE IF NOT EXISTS empresas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL UNIQUE,
  odoo_company_id INTEGER,          -- solo Latinbien (1); NULL = empresa llevada en Excel
  activa INTEGER NOT NULL DEFAULT 1
);

-- Cada carga masiva (Excel/CSV del libro o estado de cuenta). Anular un lote borra sus partidas.
CREATE TABLE IF NOT EXISTS lotes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id),
  tipo TEXT NOT NULL CHECK (tipo IN ('libro', 'banco')),
  banco TEXT,                        -- clave del banco (estados de cuenta)
  archivo TEXT,
  filas INTEGER NOT NULL,
  repetidas INTEGER NOT NULL DEFAULT 0,
  usuario TEXT NOT NULL,
  at INTEGER NOT NULL
);

-- Registro interno (libro): fecha, referencia, monto, nombre, banco.
CREATE TABLE IF NOT EXISTS libro (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id),
  lote_id INTEGER REFERENCES lotes(id),   -- NULL = cargado a mano
  fecha TEXT NOT NULL,
  referencia TEXT NOT NULL DEFAULT '',
  ref_norm TEXT NOT NULL DEFAULT '',
  monto REAL NOT NULL,
  nombre TEXT NOT NULL DEFAULT '',
  banco TEXT NOT NULL DEFAULT '',
  banco_clave TEXT NOT NULL DEFAULT '',
  huella TEXT NOT NULL,
  usuario TEXT NOT NULL,
  at INTEGER NOT NULL,
  UNIQUE (empresa_id, huella)
);
CREATE INDEX IF NOT EXISTS libro_fecha ON libro (empresa_id, fecha);

-- Movimientos del estado de cuenta.
CREATE TABLE IF NOT EXISTS banco_mov (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id),
  lote_id INTEGER NOT NULL REFERENCES lotes(id),
  banco_clave TEXT NOT NULL,
  fecha TEXT NOT NULL,
  referencia TEXT NOT NULL DEFAULT '',
  ref_norm TEXT NOT NULL DEFAULT '',
  descripcion TEXT NOT NULL DEFAULT '',
  monto REAL NOT NULL,
  huella TEXT NOT NULL,
  UNIQUE (empresa_id, huella)
);
CREATE INDEX IF NOT EXISTS banco_fecha ON banco_mov (empresa_id, fecha);

-- Par conciliado (1 a 1).
CREATE TABLE IF NOT EXISTS cruces (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  empresa_id INTEGER NOT NULL,
  libro_id INTEGER NOT NULL UNIQUE REFERENCES libro(id),
  banco_id INTEGER NOT NULL UNIQUE REFERENCES banco_mov(id),
  metodo TEXT NOT NULL,              -- referencia | monto_fecha | manual
  usuario TEXT NOT NULL,
  at INTEGER NOT NULL
);

-- Casilla "verificado": partida sin contraparte que alguien revisó a mano (con nota).
CREATE TABLE IF NOT EXISTS verificaciones (
  tipo TEXT NOT NULL CHECK (tipo IN ('libro', 'banco')),
  item_id INTEGER NOT NULL,
  empresa_id INTEGER NOT NULL,
  nota TEXT NOT NULL DEFAULT '',
  usuario TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (tipo, item_id)
);

CREATE TABLE IF NOT EXISTS bitacora (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  usuario TEXT NOT NULL,
  accion TEXT NOT NULL,
  detalle TEXT
);

-- Bancos y plataformas (pestaña Bancos). "palabras": como se reconoce el banco escrito a mano o en el PDF.
CREATE TABLE IF NOT EXISTS bancos (
  clave TEXT PRIMARY KEY,           -- no cambia nunca: es lo que queda guardado en cada partida
  nombre TEXT NOT NULL,
  moneda TEXT NOT NULL DEFAULT 'Bs',
  palabras TEXT NOT NULL DEFAULT '', -- separadas por coma
  activo INTEGER NOT NULL DEFAULT 1,
  orden INTEGER NOT NULL DEFAULT 100
);
INSERT OR IGNORE INTO bancos (clave, nombre, moneda, palabras, orden) VALUES
  ('provincial', 'Provincial', 'Bs', 'provincial,bbva,prov', 1),
  ('banesco', 'Banesco', 'Bs', 'banesco', 2),
  ('mercantil', 'Mercantil', 'Bs', 'mercantil', 3),
  ('venezuela', 'Banco de Venezuela', 'Bs', 'venezuela,bdv', 4),
  ('bancamiga', 'Bancamiga', 'Bs', 'bancamiga,banca amiga', 5),
  ('zelle', 'Zelle', 'US$', 'zelle', 6),
  ('binance', 'Binance', 'US$', 'binance,usdt', 7),
  ('paypal', 'PayPal', 'US$', 'paypal', 8);

INSERT OR IGNORE INTO empresas (id, nombre, odoo_company_id) VALUES (1, 'LATINOAMERICANA DE BIENES Y SERVICIOS, C.A.', 1);
INSERT OR IGNORE INTO empresas (id, nombre, odoo_company_id) VALUES (2, 'Empresa 2 (Excel)', NULL);
