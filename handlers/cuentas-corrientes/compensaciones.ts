/** OPTIMA · Cuentas Corrientes — compensaciones (un tercero que es cliente y proveedor a la vez).
 * POST /api/cuentas-corrientes?vista=cc-compensacion   (cuerpo JSON; importes SIEMPRE en centavos enteros)
 *   { accion: "registrar", cuentaCliente, cuentaProveedor, fecha, aplicacionesCliente: [{documento, importe}],
 *     aplicacionesProveedor: [{documento, importe}], observacion|null }          // permiso CARGAR
 *   { accion: "anular", compensacion, motivo }                                   // permiso ANULAR
 * Qué hace: facturas de venta contra facturas de compra por el MISMO importe. Se guarda como una compensación
 * (COMP-000001) con dos lados: un cobro en la cuenta de cliente y un pago en la de proveedor, pagados con
 * "compensación". Ninguno de los dos deja saldo a favor: todo lo compensado queda aplicado a facturas.
 * La base (migración 0014) vuelve a controlar: mismo tercero, mismo importe, un lado de cada rol, se anula entera.
 */
import type { VercelRequest, VercelResponse } from "@vercel/node";
import type { ConexionPgNode183, PoolPgNode183 } from "../../core/adaptador-pg-node-12c183.js";
import { esIdEmpresaEstable } from "../../lib/empresa-estable.js";
import {
  bloquearCuenta, controlarAplicaciones, fechaValida, hoyArgentina, pendientesAplicables, pesos, Respuesta,
  type AplicacionPedido,
} from "./pagos.js";

type Autorizado = {
  usuarioId: string;
  usuario?: string;
  contexto: { permisos: readonly string[]; empresa: { idEstable?: string } };
} | null;

export type DependenciasCompensacion = Readonly<{
  autorizarCarga: (req: VercelRequest, res: VercelResponse) => Promise<Autorizado>;
  autorizarAnulacion: (req: VercelRequest, res: VercelResponse) => Promise<Autorizado>;
  pool: PoolPgNode183 & { configurado(): boolean };
  hoy?: () => string;
}>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_CENTAVOS = 99_999_999_999_99;
const esObjeto = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const claves = (o: Record<string, unknown>, obligatorias: string[], opcionales: string[] = []) =>
  obligatorias.every((k) => k in o) && Object.keys(o).every((k) => obligatorias.includes(k) || opcionales.includes(k));

function leerAplicaciones(v: unknown): AplicacionPedido[] | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > 200) return null;
  const vistos = new Set<string>();
  const out: AplicacionPedido[] = [];
  for (const a of v) {
    if (!esObjeto(a) || !claves(a, ["documento", "importe"]) || typeof a.documento !== "string" || !UUID.test(a.documento) ||
      typeof a.importe !== "number" || !Number.isSafeInteger(a.importe) || a.importe <= 0 || a.importe > MAX_CENTAVOS ||
      vistos.has(a.documento)) return null;
    vistos.add(a.documento); out.push({ documento: a.documento, importe: a.importe });
  }
  return out;
}

export type PedidoCompensacion =
  | { accion: "registrar"; cuentaCliente: string; cuentaProveedor: string; fecha: string; aplicacionesCliente: AplicacionPedido[];
      aplicacionesProveedor: AplicacionPedido[]; observacion: string | null; total: number }
  | { accion: "anular"; compensacion: string; motivo: string };

/** Valida el cuerpo. Devuelve el pedido, un mensaje claro, o null si el formato es inválido. */
export function leerPedidoCompensacion(cuerpo: unknown): PedidoCompensacion | string | null {
  if (!esObjeto(cuerpo)) return null;
  const c = cuerpo;
  if (c.accion === "registrar") {
    if (!claves(c, ["accion", "cuentaCliente", "cuentaProveedor", "fecha", "aplicacionesCliente", "aplicacionesProveedor"], ["observacion"])) return null;
    if (typeof c.cuentaCliente !== "string" || !UUID.test(c.cuentaCliente) || typeof c.cuentaProveedor !== "string" ||
      !UUID.test(c.cuentaProveedor) || c.cuentaCliente === c.cuentaProveedor || !fechaValida(c.fecha)) return null;
    if (Array.isArray(c.aplicacionesCliente) && Array.isArray(c.aplicacionesProveedor) &&
      (c.aplicacionesCliente.length === 0 || c.aplicacionesProveedor.length === 0)) return "Elegí al menos una factura de cada lado.";
    const ac = leerAplicaciones(c.aplicacionesCliente), ap = leerAplicaciones(c.aplicacionesProveedor);
    if (!ac || !ap) return null;
    const tc = ac.reduce((s, a) => s + a.importe, 0), tp = ap.reduce((s, a) => s + a.importe, 0);
    if (tc !== tp) return "Los dos lados tienen que sumar lo mismo.";
    if (tc > MAX_CENTAVOS) return null;
    let observacion: string | null = null;
    if (c.observacion != null && c.observacion !== "") {
      if (typeof c.observacion !== "string") return null;
      observacion = c.observacion.trim().replace(/\s+/g, " ");
      if (observacion.length > 500) return null;
      if (!observacion) observacion = null;
    }
    return { accion: "registrar", cuentaCliente: c.cuentaCliente, cuentaProveedor: c.cuentaProveedor, fecha: c.fecha as string,
      aplicacionesCliente: ac, aplicacionesProveedor: ap, observacion, total: tc };
  }
  if (c.accion === "anular") {
    if (!claves(c, ["accion", "compensacion", "motivo"]) || typeof c.compensacion !== "string" || !UUID.test(c.compensacion) ||
      typeof c.motivo !== "string") return null;
    const motivo = c.motivo.trim().replace(/\s+/g, " ");
    if (motivo.length < 5 || motivo.length > 300) return "El motivo tiene que tener al menos 5 caracteres.";
    return { accion: "anular", compensacion: c.compensacion, motivo };
  }
  return null;
}

/** "COMP-000012". */
export const numeroCompensacion = (n: number | string | null) => (n == null || n === "" ? "" : `COMP-${String(n).padStart(6, "0")}`);

async function auditar(c: ConexionPgNode183, empresa: string, id: string, accion: string, usuario: string,
  antes: unknown, despues: unknown, motivo: string) {
  await c.query(`INSERT INTO optima_operativo.cc_auditoria (empresa_id, tabla, registro_id, accion, usuario, antes, despues, motivo)
    VALUES ($1, 'cc_compensaciones', $2, $3, $4, $5::jsonb, $6::jsonb, $7)`,
  [empresa, id, accion, usuario, antes == null ? null : JSON.stringify(antes), despues == null ? null : JSON.stringify(despues), motivo]);
}

async function insertarLado(c: ConexionPgNode183, empresa: string, cuenta: string, sentido: "cobro" | "pago", compensacion: string,
  numero: number, fecha: string, total: number, apls: readonly AplicacionPedido[], autor: string) {
  const pago = String((await c.query(`INSERT INTO optima_operativo.cc_pagos
      (empresa_id, cuenta_id, sentido, efecto, numero, fecha, total, estado, compensacion_id, observacion, origen, creado_por)
      VALUES ($1, $2, $3, $4, NULL, $5, $6::numeric, 'confirmado', $7, $8, 'optima', $9) RETURNING id`,
  [empresa, cuenta, sentido, sentido === "cobro" ? -1 : 1, fecha, pesos(total), compensacion,
    `Compensación ${numeroCompensacion(numero)}`, autor])).rows[0].id);
  await c.query(`INSERT INTO optima_operativo.cc_pago_medios (empresa_id, pago_id, medio, importe, referencia)
    VALUES ($1, $2, 'compensacion', $3::numeric, $4)`, [empresa, pago, pesos(total), numeroCompensacion(numero)]);
  for (const a of apls) {
    await c.query(`INSERT INTO optima_operativo.cc_aplicaciones (empresa_id, cuenta_id, pago_id, documento_id, importe, creado_por)
      VALUES ($1, $2, $3, $4, $5::numeric, $6)`, [empresa, cuenta, pago, a.documento, pesos(a.importe), autor]);
  }
  return pago;
}

export type ResultadoCompensacion = { compensacion: string; numero: number; total: number; anulada?: boolean };

/** Ejecuta el pedido dentro de UNA transacción ya abierta. Exportada para probarla contra PostgreSQL real. */
export async function ejecutarCompensacion(c: ConexionPgNode183, empresa: string, autor: { id: string; nombre: string },
  p: PedidoCompensacion, hoy: string): Promise<ResultadoCompensacion> {
  if (p.accion === "registrar") {
    if (p.fecha > hoy) throw new Respuesta(400, "La fecha no puede ser posterior a hoy.");
    // Candados en orden fijo: dos compensaciones simultáneas nunca se trancan entre sí.
    for (const id of [p.cuentaCliente, p.cuentaProveedor].sort()) await bloquearCuenta(c, id);
    const cuentas = (await c.query(`SELECT id, tercero_id, rol, compensable, activa FROM optima_operativo.cc_cuentas
      WHERE id = ANY($1::uuid[])`, [[p.cuentaCliente, p.cuentaProveedor]])).rows;
    const cli = cuentas.find((x) => String(x.id) === p.cuentaCliente), prov = cuentas.find((x) => String(x.id) === p.cuentaProveedor);
    if (!cli || !prov || cli.activa !== true || prov.activa !== true) throw new Respuesta(404, "No se encontró una de las cuentas.");
    if (cli.rol !== "cliente" || prov.rol !== "proveedor" || String(cli.tercero_id) !== String(prov.tercero_id)) {
      throw new Respuesta(400, "Se compensa la cuenta de cliente contra la de proveedor del mismo tercero.");
    }
    if (cli.compensable !== true || prov.compensable !== true) {
      throw new Respuesta(400, "Estas cuentas no están marcadas como compensables.");
    }
    controlarAplicaciones(p.aplicacionesCliente, await pendientesAplicables(c, p.cuentaCliente, -1), p.total);
    controlarAplicaciones(p.aplicacionesProveedor, await pendientesAplicables(c, p.cuentaProveedor, 1), p.total);

    await c.query("SELECT pg_advisory_xact_lock(hashtextextended('optima_cc_comp_num:' || $1, 0))", [empresa]);
    const numero = Number((await c.query(`SELECT coalesce(max(numero), 0) + 1 AS n FROM optima_operativo.cc_compensaciones`)).rows[0].n);
    const comp = String((await c.query(`INSERT INTO optima_operativo.cc_compensaciones
        (empresa_id, tercero_id, numero, fecha, total, estado, observacion, creado_por)
        VALUES ($1, $2, $3, $4, $5::numeric, 'confirmado', $6, $7) RETURNING id`,
    [empresa, String(cli.tercero_id), numero, p.fecha, pesos(p.total), p.observacion, autor.nombre])).rows[0].id);
    await insertarLado(c, empresa, p.cuentaCliente, "cobro", comp, numero, p.fecha, p.total, p.aplicacionesCliente, autor.nombre);
    await insertarLado(c, empresa, p.cuentaProveedor, "pago", comp, numero, p.fecha, p.total, p.aplicacionesProveedor, autor.nombre);
    await auditar(c, empresa, comp, "compensacion", autor.id, null,
      { numero, total: p.total, cliente: p.aplicacionesCliente, proveedor: p.aplicacionesProveedor }, "compensación registrada");
    return { compensacion: comp, numero, total: p.total };
  }

  // anular: se anulan los dos lados y se desaplican sus facturas (vuelven a quedar pendientes)
  const comp = (await c.query(`SELECT id, numero, estado, round(total * 100)::bigint AS total FROM optima_operativo.cc_compensaciones
    WHERE id = $1`, [p.compensacion])).rows[0];
  if (!comp) throw new Respuesta(404, "No se encontró la compensación.");
  const lados = (await c.query(`SELECT id, cuenta_id FROM optima_operativo.cc_pagos WHERE compensacion_id = $1 ORDER BY cuenta_id`,
    [p.compensacion])).rows;
  for (const l of [...lados].sort((a, b) => String(a.cuenta_id).localeCompare(String(b.cuenta_id)))) await bloquearCuenta(c, String(l.cuenta_id));
  const estado = String((await c.query(`SELECT estado FROM optima_operativo.cc_compensaciones WHERE id = $1`, [p.compensacion])).rows[0].estado);
  if (estado !== "confirmado") throw new Respuesta(409, "Esta compensación ya estaba anulada.", "CC_YA_ANULADO");
  const motivo = `Anulación de la compensación ${numeroCompensacion(Number(comp.numero))}: ${p.motivo}`;
  let desaplicadas = 0;
  for (const l of lados) {
    desaplicadas += (await c.query(`UPDATE optima_operativo.cc_aplicaciones SET estado = 'revertida', revertida_en = now(),
        revertida_por = $2, motivo_reversion = $3 WHERE pago_id = $1 AND estado = 'vigente' RETURNING id`,
    [String(l.id), autor.nombre, motivo])).rows.length;
    await c.query(`UPDATE optima_operativo.cc_pagos SET estado = 'anulado', anulado_en = now(), anulado_por = $2, motivo_anulacion = $3
      WHERE id = $1`, [String(l.id), autor.nombre, p.motivo]);
  }
  await c.query(`UPDATE optima_operativo.cc_compensaciones SET estado = 'anulado', anulado_en = now(), anulado_por = $2, motivo_anulacion = $3
    WHERE id = $1`, [p.compensacion, autor.nombre, p.motivo]);
  await auditar(c, empresa, p.compensacion, "anulacion", autor.id, { estado: "confirmado", desaplicadas }, { estado: "anulado" }, p.motivo);
  return { compensacion: p.compensacion, numero: Number(comp.numero), total: Number(comp.total), anulada: true };
}

function mensajeRegla(error: unknown): string | null {
  const m = error instanceof Error ? error.message : "";
  if (/compensaci[oó]n/i.test(m) && /exactamente|mismo|anula|vigente|solo se usa/.test(m)) return "Los dos lados de la compensación no cierran. No se guardó nada.";
  if (/no coincide con el total|Se aplicó más|recibiría más|Sentido incorrecto|anulado o sin confirmar/.test(m)) return "Los importes no cierran. No se guardó nada.";
  if (/cc_comp_numero_uk/.test(m)) return "Se generó un número repetido; volvé a intentar.";
  return null;
}

export async function manejarCompensacion(req: VercelRequest, res: VercelResponse, deps: DependenciasCompensacion) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ ok: false, error: "Método no permitido" });
  const tipo = String(req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  if (tipo !== "application/json") return res.status(415).json({ ok: false, error: "Formato no admitido" });
  const esAnulacion = esObjeto(req.body) && req.body.accion === "anular";
  const autorizado = await (esAnulacion ? deps.autorizarAnulacion : deps.autorizarCarga)(req, res);
  if (!autorizado) return;
  const empresa = autorizado.contexto.empresa.idEstable;
  if (!esIdEmpresaEstable(empresa)) return res.status(403).json({ ok: false, error: "La empresa no tiene identificador estable" });
  const pedido = leerPedidoCompensacion(req.body);
  if (typeof pedido === "string") return res.status(400).json({ ok: false, error: pedido });
  if (!pedido) return res.status(400).json({ ok: false, error: "Datos inválidos: revisá las facturas, los importes y la fecha." });
  if (!deps.pool.configurado()) {
    return res.status(503).json({ ok: false, codigo: "CC_ESCRITURA_NO_CONFIGURADA", error: "Todavía no se pueden registrar compensaciones en este entorno." });
  }
  const autor = { id: autorizado.usuarioId, nombre: (autorizado.usuario || autorizado.usuarioId).slice(0, 100) };
  let c: ConexionPgNode183 | undefined;
  try {
    c = await deps.pool.connect();
    await c.query("BEGIN");
    await c.query("SELECT set_config('optima.empresa_id', $1, true)", [empresa]);
    const resultado = await ejecutarCompensacion(c, empresa, autor, pedido, (deps.hoy ?? hoyArgentina)());
    await c.query("COMMIT");   // acá controla la base: dos lados, mismo importe, mismo tercero
    return res.status(pedido.accion === "registrar" ? 201 : 200).json({ ok: true, ...resultado });
  } catch (error) {
    if (c) { try { await c.query("ROLLBACK"); } catch { /* se descarta */ } }
    if (error instanceof Respuesta) return res.status(error.estado).json(error.cuerpo);
    const regla = mensajeRegla(error);
    if (regla) return res.status(409).json({ ok: false, codigo: "CC_REGLA", error: regla });
    console.error("Error en compensaciones de cuenta corriente:", error instanceof Error ? error.message : error);
    return res.status(500).json({ ok: false, error: "No se pudo guardar. No se guardó nada." });
  } finally {
    c?.release();
  }
}
