-- =====================================================================
-- OPTIMA · Cuentas Corrientes · 0011 — Registrar cobros y pagos desde OPTIMA
-- Requisitos: 0008, 0009, 0010 aplicadas (usuario optima_cc_writer creado).
-- Qué hace:
--   1) Permisos EXACTOS del escritor para pagos, medios, echeqs y aplicaciones
--      (sin DELETE en ninguna tabla).
--   2) Reglas EN LA BASE (valen aunque el programa tuviera un error):
--      a) Un pago confirmado no se reescribe: solo puede pasar a "anulado"
--         con fecha, usuario y motivo. Importes, fechas, números: fijos.
--      b) Una aplicación solo puede pasar de "vigente" a "revertida" con motivo.
--      c) Un echeq solo puede cambiar su estado manual y el motivo.
--      d) La suma de los medios de un pago = total del pago.
--      e) Lo aplicado de un pago (o nota de crédito) nunca supera su total.
--      f) Un documento nunca recibe más que su importe.
--      g) Un cobro solo cancela deuda del tercero; un pago solo cancela deuda
--         de la empresa (sentidos opuestos). Nada se aplica a algo anulado.
--      Las reglas d), e), f) y g) se controlan al CONFIRMAR la transacción:
--      si no cierran, se deshace TODO lo que se intentó guardar.
-- =====================================================================
BEGIN;

DO $$
BEGIN
  IF to_regclass('optima_operativo.cc_observaciones') IS NULL THEN
    RAISE EXCEPTION 'Falta la migración 0010. No se aplicó nada.';
  END IF;
END $$;

-- ---------------------------------------------------------------- a) pagos inalterables
CREATE FUNCTION optima_operativo.cc_pagos_solo_anular() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.empresa_id, NEW.cuenta_id, NEW.sentido, NEW.efecto, NEW.numero, NEW.fecha, NEW.total,
      NEW.compensacion_id, NEW.observacion, NEW.origen, NEW.origen_ref, NEW.creado_en, NEW.creado_por)
     IS DISTINCT FROM
     (OLD.id, OLD.empresa_id, OLD.cuenta_id, OLD.sentido, OLD.efecto, OLD.numero, OLD.fecha, OLD.total,
      OLD.compensacion_id, OLD.observacion, OLD.origen, OLD.origen_ref, OLD.creado_en, OLD.creado_por) THEN
    RAISE EXCEPTION 'Un pago registrado no se modifica: se anula con motivo y se carga de nuevo.';
  END IF;
  IF NOT (OLD.estado = 'confirmado' AND NEW.estado = 'anulado') THEN
    RAISE EXCEPTION 'Cambio de estado de pago no permitido (% -> %).', OLD.estado, NEW.estado;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cc_pagos_solo_anular BEFORE UPDATE ON optima_operativo.cc_pagos
  FOR EACH ROW EXECUTE FUNCTION optima_operativo.cc_pagos_solo_anular();

-- ---------------------------------------------------------------- b) aplicaciones: solo revertir
CREATE FUNCTION optima_operativo.cc_aplicaciones_solo_revertir() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.empresa_id, NEW.cuenta_id, NEW.pago_id, NEW.nota_credito_id, NEW.documento_id, NEW.importe,
      NEW.creado_en, NEW.creado_por)
     IS DISTINCT FROM
     (OLD.id, OLD.empresa_id, OLD.cuenta_id, OLD.pago_id, OLD.nota_credito_id, OLD.documento_id, OLD.importe,
      OLD.creado_en, OLD.creado_por)
     OR NOT (OLD.estado = 'vigente' AND NEW.estado = 'revertida') THEN
    RAISE EXCEPTION 'Una aplicación solo se puede revertir (con motivo), no modificar.';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cc_aplicaciones_solo_revertir BEFORE UPDATE ON optima_operativo.cc_aplicaciones
  FOR EACH ROW EXECUTE FUNCTION optima_operativo.cc_aplicaciones_solo_revertir();

-- ---------------------------------------------------------------- c) echeqs: solo estado manual
CREATE FUNCTION optima_operativo.cc_echeqs_solo_estado() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.empresa_id, NEW.pago_medio_id, NEW.numero, NEW.banco, NEW.beneficiario, NEW.cuit_beneficiario,
      NEW.fecha_emision, NEW.fecha_pago, NEW.importe, NEW.comision)
     IS DISTINCT FROM
     (OLD.id, OLD.empresa_id, OLD.pago_medio_id, OLD.numero, OLD.banco, OLD.beneficiario, OLD.cuit_beneficiario,
      OLD.fecha_emision, OLD.fecha_pago, OLD.importe, OLD.comision) THEN
    RAISE EXCEPTION 'Los datos de un echeq no se modifican: solo su estado.';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cc_echeqs_solo_estado BEFORE UPDATE ON optima_operativo.cc_echeqs
  FOR EACH ROW EXECUTE FUNCTION optima_operativo.cc_echeqs_solo_estado();

-- ---------------------------------------------------------------- d) medios = total (al confirmar)
CREATE FUNCTION optima_operativo.cc_control_medios() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE pid uuid; tot numeric; suma numeric;
BEGIN
  -- (se lee el campo según la tabla que disparó la regla)
  IF TG_TABLE_NAME = 'cc_pagos' THEN pid := NEW.id; ELSE pid := NEW.pago_id; END IF;
  SELECT total INTO tot FROM optima_operativo.cc_pagos WHERE id = pid;
  SELECT coalesce(sum(importe), 0) INTO suma FROM optima_operativo.cc_pago_medios WHERE pago_id = pid;
  IF tot IS DISTINCT FROM suma THEN
    RAISE EXCEPTION 'La suma de los medios (%) no coincide con el total del pago (%).', suma, tot;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER cc_control_medios_pago AFTER INSERT ON optima_operativo.cc_pagos
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION optima_operativo.cc_control_medios();
CREATE CONSTRAINT TRIGGER cc_control_medios_medio AFTER INSERT ON optima_operativo.cc_pago_medios
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION optima_operativo.cc_control_medios();

-- ---------------------------------------------------------------- e) f) g) aplicaciones (al confirmar)
CREATE FUNCTION optima_operativo.cc_control_aplicacion() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  doc record; org_total numeric; org_efecto smallint; org_estado text;
  aplicado_doc numeric; aplicado_org numeric;
BEGIN
  IF NEW.estado <> 'vigente' THEN RETURN NULL; END IF;   -- revertir siempre está permitido
  SELECT importe, efecto, estado, tipo INTO doc FROM optima_operativo.cc_documentos WHERE id = NEW.documento_id;
  IF NEW.pago_id IS NOT NULL THEN
    SELECT total, efecto, estado INTO org_total, org_efecto, org_estado FROM optima_operativo.cc_pagos WHERE id = NEW.pago_id;
    SELECT coalesce(sum(importe), 0) INTO aplicado_org FROM optima_operativo.cc_aplicaciones
      WHERE pago_id = NEW.pago_id AND estado = 'vigente';
  ELSE
    SELECT importe, efecto, estado INTO org_total, org_efecto, org_estado FROM optima_operativo.cc_documentos WHERE id = NEW.nota_credito_id;
    SELECT coalesce(sum(importe), 0) INTO aplicado_org FROM optima_operativo.cc_aplicaciones
      WHERE nota_credito_id = NEW.nota_credito_id AND estado = 'vigente';
  END IF;
  SELECT coalesce(sum(importe), 0) INTO aplicado_doc FROM optima_operativo.cc_aplicaciones
    WHERE documento_id = NEW.documento_id AND estado = 'vigente';
  IF doc.estado <> 'confirmado' OR org_estado <> 'confirmado' THEN
    RAISE EXCEPTION 'No se puede aplicar sobre algo anulado o sin confirmar.';
  END IF;
  IF doc.tipo = 'nota_credito' THEN
    RAISE EXCEPTION 'Una nota de crédito no recibe aplicaciones: se aplica sobre una factura.';
  END IF;
  IF org_efecto = doc.efecto THEN
    RAISE EXCEPTION 'Sentido incorrecto: un cobro cancela deuda del tercero y un pago cancela deuda de la empresa.';
  END IF;
  IF aplicado_org > org_total THEN
    RAISE EXCEPTION 'Se aplicó más (%) que el total disponible (%).', aplicado_org, org_total;
  END IF;
  IF aplicado_doc > doc.importe THEN
    RAISE EXCEPTION 'El documento recibiría más (%) que su importe (%).', aplicado_doc, doc.importe;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER cc_control_aplicacion AFTER INSERT ON optima_operativo.cc_aplicaciones
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION optima_operativo.cc_control_aplicacion();

-- ---------------------------------------------------------------- permisos exactos del escritor
GRANT SELECT                 ON optima_operativo.cc_terceros     TO optima_cc_writer;   -- nombre y CUIT (beneficiario del echeq)
GRANT SELECT, INSERT, UPDATE ON optima_operativo.cc_pagos        TO optima_cc_writer;
GRANT SELECT, INSERT         ON optima_operativo.cc_pago_medios  TO optima_cc_writer;
GRANT SELECT, INSERT, UPDATE ON optima_operativo.cc_echeqs       TO optima_cc_writer;
GRANT SELECT, INSERT, UPDATE ON optima_operativo.cc_aplicaciones TO optima_cc_writer;

DO $$
DECLARE malos text;
BEGIN
  SELECT string_agg(t || ':' || p, ', ') INTO malos FROM (
    SELECT t, p, has_table_privilege('optima_cc_writer', 'optima_operativo.' || t, p) AS tiene,
      (t, p) IN (('cc_terceros','SELECT'),('cc_cuentas','SELECT'),('cc_documentos','SELECT'),
                 ('cc_pagos','SELECT'),('cc_pagos','INSERT'),('cc_pagos','UPDATE'),
                 ('cc_pago_medios','SELECT'),('cc_pago_medios','INSERT'),
                 ('cc_echeqs','SELECT'),('cc_echeqs','INSERT'),('cc_echeqs','UPDATE'),
                 ('cc_aplicaciones','SELECT'),('cc_aplicaciones','INSERT'),('cc_aplicaciones','UPDATE'),
                 ('cc_observaciones','SELECT'),('cc_observaciones','INSERT'),('cc_observaciones','UPDATE'),
                 ('cc_auditoria','INSERT')) AS debe
    FROM unnest(ARRAY['cc_terceros','cc_cuentas','cc_documentos','cc_documento_impuestos','cc_pagos',
                      'cc_pago_medios','cc_echeqs','cc_aplicaciones','cc_auditoria','cc_observaciones']) t,
         unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) p) x
  WHERE tiene <> debe;
  IF malos IS NOT NULL THEN
    RAISE EXCEPTION 'Permisos del escritor distintos de lo esperado: %', malos;
  END IF;
END $$;

COMMIT;
