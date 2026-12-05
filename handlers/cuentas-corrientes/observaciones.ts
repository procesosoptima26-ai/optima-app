/** OPTIMA · Cuentas Corrientes — observaciones por movimiento (PRIMERA escritura del módulo).
 * POST /api/cuentas-corrientes?vista=cc-observacion   (cuerpo JSON)
 *   { accion: "crear",    cuenta, movimiento: { clase: "documento"|"pago", id }, texto, visibleCliente }
 *   { accion: "editar",   observacion, version, texto, visibleCliente }
 *   { accion: "eliminar", observacion, version }
 * Seguridad:
 *   - Guard central: módulo CUENTAS_CORRIENTES + permiso cuentasCorrientes.cargar
 *     (+ capacidad contractual cuentas_corrientes.observaciones.gestionar si el control está encendido).
 *   - Solo JSON (un formulario de otro sitio no puede mandar JSON sin permiso del navegador)
 *     y la cookie de sesión es SameSite=Strict.
 *   - Empresa SIEMPRE de la sesión; transacción con optima.empresa_id fijado (seguridad por fila).
 *   - Cuentas de socio: sin cuentasCorrientes.verSocios responde como si no existieran.
 *   - Nada se borra: "eliminar" marca la observación como eliminada.
 *   - Control de versión: si otra persona la cambió en el medio, responde 409 y no pisa nada.
 *   - Cada cambio deja un registro en cc_auditoria (quién, cuándo, antes y después).
 */
import type { VercelRequest, VercelResponse } from "@vercel/node";
import type { ConexionPgNode183, PoolPgNode183 } from "../../core/adaptador-pg-node-12c183.js";
import { esIdEmpresaEstable } from "../../lib/empresa-estable.js";

type Autorizado = {
  usuarioId: string;
  usuario?: string;
  contexto: { permisos: readonly string[]; empresa: { idEstable?: string } };
} | null;
export type DependenciasObservacion = Readonly<{
  autorizar: (req: VercelRequest, res: VercelResponse) => Promise<Autorizado>;
  pool: PoolPgNode183 & { configurado(): boolean };
}>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const LARGO_MAXIMO = 1000;

export type PedidoObservacion =
  | { accion: "crear"; cuenta: string; clase: "documento" | "pago"; movimiento: string; texto: string; visibleCliente: boolean }
  | { accion: "editar"; observacion: string; version: number; texto: string; visibleCliente: boolean }
  | { accion: "eliminar"; observacion: string; version: number };

const soloClaves = (o: Record<string, unknown>, permitidas: string[]) =>
  Object.keys(o).every((k) => permitidas.includes(k)) && permitidas.every((k) => k in o);

/** Valida el cuerpo completo. Devuelve null ante CUALQUIER dato de más, de menos o con formato raro. */
export function leerPedidoObservacion(cuerpo: unknown): PedidoObservacion | null {
  if (!cuerpo || typeof cuerpo !== "object" || Array.isArray(cuerpo)) return null;
  const c = cuerpo as Record<string, unknown>;
  const texto = typeof c.texto === "string" ? c.texto.trim() : null;
  const textoOk = texto !== null && texto.length >= 1 && texto.length <= LARGO_MAXIMO;
  const version = c.version;
  const versionOk = typeof version === "number" && Number.isSafeInteger(version) && version >= 1;
  if (c.accion === "crear") {
    const m = c.movimiento as Record<string, unknown> | undefined;
    if (!soloClaves(c, ["accion", "cuenta", "movimiento", "texto", "visibleCliente"]) || !m ||
      typeof m !== "object" || Array.isArray(m) || !soloClaves(m, ["clase", "id"])) return null;
    if (typeof c.cuenta !== "string" || !UUID.test(c.cuenta) || typeof m.id !== "string" || !UUID.test(m.id) ||
      (m.clase !== "documento" && m.clase !== "pago") || !textoOk || typeof c.visibleCliente !== "boolean") return null;
    return { accion: "crear", cuenta: c.cuenta, clase: m.clase, movimiento: m.id, texto: texto!, visibleCliente: c.visibleCliente };
  }
  if (c.accion === "editar") {
    if (!soloClaves(c, ["accion", "observacion", "version", "texto", "visibleCliente"]) ||
      typeof c.observacion !== "string" || !UUID.test(c.observacion) || !versionOk || !textoOk ||
      typeof c.visibleCliente !== "boolean") return null;
    return { accion: "editar", observacion: c.observacion, version: version as number, texto: texto!, visibleCliente: c.visibleCliente };
  }
  if (c.accion === "eliminar") {
    if (!soloClaves(c, ["accion", "observacion", "version"]) ||
      typeof c.observacion !== "string" || !UUID.test(c.observacion) || !versionOk) return null;
    return { accion: "eliminar", observacion: c.observacion, version: version as number };
  }
  return null;
}

export type ObservacionPublica = {
  id: string; movimiento: string; clase: "documento" | "pago"; texto: string; visibleCliente: boolean;
  version: number; creadoPor: string; creadoEn: string; modificadoPor: string | null; modificadoEn: string | null;
};
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v == null ? null : String(v));
export function armarObservacion(f: Record<string, unknown>): ObservacionPublica {
  const esDoc = f.documento_id != null;
  return {
    id: String(f.id), movimiento: String(esDoc ? f.documento_id : f.pago_id), clase: esDoc ? "documento" : "pago",
    texto: String(f.texto), visibleCliente: f.visible_cliente === true, version: Number(f.version),
    creadoPor: String(f.creado_por), creadoEn: iso(f.creado_en) ?? "",
    modificadoPor: f.modificado_por == null ? null : String(f.modificado_por), modificadoEn: iso(f.modificado_en),
  };
}

const COLUMNAS = `o.id, o.documento_id, o.pago_id, o.texto, o.visible_cliente, o.version, o.estado,
  o.creado_por, o.creado_en, o.modificado_por, o.modificado_en`;

class Respuesta extends Error {
  readonly estado: number;
  readonly cuerpo: Record<string, unknown>;
  constructor(estado: number, cuerpo: Record<string, unknown>) { super(String(cuerpo.error ?? "")); this.estado = estado; this.cuerpo = cuerpo; }
}
const noEncontrada = () => new Respuesta(404, { ok: false, error: "No se encontró la observación o el movimiento" });

async function auditar(c: ConexionPgNode183, empresa: string, id: string, usuario: string,
  antes: unknown, despues: unknown, motivo: string) {
  await c.query(`INSERT INTO optima_operativo.cc_auditoria
    (empresa_id, tabla, registro_id, accion, usuario, antes, despues, motivo)
    VALUES ($1, 'cc_observaciones', $2, 'observacion', $3, $4::jsonb, $5::jsonb, $6)`,
  [empresa, id, usuario, antes == null ? null : JSON.stringify(antes), despues == null ? null : JSON.stringify(despues), motivo]);
}

/** Ejecuta el pedido dentro de UNA transacción. Exportada para probarla contra PostgreSQL real. */
export async function ejecutarObservacion(c: ConexionPgNode183, empresa: string, autor: { id: string; nombre: string },
  verSocios: boolean, p: PedidoObservacion): Promise<ObservacionPublica> {
  if (p.accion === "crear") {
    const cuenta = (await c.query(`SELECT rol FROM optima_operativo.cc_cuentas WHERE id = $1 AND activa`, [p.cuenta])).rows[0];
    if (!cuenta || (cuenta.rol === "socio" && !verSocios)) throw noEncontrada();
    const tabla = p.clase === "documento" ? "cc_documentos" : "cc_pagos";
    const mov = (await c.query(`SELECT 1 FROM optima_operativo.${tabla} WHERE id = $1 AND cuenta_id = $2 AND estado = 'confirmado'`,
      [p.movimiento, p.cuenta])).rows[0];
    if (!mov) throw noEncontrada();
    const fila = (await c.query(`INSERT INTO optima_operativo.cc_observaciones AS o
      (empresa_id, cuenta_id, documento_id, pago_id, texto, visible_cliente, creado_por)
      VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${COLUMNAS}`,
    [empresa, p.cuenta, p.clase === "documento" ? p.movimiento : null, p.clase === "pago" ? p.movimiento : null,
      p.texto, p.visibleCliente, autor.nombre])).rows[0];
    const obs = armarObservacion(fila);
    await auditar(c, empresa, obs.id, autor.id, null, obs, "alta de observación");
    return obs;
  }
  // editar / eliminar: se bloquea la fila y se verifica la cuenta (regla de socios) antes de tocarla.
  const actual = (await c.query(`SELECT ${COLUMNAS}, cu.rol FROM optima_operativo.cc_observaciones o
    JOIN optima_operativo.cc_cuentas cu ON cu.id = o.cuenta_id
    WHERE o.id = $1 FOR UPDATE OF o`, [p.observacion])).rows[0];
  if (!actual || actual.estado !== "vigente" || (actual.rol === "socio" && !verSocios)) throw noEncontrada();
  if (Number(actual.version) !== p.version) {
    throw new Respuesta(409, { ok: false, codigo: "CC_VERSION",
      error: "Otra persona cambió esta observación recién. Volvé a abrir la cuenta para ver la versión actual." });
  }
  const antes = armarObservacion(actual);
  const fila = p.accion === "editar"
    ? (await c.query(`UPDATE optima_operativo.cc_observaciones AS o SET texto = $2, visible_cliente = $3,
        version = version + 1, modificado_por = $4, modificado_en = now()
        WHERE o.id = $1 AND o.version = $5 AND o.estado = 'vigente' RETURNING ${COLUMNAS}`,
      [p.observacion, p.texto, p.visibleCliente, autor.nombre, p.version])).rows[0]
    : (await c.query(`UPDATE optima_operativo.cc_observaciones AS o SET estado = 'eliminada',
        version = version + 1, modificado_por = $2, modificado_en = now()
        WHERE o.id = $1 AND o.version = $3 AND o.estado = 'vigente' RETURNING ${COLUMNAS}`,
      [p.observacion, autor.nombre, p.version])).rows[0];
  if (!fila) throw new Respuesta(409, { ok: false, codigo: "CC_VERSION", error: "La observación cambió mientras la editabas." });
  const despues = armarObservacion(fila);
  await auditar(c, empresa, despues.id, autor.id, antes, p.accion === "eliminar" ? { ...despues, estado: "eliminada" } : despues,
    p.accion === "editar" ? "edición de observación" : "observación eliminada");
  return despues;
}

export async function manejarObservacion(req: VercelRequest, res: VercelResponse, deps: DependenciasObservacion) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ ok: false, error: "Método no permitido" });
  const tipo = String(req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  if (tipo !== "application/json") return res.status(415).json({ ok: false, error: "Formato no admitido" });

  const autorizado = await deps.autorizar(req, res);
  if (!autorizado) return;   // el guard ya respondió 401/403

  const empresa = autorizado.contexto.empresa.idEstable;
  if (!esIdEmpresaEstable(empresa)) return res.status(403).json({ ok: false, error: "La empresa no tiene identificador estable" });
  const pedido = leerPedidoObservacion(req.body);
  if (!pedido) return res.status(400).json({ ok: false, error: `Datos inválidos (la observación debe tener entre 1 y ${LARGO_MAXIMO} caracteres)` });
  if (!deps.pool.configurado()) {
    return res.status(503).json({ ok: false, codigo: "CC_ESCRITURA_NO_CONFIGURADA",
      error: "Todavía no se pueden guardar observaciones en este entorno." });
  }
  const verSocios = autorizado.contexto.permisos.includes("cuentasCorrientes.verSocios");
  const autor = { id: autorizado.usuarioId, nombre: (autorizado.usuario || autorizado.usuarioId).slice(0, 100) };

  let c: ConexionPgNode183 | undefined;
  try {
    c = await deps.pool.connect();
    await c.query("BEGIN");
    await c.query("SELECT set_config('optima.empresa_id', $1, true)", [empresa]);
    const observacion = await ejecutarObservacion(c, empresa, autor, verSocios, pedido);
    await c.query("COMMIT");
    return res.status(pedido.accion === "crear" ? 201 : 200).json({ ok: true, observacion });
  } catch (error) {
    if (c) { try { await c.query("ROLLBACK"); } catch { /* la conexión se descarta igual */ } }
    if (error instanceof Respuesta) return res.status(error.estado).json(error.cuerpo);
    console.error("Error al guardar observación de cuenta corriente:", error instanceof Error ? error.message : error);
    return res.status(500).json({ ok: false, error: "No se pudo guardar la observación" });
  } finally {
    c?.release();
  }
}
