-- =====================================================================
-- OPTIMA · Cuentas Corrientes · 0010 — Observaciones por movimiento
-- Requisitos previos:
--   * 0008 y 0009 aplicadas.
--   * Rol optima_cc_writer creado (archivo 0010a_crear_rol_escritura_cc.sql).
-- Qué hace:
--   * Tabla cc_observaciones: notas sobre UNA factura/documento o UN pago,
--     marcadas "visible para el cliente" o "interna".
--   * Nunca se borran: "eliminar" las marca como eliminadas (queda el rastro).
--   * Seguridad por empresa (igual que el resto de las tablas cc_).
--   * Permisos exactos:
--       optima_prod_reader -> solo SELECT (para mostrarlas en pantalla).
--       optima_cc_writer   -> leer lo necesario, agregar/editar observaciones
--                             y agregar registros de auditoría. Sin DELETE.
-- =====================================================================
BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'optima_cc_writer') THEN
    RAISE EXCEPTION 'Falta crear el rol optima_cc_writer (archivo 0010a). No se aplicó nada.';
  END IF;
  IF to_regclass('optima_operativo.cc_aplicaciones') IS NULL THEN
    RAISE EXCEPTION 'Faltan las migraciones 0008/0009. No se aplicó nada.';
  END IF;
END $$;

CREATE TABLE optima_operativo.cc_observaciones (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id       text        NOT NULL,
  cuenta_id        uuid        NOT NULL,
  documento_id     uuid,
  pago_id          uuid,
  texto            text        NOT NULL,
  visible_cliente  boolean     NOT NULL,
  estado           text        NOT NULL DEFAULT 'vigente',
  version          integer     NOT NULL DEFAULT 1,
  creado_por       text        NOT NULL,
  creado_en        timestamptz NOT NULL DEFAULT now(),
  modificado_por   text,
  modificado_en    timestamptz,
  CONSTRAINT cc_obs_empresa_fmt  CHECK (length(empresa_id) = 16 AND left(empresa_id, 4) = 'emp_'),
  -- Pertenece a UN solo movimiento: una factura/documento O un pago.
  CONSTRAINT cc_obs_un_movimiento CHECK ((documento_id IS NULL) <> (pago_id IS NULL)),
  CONSTRAINT cc_obs_texto_ok     CHECK (texto = btrim(texto) AND length(texto) BETWEEN 1 AND 1000),
  CONSTRAINT cc_obs_estado_ok    CHECK (estado IN ('vigente', 'eliminada')),
  CONSTRAINT cc_obs_version_ok   CHECK (version >= 1),
  CONSTRAINT cc_obs_autor_ok     CHECK (length(creado_por) BETWEEN 1 AND 100),
  -- El movimiento tiene que ser de la MISMA empresa y de la MISMA cuenta.
  CONSTRAINT cc_obs_documento_fk FOREIGN KEY (empresa_id, cuenta_id, documento_id)
    REFERENCES optima_operativo.cc_documentos (empresa_id, cuenta_id, id),
  CONSTRAINT cc_obs_pago_fk FOREIGN KEY (empresa_id, cuenta_id, pago_id)
    REFERENCES optima_operativo.cc_pagos (empresa_id, cuenta_id, id)
);
CREATE INDEX cc_obs_cuenta_ix ON optima_operativo.cc_observaciones (empresa_id, cuenta_id);

-- Auditoría: se suma la acción 'observacion' a las permitidas.
ALTER TABLE optima_operativo.cc_auditoria DROP CONSTRAINT cc_aud_accion_ok;
ALTER TABLE optima_operativo.cc_auditoria ADD CONSTRAINT cc_aud_accion_ok
  CHECK (accion IN ('alta', 'modificacion', 'confirmacion', 'anulacion', 'aplicacion',
                    'reversion', 'espera', 'compensacion', 'importacion', 'observacion'));

-- Seguridad por empresa.
ALTER TABLE optima_operativo.cc_observaciones ENABLE ROW LEVEL SECURITY;
ALTER TABLE optima_operativo.cc_observaciones FORCE ROW LEVEL SECURITY;
CREATE POLICY cc_observaciones_por_empresa ON optima_operativo.cc_observaciones
  USING (empresa_id = current_setting('optima.empresa_id', true))
  WITH CHECK (empresa_id = current_setting('optima.empresa_id', true));

-- Permisos del LECTOR: también ve las observaciones.
GRANT SELECT ON optima_operativo.cc_observaciones TO optima_prod_reader;

-- Permisos del ESCRITOR de Cuentas Corrientes (exactos, sin DELETE en ningún lado).
GRANT USAGE ON SCHEMA optima_operativo TO optima_cc_writer;
GRANT SELECT ON optima_operativo.cc_cuentas, optima_operativo.cc_documentos, optima_operativo.cc_pagos
  TO optima_cc_writer;
GRANT SELECT, INSERT, UPDATE ON optima_operativo.cc_observaciones TO optima_cc_writer;
GRANT INSERT ON optima_operativo.cc_auditoria TO optima_cc_writer;

-- Control final: si algo quedó distinto, se deshace todo.
DO $$
DECLARE malos text;
BEGIN
  SELECT string_agg(t || ':' || p, ', ') INTO malos FROM (
    SELECT t, p, has_table_privilege('optima_cc_writer', 'optima_operativo.' || t, p) AS tiene,
      (t, p) IN (('cc_cuentas','SELECT'),('cc_documentos','SELECT'),('cc_pagos','SELECT'),
                 ('cc_observaciones','SELECT'),('cc_observaciones','INSERT'),('cc_observaciones','UPDATE'),
                 ('cc_auditoria','INSERT')) AS debe
    FROM unnest(ARRAY['cc_terceros','cc_cuentas','cc_documentos','cc_documento_impuestos','cc_pagos',
                      'cc_pago_medios','cc_echeqs','cc_aplicaciones','cc_auditoria','cc_observaciones']) t,
         unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) p) x
  WHERE tiene <> debe;
  IF malos IS NOT NULL THEN
    RAISE EXCEPTION 'Permisos del escritor distintos de lo esperado: %', malos;
  END IF;
  IF NOT has_table_privilege('optima_prod_reader', 'optima_operativo.cc_observaciones', 'SELECT') THEN
    RAISE EXCEPTION 'El lector no puede ver las observaciones';
  END IF;
END $$;

COMMIT;
