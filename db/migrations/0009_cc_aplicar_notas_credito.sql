-- =====================================================================
-- OPTIMA · Migración 0009 · Cuentas Corrientes: aplicar notas de crédito
-- ---------------------------------------------------------------------
-- Por qué:   en INFORME FRIOTEKAS hay 99 notas de crédito y casi todas se
--            pagan "dentro" del mismo echeq que la factura (el echeq cubre
--            factura menos nota de crédito). Además, el caso DAL-VA (factura
--            en espera de una NC) necesita aplicar la NC a esa factura.
-- Qué hace:  una aplicación ahora puede venir de un PAGO o de una NOTA DE
--            CRÉDITO (nunca de los dos a la vez), siempre de la misma cuenta.
-- Dónde:     primero en la rama de prueba (prueba-cc), después de la 0008.
-- =====================================================================

BEGIN;

ALTER TABLE optima_operativo.cc_aplicaciones
  ALTER COLUMN pago_id DROP NOT NULL;

ALTER TABLE optima_operativo.cc_aplicaciones
  ADD COLUMN nota_credito_id uuid;

-- Exactamente uno de los dos: o un pago, o una nota de crédito.
ALTER TABLE optima_operativo.cc_aplicaciones
  ADD CONSTRAINT cc_apl_origen_unico CHECK ((pago_id IS NULL) <> (nota_credito_id IS NULL));

-- La nota de crédito tiene que ser un documento de la MISMA cuenta.
ALTER TABLE optima_operativo.cc_aplicaciones
  ADD CONSTRAINT cc_apl_nc_fk FOREIGN KEY (empresa_id, cuenta_id, nota_credito_id)
    REFERENCES optima_operativo.cc_documentos (empresa_id, cuenta_id, id);

-- Una nota de crédito no se aplica a sí misma.
ALTER TABLE optima_operativo.cc_aplicaciones
  ADD CONSTRAINT cc_apl_nc_distinta CHECK (nota_credito_id IS NULL OR nota_credito_id <> documento_id);

CREATE INDEX cc_apl_nc_ix ON optima_operativo.cc_aplicaciones (empresa_id, nota_credito_id);

COMMIT;
