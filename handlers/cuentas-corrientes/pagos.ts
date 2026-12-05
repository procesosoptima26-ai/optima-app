/** OPTIMA · Cuentas Corrientes — registrar cobros y pagos, aplicar saldos y anular.
 * POST /api/cuentas-corrientes?vista=cc-pago   (cuerpo JSON; importes SIEMPRE en centavos enteros)
 *   { accion: "registrar", cuenta, sentido: "cobro"|"pago", fecha: "AAAA-MM-DD", medios: [...],
 *     aplicaciones: [{ documento, importe }], observacion: string|null }
 *   { accion: "aplicar", pago, aplicaciones: [{ documento, importe }] }   // saldo sin aplicar de un pago existente
 *   { accion: "anular", pago, motivo }                                     // requiere permiso ANULAR
 * Medios:
 *   { medio: "efectivo", importe, sucursal }                 sucursal = una de las del usuario
 *   { medio: "transferencia", importe, operacion|null }      número de operación si lo hay
 *   { medio: "cheque"|"echeq", importe, numero, banco, librador }           en COBROS
 *   { medio: "cheque", importe, numero, banco }                             en PAGOS
 *   { medio: "echeq", importe, numero, banco, fechaPago }                   en PAGOS (echeq emitido)
 *   { medio: "tarjeta", importe }
 *   { medio: "especie", importe, detalle }                   qué se entregó (ej. leña)
 * Seguridad y reglas (además de las reglas de la base, migración 0011):
 *   - Guard central: CUENTAS_CORRIENTES + cuentasCorrientes.cargar (anular: cuentasCorrientes.anular).
 *   - Solo JSON; empresa de la sesión; transacción con optima.empresa_id (seguridad por fila).
 *   - Un candado por cuenta (pg_advisory_xact_lock): dos cargas simultáneas sobre la misma cuenta
 *     se hacen una después de la otra, nunca mezcladas.
 *   - Los documentos a aplicar tienen que ser de la cuenta, confirmados, del sentido opuesto,
 *     y con saldo pendiente suficiente. Lo que sobra queda como saldo a favor.
 *   - Cuentas de socio: requieren verSocios y no se aplican (se compensan).
 *   - Número automático por empresa y sentido: recibo (cobro) u orden de pago (pago).
 *   - Todo queda en la auditoría.
 */
import type { VercelRequest, VercelResponse } from "@vercel/node";
import type { ConexionPgNode183, PoolPgNode183 } from "../../core/adaptador-pg-node-12c183.js";
import { esIdEmpresaEstable } from "../../lib/empresa-estable.js";

type Autorizado = {
  usuarioId: string;
  usuario?: string;
  sucursales?: readonly string[];
  contexto: { permisos: readonly string[]; empresa: { idEstable?: string } };
} | null;
export type DependenciasPago = Readonly<{
  autorizarCarga: (req: VercelRequest, res: VercelResponse) => Promise<Autorizado>;
  autorizarAnulacion: (req: VercelRequest, res: VercelResponse) => Promise<Autorizado>;
  pool: PoolPgNode183 & { configurado(): boolean };
  hoy?: () => string;
}>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const FECHA = /^\d{4}-\d{2}-\d{2}$/;
const MAX_CENTAVOS = 99_999_999_999_99;     // numeric(14,2)
const MAX_MEDIOS = 20, MAX_APLICACIONES = 200;

export type MedioPedido =
  | { medio: "efectivo"; importe: number; sucursal: string }
  | { medio: "transferencia"; importe: number; operacion: string | null }
  | { medio: "cheque" | "echeq"; importe: number; numero: string; banco: string; librador: string | null; fechaPago: string | null }
  | { medio: "tarjeta"; importe: number }
  | { medio: "especie"; importe: number; detalle: string }
  /** Cheque o echeq de la cartera (recibido de un cliente) que se entrega a un proveedor: endoso. */
  | { medio: "cartera"; importe: number; cheque: string };
export type AplicacionPedido = { documento: string; importe: number };
export type PedidoPago =
  | { accion: "registrar"; cuenta: string; sentido: "cobro" | "pago"; fecha: string; medios: MedioPedido[];
      aplicaciones: AplicacionPedido[]; observacion: string | null }
  | { accion: "aplicar"; pago: string; aplicaciones: AplicacionPedido[] }
  | { accion: "anular"; pago: string; motivo: string };

const esObjeto = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const claves = (o: Record<string, unknown>, obligatorias: string[], opcionales: string[] = []) =>
  obligatorias.every((k) => k in o) && Object.keys(o).every((k) => obligatorias.includes(k) || opcionales.includes(k));
const centavos = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0 && v <= MAX_CENTAVOS;
const textoCorto = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const t = v.trim().replace(/\s+/g, " ");
  return t.length >= 1 && t.length <= max ? t : null;
};
export function fechaValida(f: unknown): f is string {
  if (typeof f !== "string" || !FECHA.test(f)) return false;
  const d = new Date(`${f}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === f && f >= "2020-01-01";
}
/** Fecha de hoy en Argentina (el servidor corre en UTC). */
export function hoyArgentina(ahora = new Date()): string {
  return new Date(ahora.getTime() - 3 * 3600_000).toISOString().slice(0, 10);
}

function leerMedio(m: unknown, sentido: "cobro" | "pago"): MedioPedido | null {
  if (!esObjeto(m) || !centavos(m.importe)) return null;
  switch (m.medio) {
    case "efectivo": {
      const sucursal = textoCorto(m.sucursal, 80);
      return claves(m, ["medio", "importe", "sucursal"]) && sucursal ? { medio: "efectivo", importe: m.importe, sucursal } : null;
    }
    case "transferencia": {
      if (!claves(m, ["medio", "importe"], ["operacion"])) return null;
      const operacion = m.operacion == null || m.operacion === "" ? null : textoCorto(m.operacion, 60);
      if (m.operacion != null && m.operacion !== "" && !operacion) return null;
      return { medio: "transferencia", importe: m.importe, operacion };
    }
    case "cheque":
    case "echeq": {
      const numero = textoCorto(m.numero, 40), banco = textoCorto(m.banco, 80);
      if (!numero || !banco) return null;
      if (sentido === "cobro") {
        // Entra a la cartera: hace falta la fecha en que se puede cobrar.
        const librador = textoCorto(m.librador, 120);
        return claves(m, ["medio", "importe", "numero", "banco", "librador", "fechaPago"]) && librador && fechaValida(m.fechaPago)
          ? { medio: m.medio, importe: m.importe, numero, banco, librador, fechaPago: m.fechaPago } : null;
      }
      if (m.medio === "cheque") {
        return claves(m, ["medio", "importe", "numero", "banco"]) ? { medio: "cheque", importe: m.importe, numero, banco, librador: null, fechaPago: null } : null;
      }
      return claves(m, ["medio", "importe", "numero", "banco", "fechaPago"]) && fechaValida(m.fechaPago)
        ? { medio: "echeq", importe: m.importe, numero, banco, librador: null, fechaPago: m.fechaPago } : null;
    }
    case "tarjeta":
      return claves(m, ["medio", "importe"]) ? { medio: "tarjeta", importe: m.importe } : null;
    case "cartera":
      return sentido === "pago" && claves(m, ["medio", "importe", "cheque"]) && typeof m.cheque === "string" && UUID.test(m.cheque)
        ? { medio: "cartera", importe: m.importe, cheque: m.cheque } : null;
    case "especie": {
      const detalle = textoCorto(m.detalle, 200);
      return claves(m, ["medio", "importe", "detalle"]) && detalle ? { medio: "especie", importe: m.importe, detalle } : null;
    }
    default:
      return null;
  }
}

function leerAplicaciones(v: unknown): AplicacionPedido[] | null {
  if (!Array.isArray(v) || v.length > MAX_APLICACIONES) return null;
  const vistos = new Set<string>();
  const out: AplicacionPedido[] = [];
  for (const a of v) {
    if (!esObjeto(a) || !claves(a, ["documento", "importe"]) || typeof a.documento !== "string" ||
      !UUID.test(a.documento) || !centavos(a.importe) || vistos.has(a.documento)) return null;
    vistos.add(a.documento);
    out.push({ documento: a.documento, importe: a.importe });
  }
  return out;
}

/** Valida el cuerpo completo. Cualquier dato de más, de menos o con formato raro → null. */
export function leerPedidoPago(cuerpo: unknown): PedidoPago | null {
  if (!esObjeto(cuerpo)) return null;
  const c = cuerpo;
  if (c.accion === "registrar") {
    if (!claves(c, ["accion", "cuenta", "sentido", "fecha", "medios", "aplicaciones"], ["observacion"])) return null;
    if (typeof c.cuenta !== "string" || !UUID.test(c.cuenta) || (c.sentido !== "cobro" && c.sentido !== "pago") ||
      !fechaValida(c.fecha) || !Array.isArray(c.medios) || c.medios.length < 1 || c.medios.length > MAX_MEDIOS) return null;
    const sentido = c.sentido;
    const medios = c.medios.map((m) => leerMedio(m, sentido));
    if (medios.some((m) => m === null)) return null;
    const aplicaciones = leerAplicaciones(c.aplicaciones);
    if (!aplicaciones) return null;
    const observacion = c.observacion == null || c.observacion === "" ? null : textoCorto(c.observacion, 500);
    if (c.observacion != null && c.observacion !== "" && !observacion) return null;
    const total = (medios as MedioPedido[]).reduce((s, m) => s + m.importe, 0);
    const aplicado = aplicaciones.reduce((s, a) => s + a.importe, 0);
    if (total > MAX_CENTAVOS || aplicado > total) return null;
    return { accion: "registrar", cuenta: c.cuenta, sentido, fecha: c.fecha as string, medios: medios as MedioPedido[], aplicaciones, observacion };
  }
  if (c.accion === "aplicar") {
    if (!claves(c, ["accion", "pago", "aplicaciones"]) || typeof c.pago !== "string" || !UUID.test(c.pago)) return null;
    const aplicaciones = leerAplicaciones(c.aplicaciones);
    return aplicaciones && aplicaciones.length ? { accion: "aplicar", pago: c.pago, aplicaciones } : null;
  }
  if (c.accion === "anular") {
    const motivo = textoCorto(c.motivo, 300);
    if (!claves(c, ["accion", "pago", "motivo"]) || typeof c.pago !== "string" || !UUID.test(c.pago) || !motivo || motivo.length < 5) return null;
    return { accion: "anular", pago: c.pago, motivo };
  }
  return null;
}

export type PendienteAplicable = { id: string; fecha: string; pendiente: number };
/** Propuesta: aplicar el monto a los documentos más viejos primero (FIFO). */
export function proponerAplicacion(monto: number, pendientes: readonly PendienteAplicable[]): AplicacionPedido[] {
  const out: AplicacionPedido[] = [];
  let resto = monto;
  for (const d of [...pendientes].sort((a, b) => a.fecha.localeCompare(b.fecha) || a.id.localeCompare(b.id))) {
    if (resto <= 0) break;
    const imp = Math.min(resto, d.pendiente);
    if (imp > 0) { out.push({ documento: d.id, importe: imp }); resto -= imp; }
  }
  return out;
}

export class Respuesta extends Error {
  readonly estado: number;
  readonly cuerpo: Record<string, unknown>;
  constructor(estado: number, error: string, codigo?: string) {
    super(error); this.estado = estado; this.cuerpo = { ok: false, error, ...(codigo ? { codigo } : {}) };
  }
}
export const pesos = (c: number) => (c / 100).toFixed(2);   // centavos → texto numérico exacto para PostgreSQL
const aCentavos = (v: unknown) => Math.round(Number(v) * 100);

async function auditar(c: ConexionPgNode183, empresa: string, tabla: string, id: string, accion: string, usuario: string,
  antes: unknown, despues: unknown, motivo: string) {
  await c.query(`INSERT INTO optima_operativo.cc_auditoria (empresa_id, tabla, registro_id, accion, usuario, antes, despues, motivo)
    VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8)`,
  [empresa, tabla, id, accion, usuario, antes == null ? null : JSON.stringify(antes), despues == null ? null : JSON.stringify(despues), motivo]);
}

/** Candado por cuenta: las operaciones de dinero sobre UNA cuenta nunca se mezclan. */
export const bloquearCuenta = (c: ConexionPgNode183, cuenta: string) =>
  c.query("SELECT pg_advisory_xact_lock(hashtextextended('optima_cc_cuenta:' || $1, 0))", [cuenta]);

/** Documentos pendientes de la cuenta que un pago de este efecto puede cancelar. */
export async function pendientesAplicables(c: ConexionPgNode183, cuenta: string, efectoPago: number) {
  const filas = (await c.query(`SELECT d.id, d.fecha::text AS fecha, round(d.importe * 100)::bigint AS importe,
      coalesce((SELECT round(sum(a.importe) * 100) FROM optima_operativo.cc_aplicaciones a
                WHERE a.documento_id = d.id AND a.estado = 'vigente'), 0)::bigint AS aplicado
    FROM optima_operativo.cc_documentos d
    WHERE d.cuenta_id = $1 AND d.estado = 'confirmado' AND d.efecto = $2 AND d.tipo <> 'nota_credito'`,
  [cuenta, -efectoPago])).rows;
  const mapa = new Map<string, PendienteAplicable>();
  for (const f of filas) {
    const pendiente = Number(f.importe) - Number(f.aplicado);
    if (pendiente > 0) mapa.set(String(f.id), { id: String(f.id), fecha: String(f.fecha).slice(0, 10), pendiente });
  }
  return mapa;
}

export function controlarAplicaciones(apls: readonly AplicacionPedido[], pendientes: Map<string, PendienteAplicable>, disponible: number) {
  let suma = 0;
  for (const a of apls) {
    const d = pendientes.get(a.documento);
    if (!d) throw new Respuesta(409, "Uno de los documentos ya no está pendiente o no corresponde a esta cuenta. Volvé a abrir la cuenta.", "CC_DOCUMENTO");
    if (a.importe > d.pendiente) throw new Respuesta(409, "Se quiere aplicar más que lo pendiente de un documento. Volvé a abrir la cuenta.", "CC_EXCEDE");
    suma += a.importe;
  }
  if (suma > disponible) throw new Respuesta(400, "Lo aplicado supera el importe disponible.");
}

async function insertarAplicaciones(c: ConexionPgNode183, empresa: string, cuenta: string, pago: string,
  apls: readonly AplicacionPedido[], autor: string) {
  for (const a of apls) {
    await c.query(`INSERT INTO optima_operativo.cc_aplicaciones (empresa_id, cuenta_id, pago_id, documento_id, importe, creado_por)
      VALUES ($1, $2, $3, $4, $5::numeric, $6)`, [empresa, cuenta, pago, a.documento, pesos(a.importe), autor]);
  }
}

export type ResultadoPago = { pago: string; numero: number | null; sentido: string; total: number; aplicado: number; aFavor: number };

/** Ejecuta el pedido dentro de UNA transacción ya abierta. Exportada para probarla contra PostgreSQL real. */
export async function ejecutarPago(c: ConexionPgNode183, empresa: string,
  autor: { id: string; nombre: string; sucursales: readonly string[] }, verSocios: boolean, p: PedidoPago, hoy: string): Promise<ResultadoPago> {
  if (p.accion === "registrar") {
    if (p.fecha > hoy) throw new Respuesta(400, "La fecha no puede ser posterior a hoy.");
    const cuenta = (await c.query(`SELECT c.rol, t.nombre, t.cuit FROM optima_operativo.cc_cuentas c
      JOIN optima_operativo.cc_terceros t ON t.id = c.tercero_id WHERE c.id = $1 AND c.activa`, [p.cuenta])).rows[0];
    if (!cuenta || (cuenta.rol === "socio" && !verSocios)) throw new Respuesta(404, "No se encontró la cuenta");
    if (cuenta.rol === "socio" && p.aplicaciones.length) throw new Respuesta(400, "En cuentas de socio los movimientos no se aplican: se compensan.");
    const sucursalesUsuario = new Set(autor.sucursales.map((s) => s.toUpperCase()));
    for (const m of p.medios) {
      if (m.medio === "efectivo" && !sucursalesUsuario.has(m.sucursal.toUpperCase())) throw new Respuesta(400, "La sucursal del efectivo no es una de las tuyas.");
      if (m.medio === "echeq" && p.sentido === "pago" && m.fechaPago && m.fechaPago < p.fecha) throw new Respuesta(400, "La fecha de pago del echeq no puede ser anterior a la del pago.");
    }
    await bloquearCuenta(c, p.cuenta);
    const efecto = p.sentido === "cobro" ? -1 : 1;
    const total = p.medios.reduce((s, m) => s + m.importe, 0);
    controlarAplicaciones(p.aplicaciones, await pendientesAplicables(c, p.cuenta, efecto), total);
    // Número automático por empresa y sentido (candado propio para que nunca se repita).
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended('optima_cc_numero:' || $1 || ':' || $2, 0))", [empresa, p.sentido]);
    const numero = Number((await c.query(`SELECT coalesce(max(numero), 0) + 1 AS n FROM optima_operativo.cc_pagos
      WHERE empresa_id = $1 AND sentido = $2`, [empresa, p.sentido])).rows[0].n);
    const pago = (await c.query(`INSERT INTO optima_operativo.cc_pagos
      (empresa_id, cuenta_id, sentido, efecto, numero, fecha, total, estado, observacion, origen, creado_por)
      VALUES ($1, $2, $3, $4, $5, $6, $7::numeric, 'confirmado', $8, 'optima', $9) RETURNING id`,
    [empresa, p.cuenta, p.sentido, efecto, numero, p.fecha, pesos(total), p.observacion, autor.nombre])).rows[0];
    const pagoId = String(pago.id);
    for (const m of p.medios) {
      if (m.medio === "cartera") {
        // Endoso: el cheque sale de la cartera y queda entregado a este proveedor.
        const ch = (await c.query(`SELECT id, tipo, numero, banco, librador, estado, round(importe * 100)::bigint AS importe
          FROM optima_operativo.cc_cheques_recibidos WHERE id = $1 FOR UPDATE`, [m.cheque])).rows[0];
        if (!ch) throw new Respuesta(404, "No se encontró el cheque de la cartera.");
        if (ch.estado !== "en_cartera") throw new Respuesta(409, `El cheque ${String(ch.numero)} ya no está en la cartera.`, "CC_CHEQUE");
        if (Number(ch.importe) !== m.importe) throw new Respuesta(400, `El cheque ${String(ch.numero)} es por otro importe.`);
        const medioEndoso = (await c.query(`INSERT INTO optima_operativo.cc_pago_medios (empresa_id, pago_id, medio, importe, referencia, detalle)
          VALUES ($1, $2, $3, $4::numeric, $5, $6) RETURNING id`,
        [empresa, pagoId, String(ch.tipo), pesos(m.importe), String(ch.numero),
          `Endosado (de cartera) · ${String(ch.banco)} · ${String(ch.librador)}`])).rows[0];
        await c.query(`UPDATE optima_operativo.cc_cheques_recibidos SET estado = 'entregado', entregado_medio_id = $2,
          estado_cambiado_por = $3 WHERE id = $1`, [m.cheque, String(medioEndoso.id), autor.nombre]);
        await auditar(c, empresa, "cc_cheques_recibidos", m.cheque, "modificacion", autor.id, { estado: "en_cartera" },
          { estado: "entregado", pago: pagoId, a: String(cuenta.nombre) }, "cheque endosado a proveedor");
        continue;
      }
      const referencia = m.medio === "transferencia" ? m.operacion : m.medio === "cheque" || m.medio === "echeq" ? m.numero : null;
      const detalle = m.medio === "especie" ? m.detalle
        : m.medio === "cheque" || m.medio === "echeq" ? [m.banco, m.librador].filter(Boolean).join(" · ") : null;
      const medio = (await c.query(`INSERT INTO optima_operativo.cc_pago_medios (empresa_id, pago_id, medio, importe, sucursal, referencia, detalle)
        VALUES ($1, $2, $3, $4::numeric, $5, $6, $7) RETURNING id`,
      [empresa, pagoId, m.medio, pesos(m.importe), m.medio === "efectivo" ? m.sucursal : null, referencia, detalle])).rows[0];
      if (m.medio === "echeq" && p.sentido === "pago") {
        await c.query(`INSERT INTO optima_operativo.cc_echeqs (empresa_id, pago_medio_id, numero, banco, beneficiario, cuit_beneficiario,
            fecha_emision, fecha_pago, importe) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::numeric)`,
        [empresa, String(medio.id), m.numero, m.banco, String(cuenta.nombre), cuenta.cuit == null ? null : String(cuenta.cuit),
          p.fecha, m.fechaPago, pesos(m.importe)]);
      }
      if ((m.medio === "cheque" || m.medio === "echeq") && p.sentido === "cobro") {
        // Entra a la cartera de cheques recibidos.
        await c.query(`INSERT INTO optima_operativo.cc_cheques_recibidos (empresa_id, cuenta_id, pago_medio_id, tipo, numero, banco,
            librador, fecha_recibido, fecha_cobro, importe, creado_por) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::numeric, $11)`,
        [empresa, p.cuenta, String(medio.id), m.medio, m.numero, m.banco, m.librador, p.fecha, m.fechaPago, pesos(m.importe), autor.nombre]);
      }
    }
    await insertarAplicaciones(c, empresa, p.cuenta, pagoId, p.aplicaciones, autor.nombre);
    const aplicado = p.aplicaciones.reduce((s, a) => s + a.importe, 0);
    await auditar(c, empresa, "cc_pagos", pagoId, "alta", autor.id, null,
      { numero, sentido: p.sentido, fecha: p.fecha, total, medios: p.medios, aplicaciones: p.aplicaciones, observacion: p.observacion },
      p.sentido === "cobro" ? "cobro registrado" : "pago registrado");
    return { pago: pagoId, numero, sentido: p.sentido, total, aplicado, aFavor: total - aplicado };
  }

  // aplicar / anular: se parte de un pago existente.
  const pago = (await c.query(`SELECT p.id, p.cuenta_id, p.sentido, p.efecto, p.numero, p.estado, round(p.total * 100)::bigint AS total,
      p.compensacion_id, cu.rol,
      coalesce((SELECT round(sum(a.importe) * 100) FROM optima_operativo.cc_aplicaciones a
                WHERE a.pago_id = p.id AND a.estado = 'vigente'), 0)::bigint AS aplicado
    FROM optima_operativo.cc_pagos p JOIN optima_operativo.cc_cuentas cu ON cu.id = p.cuenta_id WHERE p.id = $1`, [p.pago])).rows[0];
  if (!pago || (pago.rol === "socio" && !verSocios)) throw new Respuesta(404, "No se encontró el pago");
  if (pago.estado !== "confirmado") throw new Respuesta(409, "Ese pago ya está anulado.", "CC_ANULADO");
  const cuentaId = String(pago.cuenta_id);
  await bloquearCuenta(c, cuentaId);
  const total = Number(pago.total);

  if (p.accion === "aplicar") {
    if (pago.rol === "socio") throw new Respuesta(400, "En cuentas de socio los movimientos no se aplican: se compensan.");
    // Se relee lo aplicado DESPUÉS del candado (otra carga pudo terminar justo antes).
    const aplicadoAhora = Number((await c.query(`SELECT coalesce(round(sum(importe) * 100), 0)::bigint AS a
      FROM optima_operativo.cc_aplicaciones WHERE pago_id = $1 AND estado = 'vigente'`, [p.pago])).rows[0].a);
    const disponible = total - aplicadoAhora;
    controlarAplicaciones(p.aplicaciones, await pendientesAplicables(c, cuentaId, Number(pago.efecto)), disponible);
    await insertarAplicaciones(c, empresa, cuentaId, p.pago, p.aplicaciones, autor.nombre);
    const nuevo = p.aplicaciones.reduce((s, a) => s + a.importe, 0);
    await auditar(c, empresa, "cc_pagos", p.pago, "aplicacion", autor.id, { aplicado: aplicadoAhora }, { aplicaciones: p.aplicaciones },
      "aplicación de saldo a favor");
    return { pago: p.pago, numero: pago.numero == null ? null : Number(pago.numero), sentido: String(pago.sentido), total,
      aplicado: aplicadoAhora + nuevo, aFavor: disponible - nuevo };
  }

  // anular
  if (pago.compensacion_id) throw new Respuesta(409, "Este pago es parte de una compensación: se anula desde la compensación.");
  // Cheques recibidos con este cobro: solo se puede anular si siguen en la cartera (se anulan con el cobro).
  const usados = (await c.query(`SELECT ch.numero, ch.estado FROM optima_operativo.cc_cheques_recibidos ch
    JOIN optima_operativo.cc_pago_medios m ON m.id = ch.pago_medio_id WHERE m.pago_id = $1 AND ch.estado NOT IN ('en_cartera', 'anulado')
    FOR UPDATE OF ch`, [p.pago])).rows;
  if (usados.length) {
    const ESTADO: Record<string, string> = { depositado: "depositado", acreditado: "acreditado", rechazado: "rechazado", entregado: "entregado a un proveedor" };
    throw new Respuesta(409, `No se puede anular: el cheque ${String(usados[0].numero)} ya fue ${ESTADO[String(usados[0].estado)] ?? String(usados[0].estado)}. Primero resolvé el cheque.`, "CC_CHEQUE");
  }
  await c.query(`UPDATE optima_operativo.cc_cheques_recibidos ch SET estado = 'anulado', motivo_estado = $2, estado_cambiado_por = $3
    FROM optima_operativo.cc_pago_medios m WHERE m.id = ch.pago_medio_id AND m.pago_id = $1 AND ch.estado = 'en_cartera'`,
  [p.pago, `Anulación del cobro: ${p.motivo}`, autor.nombre]);
  // Cheques de terceros entregados en este pago: vuelven a la cartera.
  await c.query(`UPDATE optima_operativo.cc_cheques_recibidos ch SET estado = 'en_cartera', motivo_estado = $2, estado_cambiado_por = $3
    FROM optima_operativo.cc_pago_medios m WHERE m.id = ch.entregado_medio_id AND m.pago_id = $1 AND ch.estado = 'entregado'`,
  [p.pago, `Vuelve a la cartera: se anuló el pago (${p.motivo})`, autor.nombre]);
  const apls = (await c.query(`UPDATE optima_operativo.cc_aplicaciones SET estado = 'revertida', revertida_en = now(),
      revertida_por = $2, motivo_reversion = $3 WHERE pago_id = $1 AND estado = 'vigente'
    RETURNING documento_id, round(importe * 100)::bigint AS importe`,
  [p.pago, autor.nombre, `Anulación del pago: ${p.motivo}`])).rows;
  await c.query(`UPDATE optima_operativo.cc_echeqs e SET estado_manual = 'anulado', motivo_estado = $2
    FROM optima_operativo.cc_pago_medios m WHERE m.id = e.pago_medio_id AND m.pago_id = $1
      AND (e.estado_manual IS NULL OR e.estado_manual = 'aceptado')`, [p.pago, `Anulación del pago: ${p.motivo}`]);
  await c.query(`UPDATE optima_operativo.cc_pagos SET estado = 'anulado', anulado_en = now(), anulado_por = $2, motivo_anulacion = $3
    WHERE id = $1`, [p.pago, autor.nombre, p.motivo]);
  await auditar(c, empresa, "cc_pagos", p.pago, "anulacion", autor.id,
    { estado: "confirmado", aplicaciones: apls.map((a) => ({ documento: String(a.documento_id), importe: Number(a.importe) })) },
    { estado: "anulado" }, p.motivo);
  return { pago: p.pago, numero: pago.numero == null ? null : Number(pago.numero), sentido: String(pago.sentido), total, aplicado: 0, aFavor: 0 };
}

/** Traduce errores de las reglas de la base a un mensaje claro (sin detalles internos). */
function mensajeRegla(error: unknown): string | null {
  const m = error instanceof Error ? error.message : "";
  if (/no coincide con el total|Se aplicó más|recibiría más|Sentido incorrecto|anulado o sin confirmar|no recibe aplicaciones/.test(m)) {
    return "Los importes no cierran (medios, total o aplicaciones). No se guardó nada.";
  }
  if (/cc_pag_numero_uk/.test(m)) return "Se generó un número repetido; volvé a intentar.";
  return null;
}

export async function manejarPago(req: VercelRequest, res: VercelResponse, deps: DependenciasPago) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ ok: false, error: "Método no permitido" });
  const tipo = String(req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  if (tipo !== "application/json") return res.status(415).json({ ok: false, error: "Formato no admitido" });

  const pedido = leerPedidoPago(req.body);
  // La autorización depende de la acción: anular exige su propio permiso.
  const esAnulacion = esObjeto(req.body) && req.body.accion === "anular";
  const autorizado = await (esAnulacion ? deps.autorizarAnulacion : deps.autorizarCarga)(req, res);
  if (!autorizado) return;

  const empresa = autorizado.contexto.empresa.idEstable;
  if (!esIdEmpresaEstable(empresa)) return res.status(403).json({ ok: false, error: "La empresa no tiene identificador estable" });
  if (!pedido) return res.status(400).json({ ok: false, error: "Datos inválidos: revisá medios, importes, fechas y documentos." });
  if (!deps.pool.configurado()) {
    return res.status(503).json({ ok: false, codigo: "CC_ESCRITURA_NO_CONFIGURADA", error: "Todavía no se pueden registrar pagos en este entorno." });
  }
  const verSocios = autorizado.contexto.permisos.includes("cuentasCorrientes.verSocios");
  const autor = { id: autorizado.usuarioId, nombre: (autorizado.usuario || autorizado.usuarioId).slice(0, 100), sucursales: autorizado.sucursales ?? [] };

  let c: ConexionPgNode183 | undefined;
  try {
    c = await deps.pool.connect();
    await c.query("BEGIN");
    await c.query("SELECT set_config('optima.empresa_id', $1, true)", [empresa]);
    const resultado = await ejecutarPago(c, empresa, autor, verSocios, pedido, (deps.hoy ?? hoyArgentina)());
    await c.query("COMMIT");   // acá se controlan las reglas de la base (medios = total, aplicaciones)
    return res.status(pedido.accion === "registrar" ? 201 : 200).json({ ok: true, ...resultado });
  } catch (error) {
    if (c) { try { await c.query("ROLLBACK"); } catch { /* la conexión se descarta igual */ } }
    if (error instanceof Respuesta) return res.status(error.estado).json(error.cuerpo);
    const regla = mensajeRegla(error);
    if (regla) return res.status(409).json({ ok: false, codigo: "CC_REGLA", error: regla });
    console.error("Error en cobros/pagos de cuenta corriente:", error instanceof Error ? error.message : error);
    return res.status(500).json({ ok: false, error: "No se pudo guardar. No se guardó nada." });
  } finally {
    c?.release();
  }
}

export const __pruebas = { pesos, aCentavos };
