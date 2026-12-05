-- =====================================================================
-- OPTIMA · Cuentas Corrientes · 0018 — Foto del comprobante (carga por foto con IA)
-- Requisitos: 0008 a 0017 aplicadas.
-- Qué hace:
--   1) Guarda la foto de cada comprobante cargado por foto, junto con lo que propuso la IA
--      (para poder comparar después qué leyó y qué se guardó).
--   2) Una foto por comprobante; no se modifica ni se borra (sin UPDATE ni DELETE).
--   3) Tamaño máximo 2 MB; solo JPEG, PNG o WEBP; huella SHA-256 de la imagen.
--   4) Seguridad por empresa y permisos exactos.
-- =====================================================================
BEGIN;

DO $$
BEGIN
  IF to_regclass('optima_operativo.cc_cheques_recibidos') IS NULL THEN
    RAISE EXCEPTION 'Falta la migración 0017. No se aplicó nada.';
  END IF;
END $$;

CREATE TABLE optima_operativo.cc_documento_imagenes (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id    text        NOT NULL,
  documento_id  uuid        NOT NULL,
  mime          text        NOT NULL,
  imagen        bytea       NOT NULL,
  sha256        text        NOT NULL,
  lectura_ia    jsonb,
  creado_en     timestamptz NOT NULL DEFAULT now(),
  creado_por    text        NOT NULL,
  CONSTRAINT cc_dim_mime_ok    CHECK (mime IN ('image/jpeg', 'image/png', 'image/webp')),
  CONSTRAINT cc_dim_tamano_ok  CHECK (octet_length(imagen) BETWEEN 1000 AND 2000000),
  CONSTRAINT cc_dim_sha_ok     CHECK (sha256 ~ '^[0-9a-f]{64}$' AND sha256 = encode(sha256(imagen), 'hex')),
  CONSTRAINT cc_dim_lectura_ok CHECK (lectura_ia IS NULL OR (jsonb_typeof(lectura_ia) = 'object' AND octet_length(lectura_ia::text) <= 20000)),
  CONSTRAINT cc_dim_doc_uk     UNIQUE (documento_id),
  CONSTRAINT cc_dim_doc_fk     FOREIGN KEY (empresa_id, documento_id) REFERENCES optima_operativo.cc_documentos (empresa_id, id)
);

ALTER TABLE optima_operativo.cc_documento_imagenes ENABLE ROW LEVEL SECURITY;
ALTER TABLE optima_operativo.cc_documento_imagenes FORCE ROW LEVEL SECURITY;
CREATE POLICY cc_documento_imagenes_por_empresa ON optima_operativo.cc_documento_imagenes
  USING (empresa_id = current_setting('optima.empresa_id', true))
  WITH CHECK (empresa_id = current_setting('optima.empresa_id', true));

GRANT SELECT ON optima_operativo.cc_documento_imagenes TO optima_prod_reader;
GRANT SELECT, INSERT ON optima_operativo.cc_documento_imagenes TO optima_cc_writer;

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
                 ('cc_cheques_recibidos','SELECT'),('cc_cheques_recibidos','INSERT'),('cc_cheques_recibidos','UPDATE'),
                 ('cc_documento_imagenes','SELECT'),('cc_documento_imagenes','INSERT'),
                 ('cc_auditoria','INSERT')) AS debe
    FROM unnest(ARRAY['cc_terceros','cc_cuentas','cc_documentos','cc_documento_impuestos','cc_pagos',
                      'cc_pago_medios','cc_echeqs','cc_aplicaciones','cc_auditoria','cc_observaciones','cc_firmas',
                      'cc_compensaciones','cc_firma_links','cc_resumen_links','cc_cheques_recibidos',
                      'cc_documento_imagenes']) t,
         unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) p) x
  WHERE tiene <> debe;
  IF malos IS NOT NULL THEN
    RAISE EXCEPTION 'Permisos del escritor distintos de lo esperado: %', malos;
  END IF;
  IF NOT has_table_privilege('optima_prod_reader', 'optima_operativo.cc_documento_imagenes', 'SELECT')
     OR has_table_privilege('optima_prod_reader', 'optima_operativo.cc_documento_imagenes', 'INSERT') THEN
    RAISE EXCEPTION 'Permisos del lector distintos de lo esperado en cc_documento_imagenes.';
  END IF;
END $$;

COMMIT;
