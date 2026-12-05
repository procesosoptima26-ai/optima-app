-- =====================================================================
-- OPTIMA · Cuentas Corrientes · 0015 — Links para firmar a distancia
-- Requisitos: 0008 a 0014 aplicadas.
-- Qué hace:
--   1) Tabla de links de firma: un link por recibo u orden de pago, con vencimiento.
--      Se guarda SOLO la huella (SHA-256) del código secreto, nunca el código.
--   2) Un link se usa una sola vez y no se "revive": solo se puede marcar como usado
--      o reemplazado (cuando se genera uno nuevo para el mismo pago).
--   3) Seguridad por empresa y permisos exactos (sin DELETE).
-- =====================================================================
BEGIN;

DO $$
BEGIN
  IF to_regclass('optima_operativo.cc_compensaciones') IS NULL THEN
    RAISE EXCEPTION 'Falta la migración 0014. No se aplicó nada.';
  END IF;
END $$;

CREATE TABLE optima_operativo.cc_firma_links (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id      text        NOT NULL,
  pago_id         uuid        NOT NULL,
  token_hash      text        NOT NULL,
  empresa_nombre  text        NOT NULL,
  vence_en        timestamptz NOT NULL,
  creado_por      text        NOT NULL,
  creado_en       timestamptz NOT NULL DEFAULT now(),
  usado_en        timestamptz,
  reemplazado_en  timestamptz,
  CONSTRAINT cc_fl_hash_ok     CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT cc_fl_nombre_ok   CHECK (length(empresa_nombre) BETWEEN 1 AND 120),
  CONSTRAINT cc_fl_vence_ok    CHECK (vence_en > creado_en AND vence_en <= creado_en + interval '8 days'),
  CONSTRAINT cc_fl_un_final    CHECK (usado_en IS NULL OR reemplazado_en IS NULL),
  CONSTRAINT cc_fl_hash_uk     UNIQUE (token_hash),
  CONSTRAINT cc_fl_pago_fk     FOREIGN KEY (empresa_id, pago_id)
    REFERENCES optima_operativo.cc_pagos (empresa_id, id)
);
CREATE INDEX cc_fl_pago_ix ON optima_operativo.cc_firma_links (empresa_id, pago_id);

-- Solo se marca "usado" o "reemplazado", una vez; nada más cambia.
CREATE FUNCTION optima_operativo.cc_firma_links_solo_cerrar() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.empresa_id, NEW.pago_id, NEW.token_hash, NEW.empresa_nombre, NEW.vence_en, NEW.creado_por, NEW.creado_en)
     IS DISTINCT FROM
     (OLD.id, OLD.empresa_id, OLD.pago_id, OLD.token_hash, OLD.empresa_nombre, OLD.vence_en, OLD.creado_por, OLD.creado_en)
     OR OLD.usado_en IS NOT NULL OR OLD.reemplazado_en IS NOT NULL
     OR (NEW.usado_en IS NULL AND NEW.reemplazado_en IS NULL) THEN
    RAISE EXCEPTION 'Un link de firma no se modifica: solo se marca como usado o reemplazado.';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cc_firma_links_solo_cerrar BEFORE UPDATE ON optima_operativo.cc_firma_links
  FOR EACH ROW EXECUTE FUNCTION optima_operativo.cc_firma_links_solo_cerrar();

ALTER TABLE optima_operativo.cc_firma_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE optima_operativo.cc_firma_links FORCE ROW LEVEL SECURITY;
CREATE POLICY cc_firma_links_por_empresa ON optima_operativo.cc_firma_links
  USING (empresa_id = current_setting('optima.empresa_id', true))
  WITH CHECK (empresa_id = current_setting('optima.empresa_id', true));

GRANT SELECT ON optima_operativo.cc_firma_links TO optima_prod_reader;
GRANT SELECT, INSERT, UPDATE ON optima_operativo.cc_firma_links TO optima_cc_writer;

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
                 ('cc_auditoria','INSERT')) AS debe
    FROM unnest(ARRAY['cc_terceros','cc_cuentas','cc_documentos','cc_documento_impuestos','cc_pagos',
                      'cc_pago_medios','cc_echeqs','cc_aplicaciones','cc_auditoria','cc_observaciones','cc_firmas',
                      'cc_compensaciones','cc_firma_links']) t,
         unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) p) x
  WHERE tiene <> debe;
  IF malos IS NOT NULL THEN
    RAISE EXCEPTION 'Permisos del escritor distintos de lo esperado: %', malos;
  END IF;
  IF NOT has_table_privilege('optima_prod_reader', 'optima_operativo.cc_firma_links', 'SELECT')
     OR has_table_privilege('optima_prod_reader', 'optima_operativo.cc_firma_links', 'INSERT') THEN
    RAISE EXCEPTION 'Permisos del lector distintos de lo esperado en cc_firma_links.';
  END IF;
END $$;

COMMIT;
