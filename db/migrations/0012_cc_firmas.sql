-- =====================================================================
-- OPTIMA · Cuentas Corrientes · 0012 — Firma electrónica de recibos y órdenes de pago
-- Requisitos: 0008 a 0011 aplicadas.
-- Qué hace:
--   * Tabla cc_firmas: la firma (imagen PNG dibujada en pantalla) de quien recibe o
--     entrega, con nombre, DNI opcional, fecha y hora, usuario de OPTIMA que la tomó
--     y la "huella" (SHA-256) del recibo en el momento de firmar.
--   * UNA firma por pago. Una vez guardada NO se modifica ni se borra: el escritor
--     solo puede agregar (sin UPDATE ni DELETE).
--   * Seguridad por empresa, igual que el resto.
-- =====================================================================
BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'cc_control_aplicacion') THEN
    RAISE EXCEPTION 'Falta la migración 0011. No se aplicó nada.';
  END IF;
END $$;

CREATE TABLE optima_operativo.cc_firmas (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id       text        NOT NULL,
  pago_id          uuid        NOT NULL,
  firmante_nombre  text        NOT NULL,
  firmante_dni     text,
  imagen_png       bytea       NOT NULL,
  huella           text        NOT NULL,
  tomada_por       text        NOT NULL,
  tomada_en        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cc_fir_empresa_fmt CHECK (length(empresa_id) = 16 AND left(empresa_id, 4) = 'emp_'),
  CONSTRAINT cc_fir_nombre_ok   CHECK (firmante_nombre = btrim(firmante_nombre) AND length(firmante_nombre) BETWEEN 3 AND 120),
  CONSTRAINT cc_fir_dni_ok      CHECK (firmante_dni IS NULL OR firmante_dni ~ '^[0-9]{6,11}$'),
  -- PNG real (firma de los primeros bytes) y de tamaño acotado (máximo 200 KB).
  CONSTRAINT cc_fir_png_ok      CHECK (substring(imagen_png FROM 1 FOR 8) = '\x89504e470d0a1a0a'::bytea
                                       AND octet_length(imagen_png) BETWEEN 100 AND 204800),
  CONSTRAINT cc_fir_huella_ok   CHECK (huella ~ '^[0-9a-f]{64}$'),
  CONSTRAINT cc_fir_autor_ok    CHECK (length(tomada_por) BETWEEN 1 AND 100),
  CONSTRAINT cc_fir_una_por_pago UNIQUE (empresa_id, pago_id),
  CONSTRAINT cc_fir_pago_fk     FOREIGN KEY (empresa_id, pago_id)
    REFERENCES optima_operativo.cc_pagos (empresa_id, id)
);

-- Auditoría: se suma la acción 'firma'.
ALTER TABLE optima_operativo.cc_auditoria DROP CONSTRAINT cc_aud_accion_ok;
ALTER TABLE optima_operativo.cc_auditoria ADD CONSTRAINT cc_aud_accion_ok
  CHECK (accion IN ('alta', 'modificacion', 'confirmacion', 'anulacion', 'aplicacion',
                    'reversion', 'espera', 'compensacion', 'importacion', 'observacion', 'firma'));

ALTER TABLE optima_operativo.cc_firmas ENABLE ROW LEVEL SECURITY;
ALTER TABLE optima_operativo.cc_firmas FORCE ROW LEVEL SECURITY;
CREATE POLICY cc_firmas_por_empresa ON optima_operativo.cc_firmas
  USING (empresa_id = current_setting('optima.empresa_id', true))
  WITH CHECK (empresa_id = current_setting('optima.empresa_id', true));

GRANT SELECT ON optima_operativo.cc_firmas TO optima_prod_reader;
GRANT SELECT, INSERT ON optima_operativo.cc_firmas TO optima_cc_writer;

DO $$
BEGIN
  IF NOT has_table_privilege('optima_prod_reader', 'optima_operativo.cc_firmas', 'SELECT')
     OR has_table_privilege('optima_prod_reader', 'optima_operativo.cc_firmas', 'INSERT')
     OR NOT has_table_privilege('optima_cc_writer', 'optima_operativo.cc_firmas', 'INSERT')
     OR has_table_privilege('optima_cc_writer', 'optima_operativo.cc_firmas', 'UPDATE')
     OR has_table_privilege('optima_cc_writer', 'optima_operativo.cc_firmas', 'DELETE') THEN
    RAISE EXCEPTION 'Permisos de firmas distintos de lo esperado.';
  END IF;
END $$;

COMMIT;
