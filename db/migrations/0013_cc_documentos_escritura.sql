-- =====================================================================
-- OPTIMA · Cuentas Corrientes · 0013 — Cargar comprobantes y cuentas desde OPTIMA
-- Requisitos: 0008 a 0012 aplicadas.
-- Qué hace:
--   1) Un documento guardado no se reescribe: solo puede (a) pasar de "confirmado"
--      a "anulado" con fecha, usuario y motivo, o (b) cambiar su marca de "en espera".
--   2) Desglose de impuestos (de lo cargado DESDE OPTIMA; el histórico importado queda como
--      vino): tiene que sumar EXACTO el total; en las
--      FACTURAS cargadas desde OPTIMA el desglose es obligatorio (se controla al
--      confirmar la transacción: si falta o no cierra, no se guarda nada).
--   3) No se repite un comprobante cargado desde OPTIMA: misma cuenta, tipo y número
--      (los anulados no cuentan).
--   4) Permisos exactos del escritor (sin DELETE): agregar terceros, cuentas,
--      documentos y desgloses; actualizar documentos solo dentro de la regla 1.
-- =====================================================================
BEGIN;

DO $$
BEGIN
  IF to_regclass('optima_operativo.cc_firmas') IS NULL THEN
    RAISE EXCEPTION 'Falta la migración 0012. No se aplicó nada.';
  END IF;
END $$;

-- ---------------------------------------------------------------- 1) documentos inalterables
CREATE FUNCTION optima_operativo.cc_documentos_solo_anular_o_espera() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.empresa_id, NEW.cuenta_id, NEW.tipo, NEW.efecto, NEW.numero, NEW.fecha, NEW.sucursal, NEW.categoria,
      NEW.importe, NEW.observacion, NEW.origen, NEW.origen_ref, NEW.creado_en, NEW.creado_por)
     IS DISTINCT FROM
     (OLD.id, OLD.empresa_id, OLD.cuenta_id, OLD.tipo, OLD.efecto, OLD.numero, OLD.fecha, OLD.sucursal, OLD.categoria,
      OLD.importe, OLD.observacion, OLD.origen, OLD.origen_ref, OLD.creado_en, OLD.creado_por) THEN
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
CREATE TRIGGER cc_documentos_solo_anular_o_espera BEFORE UPDATE ON optima_operativo.cc_documentos
  FOR EACH ROW EXECUTE FUNCTION optima_operativo.cc_documentos_solo_anular_o_espera();

-- ---------------------------------------------------------------- 2) desglose = total
ALTER TABLE optima_operativo.cc_documento_impuestos ADD CONSTRAINT cc_imp_no_negativos CHECK (
  coalesce(subtotal, 0) >= 0 AND coalesce(no_gravado, 0) >= 0 AND coalesce(iva_21, 0) >= 0 AND coalesce(iva_10_5, 0) >= 0
  AND coalesce(iva_27, 0) >= 0 AND coalesce(perc_iva, 0) >= 0 AND coalesce(perc_iibb, 0) >= 0 AND coalesce(otros_impuestos, 0) >= 0) NOT VALID;  -- solo controla lo nuevo: hay desgloses históricos importados con valores negativos

CREATE FUNCTION optima_operativo.cc_control_desglose() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE doc record; suma numeric; hay boolean; did uuid;
BEGIN
  IF TG_TABLE_NAME = 'cc_documentos' THEN did := NEW.id; ELSE did := NEW.documento_id; END IF;
  SELECT d.id, d.tipo, d.importe, d.origen INTO doc FROM optima_operativo.cc_documentos d WHERE d.id = did;
  SELECT true, coalesce(subtotal, 0) + coalesce(no_gravado, 0) + coalesce(iva_21, 0) + coalesce(iva_10_5, 0) + coalesce(iva_27, 0)
               + coalesce(perc_iva, 0) + coalesce(perc_iibb, 0) + coalesce(otros_impuestos, 0)
    INTO hay, suma FROM optima_operativo.cc_documento_impuestos WHERE documento_id = doc.id;
  -- El histórico importado queda como vino de la base de origen; la regla vale para lo cargado en OPTIMA.
  IF doc.origen <> 'optima' THEN RETURN NULL; END IF;
  IF hay THEN
    IF suma <> doc.importe THEN
      RAISE EXCEPTION 'El desglose de impuestos (%) no coincide con el total del comprobante (%).', suma, doc.importe;
    END IF;
  ELSIF doc.origen = 'optima' AND doc.tipo IN ('factura_emitida', 'factura_recibida') THEN
    RAISE EXCEPTION 'Las facturas necesitan el desglose de impuestos.';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER cc_control_desglose_doc AFTER INSERT ON optima_operativo.cc_documentos
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION optima_operativo.cc_control_desglose();
CREATE CONSTRAINT TRIGGER cc_control_desglose_imp AFTER INSERT ON optima_operativo.cc_documento_impuestos
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION optima_operativo.cc_control_desglose();

-- ---------------------------------------------------------------- 3) sin duplicados (cargados desde OPTIMA)
CREATE UNIQUE INDEX cc_doc_numero_optima_uk ON optima_operativo.cc_documentos (empresa_id, cuenta_id, tipo, numero)
  WHERE origen = 'optima' AND numero IS NOT NULL AND estado <> 'anulado';

-- ---------------------------------------------------------------- 4) permisos exactos del escritor
GRANT INSERT                 ON optima_operativo.cc_terceros            TO optima_cc_writer;
GRANT INSERT                 ON optima_operativo.cc_cuentas             TO optima_cc_writer;
GRANT INSERT, UPDATE         ON optima_operativo.cc_documentos          TO optima_cc_writer;
GRANT SELECT, INSERT         ON optima_operativo.cc_documento_impuestos TO optima_cc_writer;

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
                 ('cc_auditoria','INSERT')) AS debe
    FROM unnest(ARRAY['cc_terceros','cc_cuentas','cc_documentos','cc_documento_impuestos','cc_pagos',
                      'cc_pago_medios','cc_echeqs','cc_aplicaciones','cc_auditoria','cc_observaciones','cc_firmas']) t,
         unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) p) x
  WHERE tiene <> debe;
  IF malos IS NOT NULL THEN
    RAISE EXCEPTION 'Permisos del escritor distintos de lo esperado: %', malos;
  END IF;
END $$;

COMMIT;
