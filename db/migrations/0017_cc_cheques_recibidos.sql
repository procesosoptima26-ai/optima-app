-- =====================================================================
-- OPTIMA · Cuentas Corrientes · 0017 — Cartera de cheques y echeqs RECIBIDOS
-- Requisitos: 0008 a 0016 aplicadas.
-- Qué hace:
--   1) Cada cheque/echeq que entra con un cobro queda en la cartera, con su fecha de cobro.
--   2) Estados: en cartera → depositado → acreditado; rechazado; entregado (endosado a un
--      proveedor en un pago); anulado (si se anula el cobro). La base solo deja cambios de
--      estado válidos, y nada más del cheque se modifica.
--   3) Un cheque entregado queda unido al medio del pago al proveedor (mismo importe, pago
--      confirmado). Si ese pago se anula, el cheque vuelve a la cartera.
--   4) Seguridad por empresa y permisos exactos (sin DELETE).
-- =====================================================================
BEGIN;

DO $$
BEGIN
  IF to_regclass('optima_operativo.cc_resumen_links') IS NULL THEN
    RAISE EXCEPTION 'Falta la migración 0016. No se aplicó nada.';
  END IF;
END $$;

CREATE TABLE optima_operativo.cc_cheques_recibidos (
  id                  uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id          text          NOT NULL,
  cuenta_id           uuid          NOT NULL,
  pago_medio_id       uuid          NOT NULL,
  tipo                text          NOT NULL,
  numero              text          NOT NULL,
  banco               text          NOT NULL,
  librador            text          NOT NULL,
  fecha_recibido      date          NOT NULL,
  fecha_cobro         date          NOT NULL,
  importe             numeric(14,2) NOT NULL,
  estado              text          NOT NULL DEFAULT 'en_cartera',
  depositado_en       date,
  acreditado_en       date,
  entregado_medio_id  uuid,
  motivo_estado       text,
  estado_cambiado_en  timestamptz,
  estado_cambiado_por text,
  creado_en           timestamptz   NOT NULL DEFAULT now(),
  creado_por          text          NOT NULL,
  CONSTRAINT cc_chr_tipo_ok      CHECK (tipo IN ('cheque', 'echeq')),
  CONSTRAINT cc_chr_importe_ok   CHECK (importe > 0),
  CONSTRAINT cc_chr_estado_ok    CHECK (estado IN ('en_cartera', 'depositado', 'acreditado', 'rechazado', 'entregado', 'anulado')),
  CONSTRAINT cc_chr_fechas_ok    CHECK (fecha_cobro >= fecha_recibido - 400 AND fecha_cobro <= fecha_recibido + 400),
  CONSTRAINT cc_chr_entregado_ok CHECK ((estado = 'entregado') = (entregado_medio_id IS NOT NULL)
                                        OR (estado = 'rechazado' AND entregado_medio_id IS NOT NULL)),
  CONSTRAINT cc_chr_motivo_ok    CHECK (estado NOT IN ('rechazado', 'anulado') OR length(btrim(coalesce(motivo_estado, ''))) > 0),
  CONSTRAINT cc_chr_medio_uk     UNIQUE (pago_medio_id),
  CONSTRAINT cc_chr_entrega_uk   UNIQUE (entregado_medio_id),
  CONSTRAINT cc_chr_emp_id_uk    UNIQUE (empresa_id, id),
  CONSTRAINT cc_chr_cuenta_fk    FOREIGN KEY (empresa_id, cuenta_id) REFERENCES optima_operativo.cc_cuentas (empresa_id, id),
  CONSTRAINT cc_chr_medio_fk     FOREIGN KEY (empresa_id, pago_medio_id) REFERENCES optima_operativo.cc_pago_medios (empresa_id, id),
  CONSTRAINT cc_chr_entrega_fk   FOREIGN KEY (empresa_id, entregado_medio_id) REFERENCES optima_operativo.cc_pago_medios (empresa_id, id)
);
CREATE INDEX cc_chr_estado_ix ON optima_operativo.cc_cheques_recibidos (empresa_id, estado, fecha_cobro);

-- ---------------------------------------------------------------- cambios de estado válidos
CREATE FUNCTION optima_operativo.cc_cheques_recibidos_estado() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.empresa_id, NEW.cuenta_id, NEW.pago_medio_id, NEW.tipo, NEW.numero, NEW.banco, NEW.librador,
      NEW.fecha_recibido, NEW.fecha_cobro, NEW.importe, NEW.creado_en, NEW.creado_por)
     IS DISTINCT FROM
     (OLD.id, OLD.empresa_id, OLD.cuenta_id, OLD.pago_medio_id, OLD.tipo, OLD.numero, OLD.banco, OLD.librador,
      OLD.fecha_recibido, OLD.fecha_cobro, OLD.importe, OLD.creado_en, OLD.creado_por) THEN
    RAISE EXCEPTION 'Los datos de un cheque recibido no se modifican: solo su estado.';
  END IF;
  IF NOT ((OLD.estado, NEW.estado) IN (
      ('en_cartera', 'depositado'), ('en_cartera', 'entregado'), ('en_cartera', 'rechazado'), ('en_cartera', 'anulado'),
      ('depositado', 'acreditado'), ('depositado', 'rechazado'), ('depositado', 'en_cartera'),
      ('entregado', 'en_cartera'), ('entregado', 'rechazado'))) THEN
    RAISE EXCEPTION 'Cambio de estado de cheque no permitido (% -> %).', OLD.estado, NEW.estado;
  END IF;
  -- Al entregarlo se une al pago; al volver a la cartera se suelta; rechazado conserva a quién se entregó.
  IF NEW.estado = 'entregado' AND NEW.entregado_medio_id IS NULL THEN
    RAISE EXCEPTION 'Un cheque entregado tiene que indicar el pago en que se entregó.';
  END IF;
  IF NEW.estado IN ('en_cartera', 'depositado', 'acreditado', 'anulado') THEN NEW.entregado_medio_id := NULL; END IF;
  IF NEW.estado = 'rechazado' AND OLD.estado <> 'entregado' THEN NEW.entregado_medio_id := NULL; END IF;
  IF NEW.estado = 'rechazado' AND OLD.estado = 'entregado' AND NEW.entregado_medio_id IS DISTINCT FROM OLD.entregado_medio_id THEN
    RAISE EXCEPTION 'Datos de entrega no permitidos.';
  END IF;
  IF NEW.estado = 'depositado' AND NEW.depositado_en IS NULL THEN RAISE EXCEPTION 'Falta la fecha de depósito.'; END IF;
  IF NEW.estado = 'acreditado' AND NEW.acreditado_en IS NULL THEN RAISE EXCEPTION 'Falta la fecha de acreditación.'; END IF;
  IF NEW.estado = 'en_cartera' THEN NEW.depositado_en := NULL; END IF;
  NEW.estado_cambiado_en := now();
  RETURN NEW;
END $$;
CREATE TRIGGER cc_cheques_recibidos_estado BEFORE UPDATE ON optima_operativo.cc_cheques_recibidos
  FOR EACH ROW EXECUTE FUNCTION optima_operativo.cc_cheques_recibidos_estado();

-- Al confirmar: el cheque viene de un COBRO con medio cheque/echeq por el mismo importe; si está entregado,
-- el medio de entrega es de un PAGO (al proveedor) confirmado, del mismo tipo y por el mismo importe.
CREATE FUNCTION optima_operativo.cc_control_cheque_recibido() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE ok boolean;
BEGIN
  SELECT p.sentido = 'cobro' AND m.medio = NEW.tipo AND m.importe = NEW.importe AND p.cuenta_id = NEW.cuenta_id
    INTO ok FROM optima_operativo.cc_pago_medios m JOIN optima_operativo.cc_pagos p ON p.id = m.pago_id
   WHERE m.id = NEW.pago_medio_id;
  IF ok IS NOT TRUE THEN
    RAISE EXCEPTION 'El cheque recibido no coincide con el cobro en que entró.';
  END IF;
  IF NEW.estado = 'entregado' THEN
    SELECT p.sentido = 'pago' AND p.estado = 'confirmado' AND m.medio = NEW.tipo AND m.importe = NEW.importe
      INTO ok FROM optima_operativo.cc_pago_medios m JOIN optima_operativo.cc_pagos p ON p.id = m.pago_id
     WHERE m.id = NEW.entregado_medio_id;
    IF ok IS NOT TRUE THEN
      RAISE EXCEPTION 'El cheque entregado no coincide con el pago en que se entregó.';
    END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER cc_control_cheque_recibido AFTER INSERT OR UPDATE ON optima_operativo.cc_cheques_recibidos
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION optima_operativo.cc_control_cheque_recibido();

-- ---------------------------------------------------------------- seguridad y permisos
ALTER TABLE optima_operativo.cc_cheques_recibidos ENABLE ROW LEVEL SECURITY;
ALTER TABLE optima_operativo.cc_cheques_recibidos FORCE ROW LEVEL SECURITY;
CREATE POLICY cc_cheques_recibidos_por_empresa ON optima_operativo.cc_cheques_recibidos
  USING (empresa_id = current_setting('optima.empresa_id', true))
  WITH CHECK (empresa_id = current_setting('optima.empresa_id', true));

GRANT SELECT ON optima_operativo.cc_cheques_recibidos TO optima_prod_reader;
GRANT SELECT, INSERT, UPDATE ON optima_operativo.cc_cheques_recibidos TO optima_cc_writer;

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
                 ('cc_auditoria','INSERT')) AS debe
    FROM unnest(ARRAY['cc_terceros','cc_cuentas','cc_documentos','cc_documento_impuestos','cc_pagos',
                      'cc_pago_medios','cc_echeqs','cc_aplicaciones','cc_auditoria','cc_observaciones','cc_firmas',
                      'cc_compensaciones','cc_firma_links','cc_resumen_links','cc_cheques_recibidos']) t,
         unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) p) x
  WHERE tiene <> debe;
  IF malos IS NOT NULL THEN
    RAISE EXCEPTION 'Permisos del escritor distintos de lo esperado: %', malos;
  END IF;
  IF NOT has_table_privilege('optima_prod_reader', 'optima_operativo.cc_cheques_recibidos', 'SELECT')
     OR has_table_privilege('optima_prod_reader', 'optima_operativo.cc_cheques_recibidos', 'INSERT') THEN
    RAISE EXCEPTION 'Permisos del lector distintos de lo esperado en cc_cheques_recibidos.';
  END IF;
END $$;

COMMIT;
