-- OPTIMA 0007 — copia de seguridad de movimientos (solo PRODUCCIÓN, proyecto optima-produccion).
-- Para qué: guardar la historia de movimientos antes de borrarlos de Airtable (tope de registros).
-- Solo AGREGA un esquema y una tabla nuevos. No toca contratos, ciclo de vida ni nada existente.
-- Antes de correrla: crear el rol optima_prod_archivo (LOGIN, NOSUPERUSER, NOBYPASSRLS, NOCREATEDB,
-- NOCREATEROLE, NOINHERIT) con contraseña propia generada localmente (nunca por el chat).
BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'optima_prod_archivo') THEN
    RAISE EXCEPTION 'Falta crear el rol optima_prod_archivo antes de esta migración';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'optima_prod_archivo'
             AND (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication)) THEN
    RAISE EXCEPTION 'El rol optima_prod_archivo tiene privilegios de más';
  END IF;
END
$$;

CREATE SCHEMA IF NOT EXISTS optima_operativo;

CREATE TABLE optima_operativo.movimientos_archivo (
  empresa_id TEXT NOT NULL CHECK (length(empresa_id) = 16 AND left(empresa_id, 4) = 'emp_'),
  airtable_id TEXT NOT NULL CHECK (length(airtable_id) = 17 AND left(airtable_id, 3) = 'rec'),
  numero BIGINT,
  fecha_hora TIMESTAMPTZ NOT NULL,
  tipo TEXT,
  motivo TEXT,
  cantidad NUMERIC(14,3) NOT NULL,
  producto_codigo TEXT,
  producto_nombre TEXT,
  ubicacion_origen TEXT,
  ubicacion_destino TEXT,
  vencimiento DATE,
  observaciones TEXT,
  responsable_id TEXT,
  procesado BOOLEAN NOT NULL DEFAULT false,
  error_motor TEXT,
  fecha_procesado TIMESTAMPTZ,
  archivado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
  actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (empresa_id, airtable_id)
);

CREATE INDEX movimientos_archivo_fecha ON optima_operativo.movimientos_archivo (empresa_id, fecha_hora);
CREATE INDEX movimientos_archivo_producto ON optima_operativo.movimientos_archivo (empresa_id, producto_codigo, fecha_hora);

-- Aislamiento por empresa (igual que el resto de las tablas).
ALTER TABLE optima_operativo.movimientos_archivo ENABLE ROW LEVEL SECURITY;
ALTER TABLE optima_operativo.movimientos_archivo FORCE ROW LEVEL SECURITY;
CREATE POLICY movimientos_archivo_empresa ON optima_operativo.movimientos_archivo
  FOR ALL USING (empresa_id = NULLIF(current_setting('optima.empresa_id', true), ''))
  WITH CHECK (empresa_id = NULLIF(current_setting('optima.empresa_id', true), ''));

REVOKE ALL ON SCHEMA optima_operativo FROM PUBLIC;
REVOKE ALL ON optima_operativo.movimientos_archivo FROM PUBLIC;

-- El archivador puede leer, agregar y actualizar; NO puede borrar.
GRANT USAGE ON SCHEMA optima_operativo TO optima_prod_archivo;
GRANT SELECT, INSERT, UPDATE ON optima_operativo.movimientos_archivo TO optima_prod_archivo;

-- El lector de la aplicación solo mira.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'optima_prod_reader') THEN
    GRANT USAGE ON SCHEMA optima_operativo TO optima_prod_reader;
    GRANT SELECT ON optima_operativo.movimientos_archivo TO optima_prod_reader;
  END IF;
END
$$;

-- Control final: el archivador tiene exactamente SELECT, INSERT y UPDATE (sin DELETE).
DO $$
BEGIN
  IF NOT (has_table_privilege('optima_prod_archivo','optima_operativo.movimientos_archivo','SELECT')
      AND has_table_privilege('optima_prod_archivo','optima_operativo.movimientos_archivo','INSERT')
      AND has_table_privilege('optima_prod_archivo','optima_operativo.movimientos_archivo','UPDATE')
      AND NOT has_table_privilege('optima_prod_archivo','optima_operativo.movimientos_archivo','DELETE')) THEN
    RAISE EXCEPTION 'Permisos del archivador incorrectos';
  END IF;
END
$$;

COMMIT;
