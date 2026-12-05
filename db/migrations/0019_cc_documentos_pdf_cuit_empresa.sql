-- =====================================================================
-- OPTIMA · Cuentas Corrientes · 0019 — Carga de facturas en Administración (fotos y PDF)
-- Requisitos: 0008 a 0018 aplicadas.
-- Qué hace:
--   1) Permite guardar el comprobante también en PDF (además de JPEG, PNG y WEBP).
--   2) Guarda el CUIT de la empresa (la que recibe las facturas de compra y emite las de venta).
--      Con ese CUIT OPTIMA sabe si una factura es de compra o de venta, a quién pertenece,
--      y avisa si llega una factura que NO está a nombre de la empresa.
--      Se carga el CUIT 30717786706 para Frioteka (emp_cirt89292731). En la rama de prueba se corrigió con 0019b
--      (la empresa de prueba QUIROGAS es emp_xngaq4y32jji). Para otra empresa, cargar su CUIT al darla de alta.
--   3) Seguridad por empresa; OPTIMA solo puede LEER esta tabla (el CUIT no se cambia desde la aplicación).
-- =====================================================================
BEGIN;

DO $$
BEGIN
  IF to_regclass('optima_operativo.cc_documento_imagenes') IS NULL THEN
    RAISE EXCEPTION 'Falta la migración 0018. No se aplicó nada.';
  END IF;
END $$;

-- 1) PDF permitido
ALTER TABLE optima_operativo.cc_documento_imagenes DROP CONSTRAINT cc_dim_mime_ok;
ALTER TABLE optima_operativo.cc_documento_imagenes ADD CONSTRAINT cc_dim_mime_ok
  CHECK (mime IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf'));

-- 2) CUIT de la empresa
CREATE TABLE optima_operativo.cc_empresa_cuits (
  empresa_id  text        NOT NULL,
  cuit        text        NOT NULL,
  creado_en   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cc_ecu_pk      PRIMARY KEY (empresa_id, cuit),
  CONSTRAINT cc_ecu_cuit_ok CHECK (cuit ~ '^[0-9]{11}$')
);

-- Se cargan antes de activar la seguridad por empresa (después solo se puede ver la propia).
INSERT INTO optima_operativo.cc_empresa_cuits (empresa_id, cuit) VALUES
  ('emp_cirt89292731', '30717786706');

ALTER TABLE optima_operativo.cc_empresa_cuits ENABLE ROW LEVEL SECURITY;
ALTER TABLE optima_operativo.cc_empresa_cuits FORCE ROW LEVEL SECURITY;
CREATE POLICY cc_empresa_cuits_por_empresa ON optima_operativo.cc_empresa_cuits
  USING (empresa_id = current_setting('optima.empresa_id', true))
  WITH CHECK (empresa_id = current_setting('optima.empresa_id', true));

GRANT SELECT ON optima_operativo.cc_empresa_cuits TO optima_prod_reader;

-- Control final: si algo quedó distinto, se deshace todo.
DO $$
BEGIN
  IF NOT has_table_privilege('optima_prod_reader', 'optima_operativo.cc_empresa_cuits', 'SELECT')
     OR has_table_privilege('optima_prod_reader', 'optima_operativo.cc_empresa_cuits', 'INSERT')
     OR has_table_privilege('optima_cc_writer', 'optima_operativo.cc_empresa_cuits', 'INSERT')
     OR has_table_privilege('optima_cc_writer', 'optima_operativo.cc_empresa_cuits', 'UPDATE')
     OR has_table_privilege('optima_cc_writer', 'optima_operativo.cc_empresa_cuits', 'DELETE') THEN
    RAISE EXCEPTION 'Permisos distintos de lo esperado en cc_empresa_cuits.';
  END IF;
  IF (SELECT count(*) FROM pg_constraint WHERE conname = 'cc_dim_mime_ok'
        AND pg_get_constraintdef(oid) LIKE '%application/pdf%') <> 1 THEN
    RAISE EXCEPTION 'No quedó habilitado el PDF.';
  END IF;
END $$;

COMMIT;
