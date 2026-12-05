-- =====================================================================
-- OPTIMA · Cuentas Corrientes · 0014 — Compensaciones (cliente que también es proveedor)
-- Requisitos: 0008 a 0013 aplicadas.
-- Qué hace:
--   1) Tabla de compensaciones con número propio (COMP-000001), sin repetidos por empresa.
--   2) Una compensación son DOS movimientos unidos: un cobro en la cuenta de cliente
--      y un pago en la cuenta de proveedor del MISMO tercero, por el MISMO importe,
--      pagados solo con "compensación". La base lo controla al confirmar.
--   3) Se anula entera: si se anula, se anulan sus dos lados (nunca queda uno solo).
--   4) Nada se reescribe: solo pasar de "confirmada" a "anulada" con fecha, usuario y motivo.
--   5) Permisos exactos (sin DELETE) y seguridad por empresa.
-- =====================================================================
BEGIN;

DO $$
BEGIN
  IF to_regclass('optima_operativo.cc_firmas') IS NULL
     OR to_regprocedure('optima_operativo.cc_control_desglose()') IS NULL THEN
    RAISE EXCEPTION 'Falta la migración 0013. No se aplicó nada.';
  END IF;
END $$;

-- ---------------------------------------------------------------- 1) tabla
CREATE TABLE optima_operativo.cc_compensaciones (
  id                uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id        text          NOT NULL,
  tercero_id        uuid          NOT NULL,
  numero            integer       NOT NULL,
  fecha             date          NOT NULL,
  total             numeric(14,2) NOT NULL,
  estado            text          NOT NULL DEFAULT 'confirmado',
  observacion       text,
  anulado_en        timestamptz,
  anulado_por       text,
  motivo_anulacion  text,
  creado_en         timestamptz   NOT NULL DEFAULT now(),
  creado_por        text          NOT NULL,
  CONSTRAINT cc_comp_numero_ok  CHECK (numero > 0),
  CONSTRAINT cc_comp_total_ok   CHECK (total > 0),
  CONSTRAINT cc_comp_estado_ok  CHECK (estado IN ('confirmado', 'anulado')),
  CONSTRAINT cc_comp_anulado_ok CHECK (estado <> 'anulado'
                                       OR (anulado_en IS NOT NULL AND anulado_por IS NOT NULL
                                           AND length(btrim(coalesce(motivo_anulacion, ''))) > 0)),
  CONSTRAINT cc_comp_numero_uk  UNIQUE (empresa_id, numero),
  CONSTRAINT cc_comp_emp_id_uk  UNIQUE (empresa_id, id),
  CONSTRAINT cc_comp_tercero_fk FOREIGN KEY (empresa_id, tercero_id)
    REFERENCES optima_operativo.cc_terceros (empresa_id, id)
);

-- Cada lado (cc_pagos.compensacion_id) apunta a una compensación existente de la misma empresa.
ALTER TABLE optima_operativo.cc_pagos ADD CONSTRAINT cc_pag_compensacion_fk
  FOREIGN KEY (empresa_id, compensacion_id) REFERENCES optima_operativo.cc_compensaciones (empresa_id, id);

-- ---------------------------------------------------------------- 2) inalterable salvo anular
CREATE FUNCTION optima_operativo.cc_compensaciones_solo_anular() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.empresa_id, NEW.tercero_id, NEW.numero, NEW.fecha, NEW.total, NEW.observacion, NEW.creado_en, NEW.creado_por)
     IS DISTINCT FROM
     (OLD.id, OLD.empresa_id, OLD.tercero_id, OLD.numero, OLD.fecha, OLD.total, OLD.observacion, OLD.creado_en, OLD.creado_por)
     OR NOT (OLD.estado = 'confirmado' AND NEW.estado = 'anulado') THEN
    RAISE EXCEPTION 'Una compensación no se modifica: solo se puede anular.';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cc_compensaciones_solo_anular BEFORE UPDATE ON optima_operativo.cc_compensaciones
  FOR EACH ROW EXECUTE FUNCTION optima_operativo.cc_compensaciones_solo_anular();

-- ---------------------------------------------------------------- 3) control al confirmar
CREATE FUNCTION optima_operativo.cc_control_compensacion() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  cid uuid;
  comp record;
  lados int; cobros int; pagos int; mal_total int; otro_tercero int; otro_medio int; no_anulados int; no_confirmados int;
BEGIN
  IF TG_TABLE_NAME = 'cc_compensaciones' THEN
    cid := NEW.id;
  ELSIF TG_TABLE_NAME = 'cc_pagos' THEN
    cid := NEW.compensacion_id;
    -- Un pago con medio "compensación" tiene que pertenecer a una compensación.
    IF cid IS NULL THEN
      IF EXISTS (SELECT 1 FROM optima_operativo.cc_pago_medios m WHERE m.pago_id = NEW.id AND m.medio = 'compensacion') THEN
        RAISE EXCEPTION 'El medio "compensación" solo se usa dentro de una compensación.';
      END IF;
      RETURN NULL;
    END IF;
  ELSE  -- cc_pago_medios
    IF NEW.medio <> 'compensacion' THEN RETURN NULL; END IF;
    SELECT p.compensacion_id INTO cid FROM optima_operativo.cc_pagos p WHERE p.id = NEW.pago_id;
    IF cid IS NULL THEN
      RAISE EXCEPTION 'El medio "compensación" solo se usa dentro de una compensación.';
    END IF;
  END IF;

  SELECT * INTO comp FROM optima_operativo.cc_compensaciones WHERE id = cid;
  SELECT count(*),
         count(*) FILTER (WHERE p.sentido = 'cobro' AND c.rol = 'cliente'),
         count(*) FILTER (WHERE p.sentido = 'pago' AND c.rol = 'proveedor'),
         count(*) FILTER (WHERE p.total <> comp.total),
         count(*) FILTER (WHERE c.tercero_id <> comp.tercero_id),
         count(*) FILTER (WHERE p.estado <> 'anulado'),
         count(*) FILTER (WHERE p.estado <> 'confirmado')
    INTO lados, cobros, pagos, mal_total, otro_tercero, no_anulados, no_confirmados
    FROM optima_operativo.cc_pagos p JOIN optima_operativo.cc_cuentas c ON c.id = p.cuenta_id
   WHERE p.compensacion_id = cid;
  SELECT count(*) INTO otro_medio FROM optima_operativo.cc_pago_medios m JOIN optima_operativo.cc_pagos p ON p.id = m.pago_id
   WHERE p.compensacion_id = cid AND m.medio <> 'compensacion';

  IF lados <> 2 OR cobros <> 1 OR pagos <> 1 THEN
    RAISE EXCEPTION 'Una compensación tiene exactamente un cobro (cuenta de cliente) y un pago (cuenta de proveedor).';
  END IF;
  IF mal_total > 0 OR otro_tercero > 0 OR otro_medio > 0 THEN
    RAISE EXCEPTION 'Los dos lados de la compensación tienen que ser del mismo tercero, por el mismo importe y solo con "compensación".';
  END IF;
  IF comp.estado = 'confirmado' AND no_confirmados > 0 THEN
    RAISE EXCEPTION 'Una compensación vigente no puede tener un lado anulado: se anula entera.';
  END IF;
  IF comp.estado = 'anulado' AND no_anulados > 0 THEN
    RAISE EXCEPTION 'Al anular una compensación se anulan sus dos lados.';
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER cc_control_compensacion_comp AFTER INSERT OR UPDATE ON optima_operativo.cc_compensaciones
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION optima_operativo.cc_control_compensacion();
CREATE CONSTRAINT TRIGGER cc_control_compensacion_pago AFTER INSERT OR UPDATE ON optima_operativo.cc_pagos
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION optima_operativo.cc_control_compensacion();
CREATE CONSTRAINT TRIGGER cc_control_compensacion_medio AFTER INSERT ON optima_operativo.cc_pago_medios
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION optima_operativo.cc_control_compensacion();

-- ---------------------------------------------------------------- 4) seguridad y permisos
ALTER TABLE optima_operativo.cc_compensaciones ENABLE ROW LEVEL SECURITY;
ALTER TABLE optima_operativo.cc_compensaciones FORCE ROW LEVEL SECURITY;
CREATE POLICY cc_compensaciones_por_empresa ON optima_operativo.cc_compensaciones
  USING (empresa_id = current_setting('optima.empresa_id', true))
  WITH CHECK (empresa_id = current_setting('optima.empresa_id', true));

GRANT SELECT ON optima_operativo.cc_compensaciones TO optima_prod_reader;
GRANT SELECT, INSERT, UPDATE ON optima_operativo.cc_compensaciones TO optima_cc_writer;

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
                 ('cc_auditoria','INSERT')) AS debe
    FROM unnest(ARRAY['cc_terceros','cc_cuentas','cc_documentos','cc_documento_impuestos','cc_pagos',
                      'cc_pago_medios','cc_echeqs','cc_aplicaciones','cc_auditoria','cc_observaciones','cc_firmas',
                      'cc_compensaciones']) t,
         unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) p) x
  WHERE tiene <> debe;
  IF malos IS NOT NULL THEN
    RAISE EXCEPTION 'Permisos del escritor distintos de lo esperado: %', malos;
  END IF;
  IF NOT has_table_privilege('optima_prod_reader', 'optima_operativo.cc_compensaciones', 'SELECT')
     OR has_table_privilege('optima_prod_reader', 'optima_operativo.cc_compensaciones', 'INSERT') THEN
    RAISE EXCEPTION 'Permisos del lector distintos de lo esperado en cc_compensaciones.';
  END IF;
END $$;

COMMIT;
