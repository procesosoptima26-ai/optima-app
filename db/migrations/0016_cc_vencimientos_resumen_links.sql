-- =====================================================================
-- OPTIMA · Cuentas Corrientes · 0016 — Vencimientos y links de resumen
-- Requisitos: 0008 a 0015 aplicadas.
-- Qué hace:
--   1) Comprobantes: fecha de vencimiento opcional (no puede ser anterior a la fecha del comprobante).
--      Como el resto del comprobante, no se modifica después de guardado.
--   2) Links de resumen de cuenta para mandar por WhatsApp: valen 7 días y se pueden abrir
--      varias veces. Se guarda SOLO la huella (SHA-256) del código. No se modifican ni se borran.
--   3) Seguridad por empresa y permisos exactos (sin DELETE).
-- =====================================================================
BEGIN;

DO $$
BEGIN
  IF to_regclass('optima_operativo.cc_firma_links') IS NULL THEN
    RAISE EXCEPTION 'Falta la migración 0015. No se aplicó nada.';
  END IF;
END $$;

-- ---------------------------------------------------------------- 1) vencimiento
ALTER TABLE optima_operativo.cc_documentos ADD COLUMN vencimiento date;
ALTER TABLE optima_operativo.cc_documentos ADD CONSTRAINT cc_doc_vencimiento_ok
  CHECK (vencimiento IS NULL OR vencimiento >= fecha);

-- Misma regla de 0013 (solo anular o cambiar la espera), ahora incluyendo el vencimiento.
CREATE OR REPLACE FUNCTION optima_operativo.cc_documentos_solo_anular_o_espera() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.empresa_id, NEW.cuenta_id, NEW.tipo, NEW.efecto, NEW.numero, NEW.fecha, NEW.sucursal, NEW.categoria,
      NEW.importe, NEW.observacion, NEW.origen, NEW.origen_ref, NEW.creado_en, NEW.creado_por, NEW.vencimiento)
     IS DISTINCT FROM
     (OLD.id, OLD.empresa_id, OLD.cuenta_id, OLD.tipo, OLD.efecto, OLD.numero, OLD.fecha, OLD.sucursal, OLD.categoria,
      OLD.importe, OLD.observacion, OLD.origen, OLD.origen_ref, OLD.creado_en, OLD.creado_por, OLD.vencimiento) THEN
    RAISE EXCEPTION 'Un comprobante guardado no se modifica: se anula con motivo o se corrige con una nota.';
  END IF;
  IF OLD.estado = NEW.estado THEN
    IF OLD.estado <> 'confirmado' THEN
      RAISE EXCEPTION 'Un comprobante anulado no se modifica.';
    END IF;
    IF (NEW.anulado_en, NEW.anulado_por, NEW.motivo_anulacion) IS DISTINCT FROM (OLD.anulado_en, OLD.anulado_por, OLD.motivo_anulacion) THEN
      RAISE EXCEPTION 'Datos de anulación no permitidos sin anular.';
    END IF;
    RETURN NEW;   -- solo cambió la marca de espera (y su motivo)
  END IF;
  IF NOT (OLD.estado = 'confirmado' AND NEW.estado = 'anulado') THEN
    RAISE EXCEPTION 'Cambio de estado de comprobante no permitido (% -> %).', OLD.estado, NEW.estado;
  END IF;
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------- 2) links de resumen
CREATE TABLE optima_operativo.cc_resumen_links (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id      text        NOT NULL,
  cuenta_id       uuid        NOT NULL,
  token_hash      text        NOT NULL,
  empresa_nombre  text        NOT NULL,
  desde           date        NOT NULL,
  hasta           date        NOT NULL,
  vence_en        timestamptz NOT NULL,
  creado_por      text        NOT NULL,
  creado_en       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cc_rl_hash_ok    CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT cc_rl_nombre_ok  CHECK (length(empresa_nombre) BETWEEN 1 AND 120),
  CONSTRAINT cc_rl_fechas_ok  CHECK (desde <= hasta AND hasta - desde <= 400),
  CONSTRAINT cc_rl_vence_ok   CHECK (vence_en > creado_en AND vence_en <= creado_en + interval '15 days'),
  CONSTRAINT cc_rl_hash_uk    UNIQUE (token_hash),
  CONSTRAINT cc_rl_cuenta_fk  FOREIGN KEY (empresa_id, cuenta_id)
    REFERENCES optima_operativo.cc_cuentas (empresa_id, id)
);

ALTER TABLE optima_operativo.cc_resumen_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE optima_operativo.cc_resumen_links FORCE ROW LEVEL SECURITY;
CREATE POLICY cc_resumen_links_por_empresa ON optima_operativo.cc_resumen_links
  USING (empresa_id = current_setting('optima.empresa_id', true))
  WITH CHECK (empresa_id = current_setting('optima.empresa_id', true));

GRANT SELECT ON optima_operativo.cc_resumen_links TO optima_prod_reader;
GRANT SELECT, INSERT ON optima_operativo.cc_resumen_links TO optima_cc_writer;

-- Control final: si algo quedó distinto, se deshace todo.
DO $$
DECLARE malos text;
BEGIN
  SELECT string_agg(t || ':' || p, ', ') INTO malos FROM (
    SELECT t, p, has_table_privilege('optima_cc_writer', 'optima_operativo.' || t, p) AS tiene,
      (t, p) IN (('cc_terceros','SELECT'),('cc_terceros','INSERT'),
                 ('cc_cuentas','SELECT'),('cc_cuentas','INSERT'),
                 ('cc_documentos','SELECT'),('cc_documentos','INSERT'),('cc_documentos','UPDATE'),
                 ('cc_documento_impuestos','SELECT'),('cc_documento_impuestos','INSERT'),
                 ('cc_pagos','SELECT'),('cc_pagos','INSERT'),('cc_pagos','UPDATE'),
                 ('cc_pago_medios','SELECT'),('cc_pago_medios','INSERT'),
                 ('cc_echeqs','SELECT'),('cc_echeqs','INSERT'),('cc_echeqs','UPDATE'),
                 ('cc_aplicaciones','SELECT'),('cc_aplicaciones','INSERT'),('cc_aplicaciones','UPDATE'),
                 ('cc_observaciones','SELECT'),('cc_observaciones','INSERT'),('cc_observaciones','UPDATE'),
                 ('cc_firmas','SELECT'),('cc_firmas','INSERT'),
                 ('cc_compensaciones','SELECT'),('cc_compensaciones','INSERT'),('cc_compensaciones','UPDATE'),
                 ('cc_firma_links','SELECT'),('cc_firma_links','INSERT'),('cc_firma_links','UPDATE'),
                 ('cc_resumen_links','SELECT'),('cc_resumen_links','INSERT'),
                 ('cc_auditoria','INSERT')) AS debe
    FROM unnest(ARRAY['cc_terceros','cc_cuentas','cc_documentos','cc_documento_impuestos','cc_pagos',
                      'cc_pago_medios','cc_echeqs','cc_aplicaciones','cc_auditoria','cc_observaciones','cc_firmas',
                      'cc_compensaciones','cc_firma_links','cc_resumen_links']) t,
         unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) p) x
  WHERE tiene <> debe;
  IF malos IS NOT NULL THEN
    RAISE EXCEPTION 'Permisos del escritor distintos de lo esperado: %', malos;
  END IF;
  IF NOT has_table_privilege('optima_prod_reader', 'optima_operativo.cc_resumen_links', 'SELECT')
     OR has_table_privilege('optima_prod_reader', 'optima_operativo.cc_resumen_links', 'INSERT') THEN
    RAISE EXCEPTION 'Permisos del lector distintos de lo esperado en cc_resumen_links.';
  END IF;
END $$;

COMMIT;
