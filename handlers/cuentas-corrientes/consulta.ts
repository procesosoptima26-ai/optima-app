/** OPTIMA · Cuentas Corrientes (Mapa Maestro, Bloque 4) — consulta de SOLO LECTURA.
 * Vistas:
 *   ?vista=cc-cuentas             lista de cuentas con saldo, pendientes y antigüedad
 *   ?vista=cc-ficha&cuenta=<id>   ficha: movimientos con saldo acumulado y aplicaciones
 * Seguridad:
 *   - Autoriza con el guard central: módulo CUENTAS_CORRIENTES, permiso cuentasCorrientes.ver
 *     y capacidad contractual cuentas_corrientes.cuentas.consultar.
 *   - La empresa sale de la SESIÓN (id estable emp_...), nunca del navegador.
 *   - Cada consulta corre en una transacción READ ONLY con optima.empresa_id fijado:
 *     la seguridad por fila de Neon solo deja ver lo de esa empresa.
 *   - Las cuentas de socio solo se muestran con el permiso cuentasCorrientes.verSocios;
 *     sin él, la ficha de un socio responde igual que una cuenta inexistente.
 * Importes: siempre en CENTAVOS enteros (sin errores de redondeo).
 */
import type { VercelRequest, VercelResponse } from "@vercel/node";
import type { ConexionPgNode183, PoolPgNode183 } from "../../core/adaptador-pg-node-12c183.js";
import { esIdEmpresaEstable } from "../../lib/empresa-estable.js";
import { armarCheques, SQL_CHEQUES } from "./cheques.js";
import { hoyArgentina } from "./pagos.js";
import { armarObservacion, type ObservacionPublica } from "./observaciones.js";
import { leerFirmaVerificada } from "./firmas.js";

type Autorizado = { sucursales?: readonly string[]; contexto: { permisos: readonly string[]; empresa: { idEstable?: string } } } | null;
export type DependenciasCC = Readonly<{
  autorizar: (req: VercelRequest, res: VercelResponse) => Promise<Autorizado>;
  pool: PoolPgNode183 & { configurado(): boolean };
}>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// Documentos que generan una deuda a cancelar (en cualquiera de los dos sentidos).
// Los préstamos también: se cancelan con pagos. En cuentas de SOCIO no se marcan pendientes
// porque sus deudas se compensan entre sí y no se aplican una por una.
const TIPOS_DEUDA = ["factura_emitida", "remito_emitido", "factura_recibida", "remito_recibido",
  "comprobante_recibido", "nota_debito", "gasto_por_cuenta", "saldo_inicial",
  "prestamo_otorgado", "prestamo_recibido"];

const entero = (v: unknown): number => {
  const n = Number(v ?? 0);
  if (!Number.isSafeInteger(n)) throw Error("Importe fuera de rango");
  return n;
};
const texto = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const fecha = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  // pg entrega las columnas DATE como Date a medianoche LOCAL: se leen con getters locales
  // para que nunca se corra un día por zona horaria.
  if (v instanceof Date) {
    const d2 = (n: number) => String(n).padStart(2, "0");
    return `${v.getFullYear()}-${d2(v.getMonth() + 1)}-${d2(v.getDate())}`;
  }
  return String(v).slice(0, 10);
};

// ---------------------------------------------------------------- SQL
const SQL_CUENTAS = `
WITH docs AS (
  SELECT d.cuenta_id, d.tipo, d.efecto, d.fecha, d.vencimiento, round(d.importe * 100)::bigint AS imp,
    coalesce((SELECT round(sum(a.importe) * 100) FROM optima_operativo.cc_aplicaciones a
              WHERE a.estado = 'vigente' AND CASE WHEN d.tipo = 'nota_credito'
                THEN a.nota_credito_id = d.id ELSE a.documento_id = d.id END), 0)::bigint AS aplicado
  FROM optima_operativo.cc_documentos d WHERE d.estado = 'confirmado'),
pagos AS (
  SELECT p.cuenta_id, p.efecto, round(p.total * 100)::bigint AS tot,
    coalesce((SELECT round(sum(a.importe) * 100) FROM optima_operativo.cc_aplicaciones a
              WHERE a.pago_id = p.id AND a.estado = 'vigente'), 0)::bigint AS aplicado
  FROM optima_operativo.cc_pagos p WHERE p.estado = 'confirmado')
SELECT c.id, t.nombre, t.cuit, c.rol, c.compensable, c.tercero_id,
  (coalesce((SELECT sum(efecto * imp) FROM docs WHERE docs.cuenta_id = c.id), 0)
   + coalesce((SELECT sum(efecto * tot) FROM pagos WHERE pagos.cuenta_id = c.id), 0))::bigint AS saldo,
  (SELECT count(*) FROM docs WHERE docs.cuenta_id = c.id AND c.rol <> 'socio'
     AND docs.tipo = ANY($2::text[]) AND docs.imp > docs.aplicado) AS pendientes,
  (SELECT coalesce(sum(docs.efecto * (docs.imp - docs.aplicado)), 0) FROM docs WHERE docs.cuenta_id = c.id AND c.rol <> 'socio'
     AND docs.tipo = ANY($2::text[]) AND docs.imp > docs.aplicado)::bigint AS importe_pendiente,
  (SELECT min(fecha) FROM docs WHERE docs.cuenta_id = c.id AND c.rol <> 'socio'
     AND docs.tipo = ANY($2::text[]) AND docs.imp > docs.aplicado) AS mas_viejo,
  -- Vencido: lo pendiente de comprobantes con vencimiento anterior a hoy (hora de Argentina).
  (SELECT coalesce(sum(docs.efecto * (docs.imp - docs.aplicado)), 0) FROM docs WHERE docs.cuenta_id = c.id AND c.rol <> 'socio'
     AND docs.tipo = ANY($2::text[]) AND docs.imp > docs.aplicado
     AND docs.vencimiento < (now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date)::bigint AS vencido,
  ((SELECT coalesce(sum(tot - aplicado), 0) FROM pagos WHERE pagos.cuenta_id = c.id AND tot > aplicado)
   + (SELECT coalesce(sum(imp - aplicado), 0) FROM docs WHERE docs.cuenta_id = c.id
        AND docs.tipo = 'nota_credito' AND imp > aplicado))::bigint AS sin_aplicar
FROM optima_operativo.cc_cuentas c
JOIN optima_operativo.cc_terceros t ON t.id = c.tercero_id
WHERE c.activa AND ($1::boolean OR c.rol <> 'socio')
ORDER BY t.nombre, c.rol`;

const SQL_CUENTA = `
SELECT c.id, t.nombre, t.cuit, c.rol, c.compensable
FROM optima_operativo.cc_cuentas c JOIN optima_operativo.cc_terceros t ON t.id = c.tercero_id
WHERE c.id = $1 AND c.activa AND ($2::boolean OR c.rol <> 'socio')`;

const SQL_MOVIMIENTOS = `
SELECT 'documento' AS clase, d.id, d.tipo, d.numero, d.fecha, d.efecto, round(d.importe * 100)::bigint AS importe,
  d.sucursal, d.observacion, d.en_espera, d.motivo_espera, d.origen, NULL::text AS medios,
  coalesce((SELECT round(sum(a.importe) * 100) FROM optima_operativo.cc_aplicaciones a
            WHERE a.estado = 'vigente' AND CASE WHEN d.tipo = 'nota_credito'
              THEN a.nota_credito_id = d.id ELSE a.documento_id = d.id END), 0)::bigint AS aplicado,
  d.creado_en, false AS firmado, NULL::uuid AS compensacion_id, NULL::integer AS comp_numero, d.vencimiento,
  EXISTS (SELECT 1 FROM optima_operativo.cc_documento_imagenes i WHERE i.documento_id = d.id) AS con_foto
FROM optima_operativo.cc_documentos d WHERE d.cuenta_id = $1 AND d.estado = 'confirmado'
UNION ALL
SELECT 'pago', p.id, p.sentido, p.numero::text, p.fecha, p.efecto, round(p.total * 100)::bigint,
  (SELECT string_agg(DISTINCT m.sucursal, ', ' ORDER BY m.sucursal) FROM optima_operativo.cc_pago_medios m WHERE m.pago_id = p.id),
  p.observacion, false, NULL, p.origen,
  (SELECT string_agg(DISTINCT m.medio, ', ' ORDER BY m.medio) FROM optima_operativo.cc_pago_medios m WHERE m.pago_id = p.id),
  coalesce((SELECT round(sum(a.importe) * 100) FROM optima_operativo.cc_aplicaciones a
            WHERE a.pago_id = p.id AND a.estado = 'vigente'), 0)::bigint,
  p.creado_en, EXISTS (SELECT 1 FROM optima_operativo.cc_firmas f WHERE f.pago_id = p.id),
  p.compensacion_id, (SELECT k.numero FROM optima_operativo.cc_compensaciones k WHERE k.id = p.compensacion_id), NULL::date, false
FROM optima_operativo.cc_pagos p WHERE p.cuenta_id = $1 AND p.estado = 'confirmado'
ORDER BY fecha, creado_en, id`;

/** Anulados: se muestran tachados en la ficha; no suman al saldo ni salen en el resumen. */
const SQL_ANULADOS = `
SELECT 'documento' AS clase, d.id, d.tipo, d.numero, d.fecha, d.efecto, round(d.importe * 100)::bigint AS importe, d.origen,
  NULL::text AS medios, d.anulado_por, d.anulado_en, d.motivo_anulacion, d.creado_en,
  NULL::uuid AS compensacion_id, NULL::integer AS comp_numero
FROM optima_operativo.cc_documentos d WHERE d.cuenta_id = $1 AND d.estado = 'anulado'
UNION ALL
SELECT 'pago', p.id, p.sentido, p.numero::text, p.fecha, p.efecto, round(p.total * 100)::bigint, p.origen,
  (SELECT string_agg(DISTINCT m.medio, ', ' ORDER BY m.medio) FROM optima_operativo.cc_pago_medios m WHERE m.pago_id = p.id),
  p.anulado_por, p.anulado_en, p.motivo_anulacion, p.creado_en,
  p.compensacion_id, (SELECT k.numero FROM optima_operativo.cc_compensaciones k WHERE k.id = p.compensacion_id)
FROM optima_operativo.cc_pagos p WHERE p.cuenta_id = $1 AND p.estado = 'anulado'
ORDER BY fecha, creado_en, id`;

export type AnuladoFicha = { clase: "documento" | "pago"; id: string; tipo: string; numero: string | null; fecha: string; efecto: number;
  importe: number; importado: boolean; medios: string | null; anuladoPor: string | null; anuladoEn: string | null; motivo: string | null;
  observaciones: ObservacionPublica[]; compensacion: { id: string; numero: number } | null };
export function armarAnulados(filas: readonly Record<string, unknown>[], observaciones: readonly Record<string, unknown>[] = []): AnuladoFicha[] {
  const obs = new Map<string, ObservacionPublica[]>();
  for (const f of observaciones) { const o = armarObservacion(f); (obs.get(o.movimiento) ?? obs.set(o.movimiento, []).get(o.movimiento)!).push(o); }
  return filas.map((f) => ({ clase: f.clase === "pago" ? "pago" : "documento", id: String(f.id), tipo: String(f.tipo), numero: texto(f.numero),
    fecha: fecha(f.fecha) ?? "", efecto: entero(f.efecto), importe: entero(f.importe), importado: f.origen === "importado",
    medios: texto(f.medios), anuladoPor: texto(f.anulado_por), anuladoEn: texto(f.anulado_en), motivo: texto(f.motivo_anulacion),
    observaciones: obs.get(String(f.id)) ?? [], compensacion: compensacionDe(f) }));
}

/** La otra cuenta (cliente ↔ proveedor) del mismo tercero, si las dos son compensables. */
const SQL_CONTRAPARTE = `
SELECT c2.id, c2.rol FROM optima_operativo.cc_cuentas c1
JOIN optima_operativo.cc_cuentas c2 ON c2.tercero_id = c1.tercero_id AND c2.id <> c1.id AND c2.activa AND c2.compensable
WHERE c1.id = $1 AND c1.compensable AND c1.rol IN ('cliente', 'proveedor') AND c2.rol IN ('cliente', 'proveedor') AND c2.rol <> c1.rol
LIMIT 1`;

const SQL_COMPENSACION = `
SELECT k.id, k.numero, k.fecha, round(k.total * 100)::bigint AS total, k.estado, k.observacion, k.creado_por, k.creado_en,
  k.anulado_por, k.anulado_en, k.motivo_anulacion, t.nombre, t.cuit
FROM optima_operativo.cc_compensaciones k JOIN optima_operativo.cc_terceros t ON t.id = k.tercero_id WHERE k.id = $1`;
const SQL_COMPENSACION_LADOS = `
SELECT p.sentido, d.tipo, d.numero, d.fecha, round(a.importe * 100)::bigint AS importe
FROM optima_operativo.cc_pagos p
JOIN optima_operativo.cc_aplicaciones a ON a.pago_id = p.id
JOIN optima_operativo.cc_documentos d ON d.id = a.documento_id
WHERE p.compensacion_id = $1 AND (a.estado = 'vigente' OR p.estado = 'anulado')
ORDER BY p.sentido, d.fecha, d.numero`;

export type CompensacionDetalle = { id: string; numero: number; fecha: string; total: number; anulada: boolean; observacion: string | null;
  creadoPor: string; nombre: string; cuit: string | null; anulado: { por: string | null; en: string | null; motivo: string | null } | null;
  ventas: Array<{ tipo: string; numero: string | null; fecha: string; importe: number }>;
  compras: Array<{ tipo: string; numero: string | null; fecha: string; importe: number }> };
export function armarCompensacion(k: Record<string, unknown>, lados: readonly Record<string, unknown>[]): CompensacionDetalle {
  const linea = (f: Record<string, unknown>) => ({ tipo: String(f.tipo), numero: texto(f.numero), fecha: fecha(f.fecha) ?? "", importe: entero(f.importe) });
  const anulada = k.estado === "anulado";
  return { id: String(k.id), numero: entero(k.numero), fecha: fecha(k.fecha) ?? "", total: entero(k.total), anulada,
    observacion: texto(k.observacion), creadoPor: String(k.creado_por), nombre: String(k.nombre), cuit: texto(k.cuit),
    anulado: anulada ? { por: texto(k.anulado_por), en: texto(k.anulado_en), motivo: texto(k.motivo_anulacion) } : null,
    // El cobro (lado cliente) cancela facturas de venta; el pago (lado proveedor), facturas de compra.
    ventas: lados.filter((f) => f.sentido === "cobro").map(linea), compras: lados.filter((f) => f.sentido === "pago").map(linea) };
}

const SQL_OBSERVACIONES = `
SELECT o.id, o.documento_id, o.pago_id, o.texto, o.visible_cliente, o.version,
  o.creado_por, o.creado_en, o.modificado_por, o.modificado_en
FROM optima_operativo.cc_observaciones o
WHERE o.cuenta_id = $1 AND o.estado = 'vigente'
ORDER BY o.creado_en, o.id`;

const SQL_PAGO = `
SELECT p.id, p.cuenta_id, p.sentido, p.numero, p.fecha, round(p.total * 100)::bigint AS total, p.estado, p.observacion,
  p.origen, p.creado_por, p.creado_en, p.anulado_por, p.anulado_en, p.motivo_anulacion,
  t.nombre, t.cuit, c.rol
FROM optima_operativo.cc_pagos p
JOIN optima_operativo.cc_cuentas c ON c.id = p.cuenta_id
JOIN optima_operativo.cc_terceros t ON t.id = c.tercero_id
WHERE p.id = $1 AND ($2::boolean OR c.rol <> 'socio')`;

const SQL_PAGO_MEDIOS = `
SELECT m.medio, round(m.importe * 100)::bigint AS importe, m.sucursal, m.referencia, m.detalle,
  coalesce(e.fecha_pago, ch.fecha_cobro) AS fecha_pago, e.estado_manual
FROM optima_operativo.cc_pago_medios m
LEFT JOIN optima_operativo.cc_echeqs e ON e.pago_medio_id = m.id
LEFT JOIN optima_operativo.cc_cheques_recibidos ch ON ch.pago_medio_id = m.id
WHERE m.pago_id = $1 ORDER BY m.id`;

/** Echeqs que emitimos (pagos confirmados), con fecha de cobro entre $1 y $2. Los anulados/rechazados no se pagan. */
const SQL_ECHEQS_A_PAGAR = `
SELECT e.id, e.fecha_pago, e.numero, e.banco, round(e.importe * 100)::bigint AS importe, e.estado_manual,
  p.id AS pago_id, p.numero AS pago_numero, p.origen, p.cuenta_id, t.nombre, t.cuit
FROM optima_operativo.cc_echeqs e
JOIN optima_operativo.cc_pago_medios m ON m.id = e.pago_medio_id
JOIN optima_operativo.cc_pagos p ON p.id = m.pago_id
JOIN optima_operativo.cc_cuentas c ON c.id = p.cuenta_id
JOIN optima_operativo.cc_terceros t ON t.id = c.tercero_id
WHERE p.sentido = 'pago' AND p.estado = 'confirmado'
  AND (e.estado_manual IS NULL OR e.estado_manual = 'aceptado')
  AND e.fecha_pago BETWEEN $1::date AND $2::date
  AND ($3::boolean OR c.rol <> 'socio')
ORDER BY e.fecha_pago, t.nombre, e.numero`;

export type EcheqAPagar = { id: string; fechaPago: string; numero: string; banco: string | null; importe: number; aceptado: boolean;
  pagoId: string; pagoNumero: number | null; importado: boolean; cuentaId: string; nombre: string; cuit: string | null };
export function armarEcheqs(filas: readonly Record<string, unknown>[]): { echeqs: EcheqAPagar[]; dias: Array<{ fecha: string; total: number; cantidad: number }>; total: number } {
  const echeqs = filas.map((f) => ({ id: String(f.id), fechaPago: fecha(f.fecha_pago) ?? "", numero: String(f.numero), banco: texto(f.banco),
    importe: Number(f.importe), aceptado: f.estado_manual === "aceptado", pagoId: String(f.pago_id),
    pagoNumero: f.pago_numero == null ? null : Number(f.pago_numero), importado: f.origen !== "optima",
    cuentaId: String(f.cuenta_id), nombre: String(f.nombre), cuit: texto(f.cuit) }));
  const porDia = new Map<string, { fecha: string; total: number; cantidad: number }>();
  for (const e of echeqs) {
    const d = porDia.get(e.fechaPago) ?? { fecha: e.fechaPago, total: 0, cantidad: 0 };
    d.total += e.importe; d.cantidad += 1; porDia.set(e.fechaPago, d);
  }
  return { echeqs, dias: [...porDia.values()], total: echeqs.reduce((s, e) => s + e.importe, 0) };
}
const FECHA_ISO = /^\d{4}-\d{2}-\d{2}$/;
/** Rango pedido: fechas reales, desde <= hasta, como mucho 93 días. */
export function rangoValido(desde: unknown, hasta: unknown): { desde: string; hasta: string } | null {
  if (typeof desde !== "string" || typeof hasta !== "string" || !FECHA_ISO.test(desde) || !FECHA_ISO.test(hasta)) return null;
  const a = Date.parse(`${desde}T00:00:00Z`), b = Date.parse(`${hasta}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b) || new Date(a).toISOString().slice(0, 10) !== desde || new Date(b).toISOString().slice(0, 10) !== hasta) return null;
  return a <= b && b - a <= 93 * 86_400_000 ? { desde, hasta } : null;
}

const SQL_PAGO_APLICACIONES = `
SELECT d.tipo, d.numero, d.fecha, round(a.importe * 100)::bigint AS importe, a.estado
FROM optima_operativo.cc_aplicaciones a JOIN optima_operativo.cc_documentos d ON d.id = a.documento_id
WHERE a.pago_id = $1 ORDER BY d.fecha, d.id`;

/** Saldo de la cuenta con todos los movimientos confirmados hasta ese pago inclusive (mismo orden que la ficha). */
const SQL_SALDO_HASTA = `
WITH ref AS (SELECT fecha, creado_en, id FROM optima_operativo.cc_pagos WHERE id = $2),
movs AS (
  SELECT d.fecha, d.creado_en, d.id, d.efecto * round(d.importe * 100)::bigint AS v
  FROM optima_operativo.cc_documentos d WHERE d.cuenta_id = $1 AND d.estado = 'confirmado'
  UNION ALL
  SELECT p.fecha, p.creado_en, p.id, p.efecto * round(p.total * 100)::bigint
  FROM optima_operativo.cc_pagos p WHERE p.cuenta_id = $1 AND p.estado = 'confirmado')
SELECT coalesce(sum(v), 0)::bigint AS saldo FROM movs, ref
WHERE (movs.fecha, movs.creado_en, movs.id::text) <= (ref.fecha, ref.creado_en, ref.id::text)`;

export type PagoDetalle = {
  id: string; cuentaId: string; cuenta: string; cuit: string | null; rol: string; sentido: "cobro" | "pago"; numero: number | null;
  fecha: string; total: number; estado: string; observacion: string | null; importado: boolean; creadoPor: string;
  anulado: { por: string | null; en: string | null; motivo: string | null } | null; saldoResultante: number;
  medios: Array<{ medio: string; importe: number; sucursal: string | null; referencia: string | null; detalle: string | null;
    fechaPago: string | null; estadoEcheq: string | null }>;
  aplicaciones: Array<{ tipo: string; numero: string | null; fecha: string; importe: number; vigente: boolean }>;
};
export function armarPago(p: Record<string, unknown>, medios: readonly Record<string, unknown>[],
  apls: readonly Record<string, unknown>[], saldo: Record<string, unknown> | undefined): PagoDetalle {
  return {
    id: String(p.id), cuentaId: String(p.cuenta_id), cuenta: String(p.nombre), cuit: texto(p.cuit), rol: String(p.rol),
    sentido: p.sentido === "pago" ? "pago" : "cobro", numero: p.numero == null ? null : Number(p.numero),
    fecha: fecha(p.fecha) ?? "", total: entero(p.total), estado: String(p.estado), observacion: texto(p.observacion),
    importado: p.origen === "importado", creadoPor: String(p.creado_por),
    anulado: p.estado === "anulado" ? { por: texto(p.anulado_por), en: texto(p.anulado_en), motivo: texto(p.motivo_anulacion) } : null,
    saldoResultante: entero(saldo?.saldo ?? 0),
    medios: medios.map((m) => ({ medio: String(m.medio), importe: entero(m.importe), sucursal: texto(m.sucursal),
      referencia: texto(m.referencia), detalle: texto(m.detalle), fechaPago: fecha(m.fecha_pago), estadoEcheq: texto(m.estado_manual) })),
    aplicaciones: apls.map((a) => ({ tipo: String(a.tipo), numero: texto(a.numero), fecha: fecha(a.fecha) ?? "",
      importe: entero(a.importe), vigente: a.estado === "vigente" })),
  };
}

const SQL_APLICACIONES = `
SELECT a.documento_id, coalesce(a.pago_id, a.nota_credito_id) AS origen_id,
  round(a.importe * 100)::bigint AS importe
FROM optima_operativo.cc_aplicaciones a WHERE a.cuenta_id = $1 AND a.estado = 'vigente'`;

// ---------------------------------------------------------------- armado (funciones puras)
/** Detalle completo de un recibo u orden de pago (medios, comprobantes, saldo y firma verificada). */
export async function leerPagoDetalle(c: ConexionPgNode183, id: string, verSocios: boolean) {
  const pago = (await c.query(SQL_PAGO, [id, verSocios])).rows[0];
  if (!pago) return null;
  const medios = (await c.query(SQL_PAGO_MEDIOS, [id])).rows;
  const apls = (await c.query(SQL_PAGO_APLICACIONES, [id])).rows;
  const saldo = (await c.query(SQL_SALDO_HASTA, [String(pago.cuenta_id), id])).rows[0];
  const firma = await leerFirmaVerificada(c, id);
  return { ...armarPago(pago, medios, apls, saldo), firma };
}

/** Ficha de una cuenta: movimientos con saldo acumulado, anulados y la cuenta para compensar. */
export async function leerFichaCuenta(c: ConexionPgNode183, id: string, verSocios: boolean) {
  const cuenta = (await c.query(SQL_CUENTA, [id, verSocios])).rows[0];
  if (!cuenta) return null;
  const movs = (await c.query(SQL_MOVIMIENTOS, [id])).rows;
  const apls = (await c.query(SQL_APLICACIONES, [id])).rows;
  const obs = (await c.query(SQL_OBSERVACIONES, [id])).rows;
  const anulados = (await c.query(SQL_ANULADOS, [id])).rows;
  const contraparte = (await c.query(SQL_CONTRAPARTE, [id])).rows[0] ?? null;
  const movimientos = armarMovimientos(movs, apls, String(cuenta.rol) === "socio", obs);
  const saldo = movimientos.length ? movimientos[movimientos.length - 1].saldo : 0;
  return {
    cuenta: { id: String(cuenta.id), nombre: String(cuenta.nombre), cuit: texto(cuenta.cuit),
      rol: String(cuenta.rol), compensable: cuenta.compensable === true },
    aRevisar: motivoRevision(String(cuenta.rol), saldo), saldo,
    movimientos, anulados: armarAnulados(anulados, obs),
    contraparte: contraparte ? { id: String(contraparte.id), rol: String(contraparte.rol) } : null,
  };
}

export type CuentaListada = {
  id: string; nombre: string; cuit: string | null; rol: string; compensable: boolean; terceroId: string;
  saldo: number; pendientes: number; importePendiente: number; masViejo: string | null; sinAplicar: number;
  /** Pendiente de comprobantes ya vencidos (con signo: + nos deben, − debemos). */
  vencido: number;
  /** "pago_sin_factura" | "cobro_sin_factura" | null: saldo al revés de lo esperable para el rol. */
  aRevisar: "pago_sin_factura" | "cobro_sin_factura" | null;
};

/** Un proveedor "a favor nuestro" o un cliente "a favor suyo" casi siempre significa
 *  un pago/cobro sin su factura vinculada: no es una deuda real, es algo a revisar. */
export function motivoRevision(rol: string, saldo: number): CuentaListada["aRevisar"] {
  if (rol === "proveedor" && saldo > 0) return "pago_sin_factura";
  if (rol === "cliente" && saldo < 0) return "cobro_sin_factura";
  return null;
}

export function armarCuentas(filas: readonly Record<string, unknown>[]): CuentaListada[] {
  return filas.map((f) => ({
    id: String(f.id), nombre: String(f.nombre), cuit: texto(f.cuit), rol: String(f.rol),
    compensable: f.compensable === true, terceroId: String(f.tercero_id),
    saldo: entero(f.saldo), pendientes: entero(f.pendientes), importePendiente: entero(f.importe_pendiente),
    masViejo: fecha(f.mas_viejo), sinAplicar: entero(f.sin_aplicar), vencido: entero(f.vencido),
    aRevisar: motivoRevision(String(f.rol), entero(f.saldo)),
  }));
}

/** Totales: lo que te deben (saldos positivos) y lo que debés (negativos), sin socios.
 *  Las cuentas "a revisar" (pagos/cobros sin factura) van aparte: no son deudas reales. */
export function totalizar(cuentas: readonly CuentaListada[]) {
  let teDeben = 0, debes = 0, aRevisar = 0, cuentasARevisar = 0, vencidoACobrar = 0, vencidoAPagar = 0, cuentasVencidas = 0;
  for (const c of cuentas) {
    if (c.rol === "socio") continue;
    if (c.vencido) { cuentasVencidas++; if (c.vencido > 0) vencidoACobrar += c.vencido; else vencidoAPagar -= c.vencido; }
    if (c.aRevisar) { aRevisar += Math.abs(c.saldo); cuentasARevisar++; continue; }
    if (c.saldo > 0) teDeben += c.saldo; else debes -= c.saldo;
  }
  return { teDeben, debes, aRevisar, cuentasARevisar, vencidoACobrar, vencidoAPagar, cuentasVencidas };
}

export type MovimientoFicha = {
  clase: "documento" | "pago"; id: string; tipo: string; numero: string | null; fecha: string;
  efecto: number; importe: number; debe: number; haber: number; saldo: number;
  sucursal: string | null; observacion: string | null; enEspera: boolean; motivoEspera: string | null;
  importado: boolean; medios: string | null; aplicado: number; pendiente: number;
  aplicaciones: Array<{ id: string; importe: number }>;
  observaciones: ObservacionPublica[];
  firmado: boolean;
  compensacion: { id: string; numero: number } | null;
  vencimiento: string | null;
  conFoto: boolean;
};
const compensacionDe = (f: Record<string, unknown>) =>
  f.compensacion_id ? { id: String(f.compensacion_id), numero: Number(f.comp_numero) } : null;

/** Ordena por fecha, calcula el saldo acumulado y enlaza cada aplicación con su contraparte. */
export function armarMovimientos(
  filas: readonly Record<string, unknown>[], aplicaciones: readonly Record<string, unknown>[],
  esSocio = false,
  observaciones: readonly Record<string, unknown>[] = [],
): MovimientoFicha[] {
  const obsPorMovimiento = new Map<string, ObservacionPublica[]>();
  for (const f of observaciones) {
    const o = armarObservacion(f);
    (obsPorMovimiento.get(o.movimiento) ?? obsPorMovimiento.set(o.movimiento, []).get(o.movimiento)!).push(o);
  }
  const porDoc = new Map<string, Array<{ id: string; importe: number }>>();
  const porOrigen = new Map<string, Array<{ id: string; importe: number }>>();
  for (const a of aplicaciones) {
    const doc = String(a.documento_id), origen = String(a.origen_id), importe = entero(a.importe);
    (porDoc.get(doc) ?? porDoc.set(doc, []).get(doc)!).push({ id: origen, importe });
    (porOrigen.get(origen) ?? porOrigen.set(origen, []).get(origen)!).push({ id: doc, importe });
  }
  let saldo = 0;
  return filas.map((f) => {
    const id = String(f.id), efecto = entero(f.efecto), importe = entero(f.importe), aplicado = entero(f.aplicado);
    saldo += efecto * importe;
    const clase = f.clase === "pago" ? "pago" : "documento";
    const tipo = String(f.tipo);
    const esDeuda = clase === "documento" && TIPOS_DEUDA.includes(tipo);
    return {
      clase, id, tipo, numero: texto(f.numero), fecha: fecha(f.fecha) ?? "", efecto, importe,
      debe: efecto > 0 ? importe : 0, haber: efecto < 0 ? importe : 0, saldo,
      sucursal: texto(f.sucursal), observacion: texto(f.observacion),
      enEspera: f.en_espera === true, motivoEspera: texto(f.motivo_espera), importado: f.origen === "importado",
      medios: texto(f.medios), aplicado,
      // Pendiente: en una deuda, lo que falta cancelar; en un pago o nota de crédito, lo que sobra sin aplicar.
      pendiente: !esSocio && (esDeuda || clase === "pago" || tipo === "nota_credito")
        ? Math.max(importe - aplicado, 0) : 0,
      aplicaciones: (clase === "documento" && tipo !== "nota_credito" ? porDoc.get(id) : porOrigen.get(id)) ?? [],
      observaciones: obsPorMovimiento.get(id) ?? [],
      firmado: f.firmado === true,
      compensacion: compensacionDe(f),
      vencimiento: fecha(f.vencimiento),
      conFoto: f.con_foto === true,
    };
  });
}

// ---------------------------------------------------------------- consulta
async function enTransaccionLectura<T>(pool: PoolPgNode183, empresa: string,
  trabajo: (c: ConexionPgNode183) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN READ ONLY");
    await c.query("SELECT set_config('optima.empresa_id', $1, true)", [empresa]);
    const r = await trabajo(c);
    await c.query("COMMIT");
    return r;
  } catch (e) {
    try { await c.query("ROLLBACK"); } catch { /* la conexión se descarta igual */ }
    throw e;
  } finally {
    c.release();
  }
}

export async function manejarCuentasCorrientes(req: VercelRequest, res: VercelResponse, deps: DependenciasCC) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") return res.status(405).json({ ok: false, error: "Método no permitido" });

  const autorizado = await deps.autorizar(req, res);
  if (!autorizado) return;   // el guard ya respondió 401/403

  const empresa = autorizado.contexto.empresa.idEstable;
  if (!esIdEmpresaEstable(empresa)) {
    return res.status(403).json({ ok: false, error: "La empresa no tiene identificador estable" });
  }
  if (!deps.pool.configurado()) {
    return res.status(503).json({ ok: false, codigo: "CC_NO_CONFIGURADO",
      error: "Cuentas corrientes todavía no está habilitado en este entorno." });
  }
  const verSocios = autorizado.contexto.permisos.includes("cuentasCorrientes.verSocios");
  const puedeExportar = autorizado.contexto.permisos.includes("cuentasCorrientes.exportar");
  const puedeCargar = autorizado.contexto.permisos.includes("cuentasCorrientes.cargar");
  const puedeAnular = autorizado.contexto.permisos.includes("cuentasCorrientes.anular");
  const vista = typeof req.query.vista === "string" ? req.query.vista : "";

  try {
    if (vista === "cc-cuentas") {
      const filas = await enTransaccionLectura(deps.pool, empresa,
        async (c) => (await c.query(SQL_CUENTAS, [verSocios, TIPOS_DEUDA])).rows);
      const cuentas = armarCuentas(filas);
      return res.status(200).json({ ok: true, cuentas, totales: totalizar(cuentas), permisos: { verSocios, puedeExportar, puedeCargar, puedeAnular } });
    }
    if (vista === "cc-ficha") {
      const id = typeof req.query.cuenta === "string" ? req.query.cuenta.toLowerCase() : "";
      if (!UUID.test(id)) return res.status(400).json({ ok: false, error: "Cuenta inválida" });
      const ficha = await enTransaccionLectura(deps.pool, empresa, (c) => leerFichaCuenta(c, id, verSocios));
      if (!ficha) return res.status(404).json({ ok: false, error: "No se encontró la cuenta" });
      return res.status(200).json({ ok: true, ...ficha, permisos: { verSocios, puedeExportar, puedeCargar, puedeAnular },
        sucursales: [...(autorizado.sucursales ?? [])] });
    }
    if (vista === "cc-compensacion") {
      const id = typeof req.query.id === "string" ? req.query.id.toLowerCase() : "";
      if (!UUID.test(id)) return res.status(400).json({ ok: false, error: "Compensación inválida" });
      const r = await enTransaccionLectura(deps.pool, empresa, async (c) => {
        const k = (await c.query(SQL_COMPENSACION, [id])).rows[0];
        return k ? { k, lados: (await c.query(SQL_COMPENSACION_LADOS, [id])).rows } : null;
      });
      if (!r) return res.status(404).json({ ok: false, error: "No se encontró la compensación" });
      return res.status(200).json({ ok: true, compensacion: armarCompensacion(r.k, r.lados) });
    }
    if (vista === "cc-documento-imagen") {
      const id = typeof req.query.id === "string" ? req.query.id.toLowerCase() : "";
      if (!UUID.test(id)) return res.status(400).json({ ok: false, error: "Comprobante inválido" });
      const f = await enTransaccionLectura(deps.pool, empresa, async (c) => (await c.query(`SELECT i.mime,
          replace(encode(i.imagen, 'base64'), E'\n', '') AS imagen
        FROM optima_operativo.cc_documento_imagenes i JOIN optima_operativo.cc_documentos d ON d.id = i.documento_id
        JOIN optima_operativo.cc_cuentas cu ON cu.id = d.cuenta_id WHERE i.documento_id = $1 AND ($2::boolean OR cu.rol <> 'socio')`,
      [id, verSocios])).rows[0]);
      if (!f) return res.status(404).json({ ok: false, error: "Ese comprobante no tiene foto" });
      return res.status(200).json({ ok: true, mime: String(f.mime), imagen: String(f.imagen) });
    }
    if (vista === "cc-cheques") {
      const filas = await enTransaccionLectura(deps.pool, empresa, async (c) => (await c.query(SQL_CHEQUES)).rows);
      return res.status(200).json({ ok: true, hoy: hoyArgentina(), ...armarCheques(filas, hoyArgentina()), puedeCargar });
    }
    if (vista === "cc-echeqs") {
      const rango = rangoValido(req.query.desde, req.query.hasta);
      if (!rango) return res.status(400).json({ ok: false, error: "Revisá las fechas (como mucho 3 meses)." });
      const filas = await enTransaccionLectura(deps.pool, empresa,
        async (c) => (await c.query(SQL_ECHEQS_A_PAGAR, [rango.desde, rango.hasta, verSocios])).rows);
      return res.status(200).json({ ok: true, ...rango, ...armarEcheqs(filas) });
    }
    if (vista === "cc-pago") {
      const id = typeof req.query.pago === "string" ? req.query.pago.toLowerCase() : "";
      if (!UUID.test(id)) return res.status(400).json({ ok: false, error: "Pago inválido" });
      const pago = await enTransaccionLectura(deps.pool, empresa, (c) => leerPagoDetalle(c, id, verSocios));
      if (!pago) return res.status(404).json({ ok: false, error: "No se encontró el pago" });
      return res.status(200).json({ ok: true, pago });
    }
    return res.status(400).json({ ok: false, error: "Vista no válida" });
  } catch (error) {
    console.error("Error en cuentas corrientes:", error instanceof Error ? error.message : error);
    return res.status(500).json({ ok: false, error: "No se pudieron leer las cuentas corrientes" });
  }
}
