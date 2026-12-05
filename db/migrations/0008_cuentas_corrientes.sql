-- =====================================================================
-- OPTIMA · Migración 0008 · Cuentas Corrientes (etapa 1)
-- ---------------------------------------------------------------------
-- Qué hace:   crea las 9 tablas de Cuentas Corrientes en el esquema
--             optima_operativo, separadas por empresa (seguridad por
--             fila, igual que movimientos_archivo) y sin permiso de borrar.
-- Dónde:      PRIMERO en una rama de prueba de Neon. Nunca directo en
--             producción.
-- Convención de signo (la misma que usa INFORME FRIOTEKAS):
--             efecto = +1  -> el tercero le debe MÁS a la empresa
--             efecto = -1  -> la empresa le debe MÁS al tercero
--             saldo de una cuenta = suma(efecto * importe)
--             positivo = le deben a la empresa; negativo = la empresa debe.
-- Todo va dentro de BEGIN/COMMIT: si algo falla, no queda nada a medias.
-- =====================================================================

BEGIN;

CREATE SCHEMA IF NOT EXISTS optima_operativo;

-- ---------------------------------------------------------------------
-- 1) TERCEROS: cada cliente, proveedor, socio o empresa vinculada, una vez.
-- ---------------------------------------------------------------------
CREATE TABLE optima_operativo.cc_terceros (
  id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id     text        NOT NULL,
  nombre         text        NOT NULL,
  cuit           text,                      -- solo números (CUIT o DNI)
  condicion_iva  text,
  telefono       text,
  email          text,
  observaciones  text,
  origen         text        NOT NULL DEFAULT 'optima',
  origen_ref     text,                      -- id del registro de la base de origen
  creado_en      timestamptz NOT NULL DEFAULT now(),
  creado_por     text        NOT NULL,
  CONSTRAINT cc_terceros_empresa_fmt CHECK (length(empresa_id) = 16 AND left(empresa_id, 4) = 'emp_'),
  CONSTRAINT cc_terceros_nombre_ok   CHECK (length(btrim(nombre)) > 0),
  CONSTRAINT cc_terceros_cuit_fmt    CHECK (cuit IS NULL OR (length(cuit) BETWEEN 7 AND 11 AND translate(cuit, '0123456789', '') = '')),
  CONSTRAINT cc_terceros_origen_ok   CHECK (origen IN ('optima', 'importado')),
  CONSTRAINT cc_terceros_emp_id_uk   UNIQUE (empresa_id, id)
);
-- Un mismo CUIT no puede estar dos veces en la misma empresa.
CREATE UNIQUE INDEX cc_terceros_cuit_uk   ON optima_operativo.cc_terceros (empresa_id, cuit)       WHERE cuit IS NOT NULL;
-- Repetir la importación no duplica terceros.
CREATE UNIQUE INDEX cc_terceros_import_uk ON optima_operativo.cc_terceros (empresa_id, origen_ref) WHERE origen = 'importado';

-- ---------------------------------------------------------------------
-- 2) CUENTAS: un tercero en un rol. Un tercero puede tener varios roles.
-- ---------------------------------------------------------------------
CREATE TABLE optima_operativo.cc_cuentas (
  id              uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id      text          NOT NULL,
  tercero_id      uuid          NOT NULL,
  rol             text          NOT NULL,
  plazo_dias      integer,                  -- opcional: Frioteka no usa plazos
  limite_credito  numeric(14,2),
  compensable     boolean       NOT NULL DEFAULT false,
  activa          boolean       NOT NULL DEFAULT true,
  creado_en       timestamptz   NOT NULL DEFAULT now(),
  creado_por      text          NOT NULL,
  CONSTRAINT cc_cuentas_rol_ok     CHECK (rol IN ('cliente', 'proveedor', 'socio', 'vinculada')),
  CONSTRAINT cc_cuentas_plazo_ok   CHECK (plazo_dias IS NULL OR plazo_dias BETWEEN 0 AND 365),
  CONSTRAINT cc_cuentas_limite_ok  CHECK (limite_credito IS NULL OR limite_credito >= 0),
  CONSTRAINT cc_cuentas_rol_uk     UNIQUE (empresa_id, tercero_id, rol),
  CONSTRAINT cc_cuentas_emp_id_uk  UNIQUE (empresa_id, id),
  CONSTRAINT cc_cuentas_tercero_fk FOREIGN KEY (empresa_id, tercero_id)
    REFERENCES optima_operativo.cc_terceros (empresa_id, id)
);

-- ---------------------------------------------------------------------
-- 3) DOCUMENTOS: lo que crea o corrige deuda (facturas, remitos, notas...).
-- ---------------------------------------------------------------------
CREATE TABLE optima_operativo.cc_documentos (
  id                uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id        text          NOT NULL,
  cuenta_id         uuid          NOT NULL,
  tipo              text          NOT NULL,
  efecto            smallint      NOT NULL,
  numero            text,
  fecha             date          NOT NULL,
  sucursal          text,
  categoria         text,
  importe           numeric(14,2) NOT NULL,
  estado            text          NOT NULL DEFAULT 'borrador',
  en_espera         boolean       NOT NULL DEFAULT false,
  motivo_espera     text,
  observacion       text,
  anulado_en        timestamptz,
  anulado_por       text,
  motivo_anulacion  text,
  origen            text          NOT NULL DEFAULT 'optima',
  origen_ref        text,
  creado_en         timestamptz   NOT NULL DEFAULT now(),
  creado_por        text          NOT NULL,
  CONSTRAINT cc_doc_tipo_ok    CHECK (tipo IN ('factura_emitida', 'remito_emitido', 'factura_recibida',
                                               'remito_recibido', 'comprobante_recibido', 'nota_credito',
                                               'nota_debito', 'prestamo_otorgado', 'prestamo_recibido',
                                               'gasto_por_cuenta', 'saldo_inicial')),
  CONSTRAINT cc_doc_efecto_ok  CHECK (efecto IN (-1, 1)),
  CONSTRAINT cc_doc_importe_ok CHECK (importe > 0),
  CONSTRAINT cc_doc_estado_ok  CHECK (estado IN ('borrador', 'confirmado', 'anulado')),
  CONSTRAINT cc_doc_anulado_ok CHECK (estado <> 'anulado'
                                      OR (anulado_en IS NOT NULL AND anulado_por IS NOT NULL
                                          AND length(btrim(coalesce(motivo_anulacion, ''))) > 0)),
  CONSTRAINT cc_doc_espera_ok  CHECK (NOT en_espera OR length(btrim(coalesce(motivo_espera, ''))) > 0),
  CONSTRAINT cc_doc_origen_ok  CHECK (origen IN ('optima', 'importado')),
  CONSTRAINT cc_doc_emp_id_uk  UNIQUE (empresa_id, id),
  CONSTRAINT cc_doc_cta_id_uk  UNIQUE (empresa_id, cuenta_id, id),
  CONSTRAINT cc_doc_cuenta_fk  FOREIGN KEY (empresa_id, cuenta_id)
    REFERENCES optima_operativo.cc_cuentas (empresa_id, id)
);
CREATE INDEX        cc_doc_cuenta_fecha_ix ON optima_operativo.cc_documentos (empresa_id, cuenta_id, fecha);
CREATE UNIQUE INDEX cc_doc_import_uk       ON optima_operativo.cc_documentos (empresa_id, origen_ref) WHERE origen = 'importado';

-- ---------------------------------------------------------------------
-- 4) IMPUESTOS de cada factura recibida (para el Libro IVA Compras).
-- ---------------------------------------------------------------------
CREATE TABLE optima_operativo.cc_documento_impuestos (
  documento_id     uuid          PRIMARY KEY,
  empresa_id       text          NOT NULL,
  subtotal         numeric(14,2),
  no_gravado       numeric(14,2),
  iva_21           numeric(14,2),
  iva_10_5         numeric(14,2),
  iva_27           numeric(14,2),
  perc_iva         numeric(14,2),
  perc_iibb        numeric(14,2),
  otros_impuestos  numeric(14,2),
  CONSTRAINT cc_imp_doc_fk FOREIGN KEY (empresa_id, documento_id)
    REFERENCES optima_operativo.cc_documentos (empresa_id, id)
);

-- ---------------------------------------------------------------------
-- 5) PAGOS: cobros recibidos y pagos realizados. Se registran UNA vez.
-- ---------------------------------------------------------------------
CREATE TABLE optima_operativo.cc_pagos (
  id                uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id        text          NOT NULL,
  cuenta_id         uuid          NOT NULL,
  sentido           text          NOT NULL,
  efecto            smallint      NOT NULL,
  numero            integer,                -- recibo (cobro) u orden de pago (pago)
  fecha             date          NOT NULL,
  total             numeric(14,2) NOT NULL,
  estado            text          NOT NULL DEFAULT 'borrador',
  compensacion_id   uuid,                   -- une los dos lados de una compensación
  observacion       text,
  anulado_en        timestamptz,
  anulado_por       text,
  motivo_anulacion  text,
  origen            text          NOT NULL DEFAULT 'optima',
  origen_ref        text,
  creado_en         timestamptz   NOT NULL DEFAULT now(),
  creado_por        text          NOT NULL,
  CONSTRAINT cc_pag_sentido_ok CHECK ((sentido = 'cobro' AND efecto = -1) OR (sentido = 'pago' AND efecto = 1)),
  CONSTRAINT cc_pag_total_ok   CHECK (total > 0),
  CONSTRAINT cc_pag_numero_ok  CHECK (numero IS NULL OR numero > 0),
  CONSTRAINT cc_pag_estado_ok  CHECK (estado IN ('borrador', 'confirmado', 'anulado')),
  CONSTRAINT cc_pag_anulado_ok CHECK (estado <> 'anulado'
                                      OR (anulado_en IS NOT NULL AND anulado_por IS NOT NULL
                                          AND length(btrim(coalesce(motivo_anulacion, ''))) > 0)),
  CONSTRAINT cc_pag_origen_ok  CHECK (origen IN ('optima', 'importado')),
  CONSTRAINT cc_pag_numero_uk  UNIQUE (empresa_id, sentido, numero),
  CONSTRAINT cc_pag_emp_id_uk  UNIQUE (empresa_id, id),
  CONSTRAINT cc_pag_cta_id_uk  UNIQUE (empresa_id, cuenta_id, id),
  CONSTRAINT cc_pag_cuenta_fk  FOREIGN KEY (empresa_id, cuenta_id)
    REFERENCES optima_operativo.cc_cuentas (empresa_id, id)
);
CREATE INDEX        cc_pag_cuenta_fecha_ix ON optima_operativo.cc_pagos (empresa_id, cuenta_id, fecha);
CREATE UNIQUE INDEX cc_pag_import_uk       ON optima_operativo.cc_pagos (empresa_id, origen_ref) WHERE origen = 'importado';

-- ---------------------------------------------------------------------
-- 6) MEDIOS de cada pago (un pago puede tener varios).
-- ---------------------------------------------------------------------
CREATE TABLE optima_operativo.cc_pago_medios (
  id          uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id  text          NOT NULL,
  pago_id     uuid          NOT NULL,
  medio       text          NOT NULL,
  importe     numeric(14,2) NOT NULL,
  sucursal    text,
  referencia  text,                         -- nº de operación, qué se entregó, etc.
  detalle     text,
  CONSTRAINT cc_med_medio_ok   CHECK (medio IN ('efectivo', 'transferencia', 'cheque', 'echeq', 'tarjeta',
                                                'especie', 'compensacion', 'no_registrado')),
  CONSTRAINT cc_med_importe_ok CHECK (importe > 0),
  CONSTRAINT cc_med_emp_id_uk  UNIQUE (empresa_id, id),
  CONSTRAINT cc_med_pago_fk    FOREIGN KEY (empresa_id, pago_id)
    REFERENCES optima_operativo.cc_pagos (empresa_id, id)
);
CREATE INDEX cc_med_pago_ix ON optima_operativo.cc_pago_medios (empresa_id, pago_id);

-- ---------------------------------------------------------------------
-- 7) ECHEQS emitidos (cada uno es el detalle de un medio de pago).
--    El estado "emitido / a debitar / debitado" se calcula por la fecha;
--    acá solo se guardan las excepciones que marca una persona.
-- ---------------------------------------------------------------------
CREATE TABLE optima_operativo.cc_echeqs (
  id                 uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id         text          NOT NULL,
  pago_medio_id      uuid          NOT NULL,
  numero             text          NOT NULL,
  banco              text,
  beneficiario       text,
  cuit_beneficiario  text,
  fecha_emision      date          NOT NULL,
  fecha_pago         date          NOT NULL,
  importe            numeric(14,2) NOT NULL,
  comision           numeric(14,2),
  estado_manual      text,
  motivo_estado      text,
  CONSTRAINT cc_ech_medio_uk   UNIQUE (pago_medio_id),
  CONSTRAINT cc_ech_importe_ok CHECK (importe > 0),
  CONSTRAINT cc_ech_comision_ok CHECK (comision IS NULL OR comision >= 0),
  CONSTRAINT cc_ech_fechas_ok  CHECK (fecha_pago >= fecha_emision),
  CONSTRAINT cc_ech_estado_ok  CHECK (estado_manual IS NULL
                                      OR estado_manual IN ('aceptado', 'rechazado', 'anulado', 'repudiado')),
  CONSTRAINT cc_ech_motivo_ok  CHECK (estado_manual IS NULL OR estado_manual = 'aceptado'
                                      OR length(btrim(coalesce(motivo_estado, ''))) > 0),
  CONSTRAINT cc_ech_medio_fk   FOREIGN KEY (empresa_id, pago_medio_id)
    REFERENCES optima_operativo.cc_pago_medios (empresa_id, id)
);
CREATE INDEX cc_ech_fecha_pago_ix ON optima_operativo.cc_echeqs (empresa_id, fecha_pago);

-- ---------------------------------------------------------------------
-- 8) APLICACIONES: cuánto de cada pago cancela cada documento.
--    cuenta_id está en las dos claves foráneas: la base de datos misma
--    impide aplicar un pago a un documento de OTRA cuenta.
-- ---------------------------------------------------------------------
CREATE TABLE optima_operativo.cc_aplicaciones (
  id                uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id        text          NOT NULL,
  cuenta_id         uuid          NOT NULL,
  pago_id           uuid          NOT NULL,
  documento_id      uuid          NOT NULL,
  importe           numeric(14,2) NOT NULL,
  estado            text          NOT NULL DEFAULT 'vigente',
  revertida_en      timestamptz,
  revertida_por     text,
  motivo_reversion  text,
  creado_en         timestamptz   NOT NULL DEFAULT now(),
  creado_por        text          NOT NULL,
  CONSTRAINT cc_apl_importe_ok   CHECK (importe > 0),
  CONSTRAINT cc_apl_estado_ok    CHECK (estado IN ('vigente', 'revertida')),
  CONSTRAINT cc_apl_revertida_ok CHECK (estado <> 'revertida'
                                        OR (revertida_en IS NOT NULL AND revertida_por IS NOT NULL
                                            AND length(btrim(coalesce(motivo_reversion, ''))) > 0)),
  CONSTRAINT cc_apl_pago_fk      FOREIGN KEY (empresa_id, cuenta_id, pago_id)
    REFERENCES optima_operativo.cc_pagos (empresa_id, cuenta_id, id),
  CONSTRAINT cc_apl_doc_fk       FOREIGN KEY (empresa_id, cuenta_id, documento_id)
    REFERENCES optima_operativo.cc_documentos (empresa_id, cuenta_id, id)
);
CREATE INDEX cc_apl_pago_ix ON optima_operativo.cc_aplicaciones (empresa_id, pago_id);
CREATE INDEX cc_apl_doc_ix  ON optima_operativo.cc_aplicaciones (empresa_id, documento_id);

-- ---------------------------------------------------------------------
-- 9) AUDITORÍA: quién hizo qué, cuándo y por qué. Solo se agrega.
-- ---------------------------------------------------------------------
CREATE TABLE optima_operativo.cc_auditoria (
  id           bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  empresa_id   text        NOT NULL,
  tabla        text        NOT NULL,
  registro_id  uuid        NOT NULL,
  accion       text        NOT NULL,
  usuario      text        NOT NULL,
  en           timestamptz NOT NULL DEFAULT now(),
  antes        jsonb,
  despues      jsonb,
  motivo       text,
  CONSTRAINT cc_aud_empresa_fmt CHECK (length(empresa_id) = 16 AND left(empresa_id, 4) = 'emp_'),
  CONSTRAINT cc_aud_accion_ok   CHECK (accion IN ('alta', 'modificacion', 'confirmacion', 'anulacion', 'aplicacion',
                                                  'reversion', 'espera', 'compensacion', 'importacion'))
);
CREATE INDEX cc_aud_registro_ix ON optima_operativo.cc_auditoria (empresa_id, tabla, registro_id);

-- ---------------------------------------------------------------------
-- 10) SEGURIDAD POR FILA: cada empresa ve y escribe solo lo suyo.
--     Misma regla que movimientos_archivo (variable optima.empresa_id).
-- ---------------------------------------------------------------------
ALTER TABLE optima_operativo.cc_terceros            ENABLE ROW LEVEL SECURITY;
ALTER TABLE optima_operativo.cc_cuentas             ENABLE ROW LEVEL SECURITY;
ALTER TABLE optima_operativo.cc_documentos          ENABLE ROW LEVEL SECURITY;
ALTER TABLE optima_operativo.cc_documento_impuestos ENABLE ROW LEVEL SECURITY;
ALTER TABLE optima_operativo.cc_pagos               ENABLE ROW LEVEL SECURITY;
ALTER TABLE optima_operativo.cc_pago_medios         ENABLE ROW LEVEL SECURITY;
ALTER TABLE optima_operativo.cc_echeqs              ENABLE ROW LEVEL SECURITY;
ALTER TABLE optima_operativo.cc_aplicaciones        ENABLE ROW LEVEL SECURITY;
ALTER TABLE optima_operativo.cc_auditoria           ENABLE ROW LEVEL SECURITY;

ALTER TABLE optima_operativo.cc_terceros            FORCE ROW LEVEL SECURITY;
ALTER TABLE optima_operativo.cc_cuentas             FORCE ROW LEVEL SECURITY;
ALTER TABLE optima_operativo.cc_documentos          FORCE ROW LEVEL SECURITY;
ALTER TABLE optima_operativo.cc_documento_impuestos FORCE ROW LEVEL SECURITY;
ALTER TABLE optima_operativo.cc_pagos               FORCE ROW LEVEL SECURITY;
ALTER TABLE optima_operativo.cc_pago_medios         FORCE ROW LEVEL SECURITY;
ALTER TABLE optima_operativo.cc_echeqs              FORCE ROW LEVEL SECURITY;
ALTER TABLE optima_operativo.cc_aplicaciones        FORCE ROW LEVEL SECURITY;
ALTER TABLE optima_operativo.cc_auditoria           FORCE ROW LEVEL SECURITY;

CREATE POLICY cc_terceros_por_empresa ON optima_operativo.cc_terceros
  USING (empresa_id = current_setting('optima.empresa_id', true))
  WITH CHECK (empresa_id = current_setting('optima.empresa_id', true));
CREATE POLICY cc_cuentas_por_empresa ON optima_operativo.cc_cuentas
  USING (empresa_id = current_setting('optima.empresa_id', true))
  WITH CHECK (empresa_id = current_setting('optima.empresa_id', true));
CREATE POLICY cc_documentos_por_empresa ON optima_operativo.cc_documentos
  USING (empresa_id = current_setting('optima.empresa_id', true))
  WITH CHECK (empresa_id = current_setting('optima.empresa_id', true));
CREATE POLICY cc_documento_impuestos_por_empresa ON optima_operativo.cc_documento_impuestos
  USING (empresa_id = current_setting('optima.empresa_id', true))
  WITH CHECK (empresa_id = current_setting('optima.empresa_id', true));
CREATE POLICY cc_pagos_por_empresa ON optima_operativo.cc_pagos
  USING (empresa_id = current_setting('optima.empresa_id', true))
  WITH CHECK (empresa_id = current_setting('optima.empresa_id', true));
CREATE POLICY cc_pago_medios_por_empresa ON optima_operativo.cc_pago_medios
  USING (empresa_id = current_setting('optima.empresa_id', true))
  WITH CHECK (empresa_id = current_setting('optima.empresa_id', true));
CREATE POLICY cc_echeqs_por_empresa ON optima_operativo.cc_echeqs
  USING (empresa_id = current_setting('optima.empresa_id', true))
  WITH CHECK (empresa_id = current_setting('optima.empresa_id', true));
CREATE POLICY cc_aplicaciones_por_empresa ON optima_operativo.cc_aplicaciones
  USING (empresa_id = current_setting('optima.empresa_id', true))
  WITH CHECK (empresa_id = current_setting('optima.empresa_id', true));
CREATE POLICY cc_auditoria_por_empresa ON optima_operativo.cc_auditoria
  USING (empresa_id = current_setting('optima.empresa_id', true))
  WITH CHECK (empresa_id = current_setting('optima.empresa_id', true));

-- ---------------------------------------------------------------------
-- 11) PERMISOS: el rol de solo lectura puede consultar (para revisar
--     desde el editor de Neon). El rol de la aplicación se define en un
--     paso aparte, sin permiso de DELETE.
-- ---------------------------------------------------------------------
GRANT USAGE ON SCHEMA optima_operativo TO optima_prod_reader;
GRANT SELECT ON
  optima_operativo.cc_terceros, optima_operativo.cc_cuentas, optima_operativo.cc_documentos,
  optima_operativo.cc_documento_impuestos, optima_operativo.cc_pagos, optima_operativo.cc_pago_medios,
  optima_operativo.cc_echeqs, optima_operativo.cc_aplicaciones, optima_operativo.cc_auditoria
TO optima_prod_reader;

COMMIT;
