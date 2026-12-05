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
import { armarObservacion, type ObservacionPublica } from "./observaciones.js";

type Autorizado = { contexto: { permisos: readonly string[]; empresa: { idEstable?: string } } } | null;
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
  SELECT d.cuenta_id, d.tipo, d.efecto, d.fecha, round(d.importe * 100)::bigint AS imp,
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
  d.creado_en
FROM optima_operativo.cc_documentos d WHERE d.cuenta_id = $1 AND d.estado = 'confirmado'
UNION ALL
SELECT 'pago', p.id, p.sentido, p.numero::text, p.fecha, p.efecto, round(p.total * 100)::bigint,
  (SELECT string_agg(DISTINCT m.sucursal, ', ' ORDER BY m.sucursal) FROM optima_operativo.cc_pago_medios m WHERE m.pago_id = p.id),
  p.observacion, false, NULL, p.origen,
  (SELECT string_agg(DISTINCT m.medio, ', ' ORDER BY m.medio) FROM optima_operativo.cc_pago_medios m WHERE m.pago_id = p.id),
  coalesce((SELECT round(sum(a.importe) * 100) FROM optima_operativo.cc_aplicaciones a
            WHERE a.pago_id = p.id AND a.estado = 'vigente'), 0)::bigint,
  p.creado_en
FROM optima_operativo.cc_pagos p WHERE p.cuenta_id = $1 AND p.estado = 'confirmado'
ORDER BY fecha, creado_en, id`;

const SQL_OBSERVACIONES = `
SELECT o.id, o.documento_id, o.pago_id, o.texto, o.visible_cliente, o.version,
  o.creado_por, o.creado_en, o.modificado_por, o.modificado_en
FROM optima_operativo.cc_observaciones o
WHERE o.cuenta_id = $1 AND o.estado = 'vigente'
ORDER BY o.creado_en, o.id`;

const SQL_APLICACIONES = `
SELECT a.documento_id, coalesce(a.pago_id, a.nota_credito_id) AS origen_id,
  round(a.importe * 100)::bigint AS importe
FROM optima_operativo.cc_aplicaciones a WHERE a.cuenta_id = $1 AND a.estado = 'vigente'`;

// ---------------------------------------------------------------- armado (funciones puras)
export type CuentaListada = {
  id: string; nombre: string; cuit: string | null; rol: string; compensable: boolean; terceroId: string;
  saldo: number; pendientes: number; importePendiente: number; masViejo: string | null; sinAplicar: number;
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
    masViejo: fecha(f.mas_viejo), sinAplicar: entero(f.sin_aplicar),
    aRevisar: motivoRevision(String(f.rol), entero(f.saldo)),
  }));
}

/** Totales: lo que te deben (saldos positivos) y lo que debés (negativos), sin socios.
 *  Las cuentas "a revisar" (pagos/cobros sin factura) van aparte: no son deudas reales. */
export function totalizar(cuentas: readonly CuentaListada[]) {
  let teDeben = 0, debes = 0, aRevisar = 0, cuentasARevisar = 0;
  for (const c of cuentas) {
    if (c.rol === "socio") continue;
    if (c.aRevisar) { aRevisar += Math.abs(c.saldo); cuentasARevisar++; continue; }
    if (c.saldo > 0) teDeben += c.saldo; else debes -= c.saldo;
  }
  return { teDeben, debes, aRevisar, cuentasARevisar };
}

export type MovimientoFicha = {
  clase: "documento" | "pago"; id: string; tipo: string; numero: string | null; fecha: string;
  efecto: number; importe: number; debe: number; haber: number; saldo: number;
  sucursal: string | null; observacion: string | null; enEspera: boolean; motivoEspera: string | null;
  importado: boolean; medios: string | null; aplicado: number; pendiente: number;
  aplicaciones: Array<{ id: string; importe: number }>;
  observaciones: ObservacionPublica[];
};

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
  const vista = typeof req.query.vista === "string" ? req.query.vista : "";

  try {
    if (vista === "cc-cuentas") {
      const filas = await enTransaccionLectura(deps.pool, empresa,
        async (c) => (await c.query(SQL_CUENTAS, [verSocios, TIPOS_DEUDA])).rows);
      const cuentas = armarCuentas(filas);
      return res.status(200).json({ ok: true, cuentas, totales: totalizar(cuentas), permisos: { verSocios, puedeExportar, puedeCargar } });
    }
    if (vista === "cc-ficha") {
      const id = typeof req.query.cuenta === "string" ? req.query.cuenta.toLowerCase() : "";
      if (!UUID.test(id)) return res.status(400).json({ ok: false, error: "Cuenta inválida" });
      const r = await enTransaccionLectura(deps.pool, empresa, async (c) => {
        const cuenta = (await c.query(SQL_CUENTA, [id, verSocios])).rows[0];
        if (!cuenta) return null;
        const movs = (await c.query(SQL_MOVIMIENTOS, [id])).rows;
        const apls = (await c.query(SQL_APLICACIONES, [id])).rows;
        const obs = (await c.query(SQL_OBSERVACIONES, [id])).rows;
        return { cuenta, movs, apls, obs };
      });
      if (!r) return res.status(404).json({ ok: false, error: "No se encontró la cuenta" });
      const movimientos = armarMovimientos(r.movs, r.apls, String(r.cuenta.rol) === "socio", r.obs);
      return res.status(200).json({
        ok: true,
        cuenta: { id: String(r.cuenta.id), nombre: String(r.cuenta.nombre), cuit: texto(r.cuenta.cuit),
          rol: String(r.cuenta.rol), compensable: r.cuenta.compensable === true },
        aRevisar: motivoRevision(String(r.cuenta.rol), movimientos.length ? movimientos[movimientos.length - 1].saldo : 0),
        saldo: movimientos.length ? movimientos[movimientos.length - 1].saldo : 0,
        movimientos, permisos: { verSocios, puedeExportar, puedeCargar },
      });
    }
    return res.status(400).json({ ok: false, error: "Vista no válida" });
  } catch (error) {
    console.error("Error en cuentas corrientes:", error instanceof Error ? error.message : error);
    return res.status(500).json({ ok: false, error: "No se pudieron leer las cuentas corrientes" });
  }
}
