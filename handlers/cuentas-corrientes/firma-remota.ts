/** OPTIMA · Cuentas Corrientes — firmar un recibo u orden de pago A DISTANCIA, con un link.
 * POST /api/cuentas-corrientes?vista=cc-firma-link     { pago, empresaNombre }        (permiso CARGAR)
 *   → crea un link que vale 72 horas y sirve UNA vez. Si ya había uno sin usar para ese pago, queda reemplazado.
 * POST /api/cuentas-corrientes?vista=cc-firma-remota   PÚBLICO (sin sesión): lo usa la página firmar.html
 *   { accion: "ver", t }                                → el recibo completo, para leerlo antes de firmar
 *   { accion: "firmar", t, nombre, dni|null, imagen }   → guarda la firma (misma huella y controles que en el local)
 * Seguridad:
 *   - El código secreto tiene 256 bits al azar; en la base se guarda solo su huella SHA-256.
 *   - El código viaja en el cuerpo del pedido (nunca en la dirección), así no queda en registros ni historiales.
 *   - Lleva adelante el identificador de la empresa: con eso se activa la separación por empresa (RLS) antes de buscarlo.
 *   - Vencido, usado, reemplazado, pago anulado o ya firmado → no se muestra ni se firma.
 */
import { createHash, randomBytes } from "node:crypto";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import type { ConexionPgNode183, PoolPgNode183 } from "../../core/adaptador-pg-node-12c183.js";
import { esIdEmpresaEstable } from "../../lib/empresa-estable.js";
import { Respuesta } from "./pagos.js";
import { ejecutarFirma, leerPedidoFirma } from "./firmas.js";
import { leerPagoDetalle } from "./consulta.js";

type Autorizado = {
  usuarioId: string;
  usuario?: string;
  contexto: { permisos: readonly string[]; empresa: { idEstable?: string } };
} | null;
type Pool = PoolPgNode183 & { configurado(): boolean };

export const HORAS_LINK = 72;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const FORMATO_TOKEN = /^(emp_[a-z0-9]{12})\.([A-Za-z0-9_-]{43})$/;
const esObjeto = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export const huellaToken = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");
export function crearToken(empresa: string) {
  const token = `${empresa}.${randomBytes(32).toString("base64url")}`;
  return { token, hash: huellaToken(token) };
}
/** La empresa del código, o null si el código no tiene la forma esperada. */
export function empresaDelToken(t: unknown): string | null {
  if (typeof t !== "string") return null;
  const m = t.match(FORMATO_TOKEN);
  return m && esIdEmpresaEstable(m[1]) ? m[1] : null;
}

function json(res: VercelResponse, estado: number, cuerpo: Record<string, unknown>) {
  res.setHeader("Cache-Control", "no-store");
  return res.status(estado).json(cuerpo);
}
const esJson = (req: VercelRequest) => String(req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase() === "application/json";

// ---------------------------------------------------------------- crear el link (con sesión)
export async function crearLink(c: ConexionPgNode183, empresa: string, autor: string, verSocios: boolean, pago: string, empresaNombre: string) {
  const p = (await c.query(`SELECT p.estado, p.compensacion_id, cu.rol FROM optima_operativo.cc_pagos p
    JOIN optima_operativo.cc_cuentas cu ON cu.id = p.cuenta_id WHERE p.id = $1 FOR UPDATE OF p`, [pago])).rows[0];
  if (!p || (p.rol === "socio" && !verSocios)) throw new Respuesta(404, "No se encontró el pago");
  if (p.estado !== "confirmado") throw new Respuesta(409, "No se puede firmar un pago anulado.");
  if (p.compensacion_id) throw new Respuesta(409, "Las compensaciones se firman en su PDF, no con link.");
  if ((await c.query(`SELECT 1 FROM optima_operativo.cc_firmas WHERE pago_id = $1`, [pago])).rows[0]) {
    throw new Respuesta(409, "Este recibo ya está firmado.");
  }
  await c.query(`UPDATE optima_operativo.cc_firma_links SET reemplazado_en = now()
    WHERE pago_id = $1 AND usado_en IS NULL AND reemplazado_en IS NULL`, [pago]);
  const { token, hash } = crearToken(empresa);
  const venceEn = String((await c.query(`INSERT INTO optima_operativo.cc_firma_links
      (empresa_id, pago_id, token_hash, empresa_nombre, vence_en, creado_por)
      VALUES ($1, $2, $3, $4, now() + make_interval(hours => $5), $6) RETURNING vence_en::text AS v`,
  [empresa, pago, hash, empresaNombre, HORAS_LINK, autor])).rows[0].v);
  return { token, venceEn };
}

export async function manejarLinkFirma(req: VercelRequest, res: VercelResponse, deps: {
  autorizar: (req: VercelRequest, res: VercelResponse) => Promise<Autorizado>; pool: Pool;
}) {
  if (req.method !== "POST") return json(res, 405, { ok: false, error: "Método no permitido" });
  if (!esJson(req)) return json(res, 415, { ok: false, error: "Formato no admitido" });
  const autorizado = await deps.autorizar(req, res);
  if (!autorizado) return;
  const empresa = autorizado.contexto.empresa.idEstable;
  if (!esIdEmpresaEstable(empresa)) return json(res, 403, { ok: false, error: "La empresa no tiene identificador estable" });
  const b = req.body;
  const nombre = esObjeto(b) && typeof b.empresaNombre === "string" ? b.empresaNombre.trim().replace(/\s+/g, " ").slice(0, 120) : "";
  if (!esObjeto(b) || Object.keys(b).some((k) => k !== "pago" && k !== "empresaNombre") || typeof b.pago !== "string" ||
    !UUID.test(b.pago) || !nombre) return json(res, 400, { ok: false, error: "Datos inválidos" });
  if (!deps.pool.configurado()) return json(res, 503, { ok: false, codigo: "CC_ESCRITURA_NO_CONFIGURADA", error: "Todavía no se pueden generar links en este entorno." });
  const verSocios = autorizado.contexto.permisos.includes("cuentasCorrientes.verSocios");
  const autor = (autorizado.usuario || autorizado.usuarioId).slice(0, 100);
  let c: ConexionPgNode183 | undefined;
  try {
    c = await deps.pool.connect();
    await c.query("BEGIN");
    await c.query("SELECT set_config('optima.empresa_id', $1, true)", [empresa]);
    const r = await crearLink(c, empresa, autor, verSocios, b.pago, nombre);
    await c.query("COMMIT");
    return json(res, 201, { ok: true, ...r, horas: HORAS_LINK });
  } catch (error) {
    if (c) { try { await c.query("ROLLBACK"); } catch { /* se descarta */ } }
    if (error instanceof Respuesta) return json(res, error.estado, { ok: false, error: error.message });
    console.error("Error al crear el link de firma:", error instanceof Error ? error.message : error);
    return json(res, 500, { ok: false, error: "No se pudo generar el link." });
  } finally {
    c?.release();
  }
}

// ---------------------------------------------------------------- página pública
const NO_VALIDO = "Este link no es válido. Pedí uno nuevo a quien te lo mandó.";

/** Busca y bloquea el link; controla que siga vigente. */
async function linkVigente(c: ConexionPgNode183, token: string) {
  const l = (await c.query(`SELECT id, pago_id, empresa_nombre, creado_por, vence_en::text AS vence_en,
      usado_en IS NOT NULL AS usado, reemplazado_en IS NOT NULL AS reemplazado, vence_en < now() AS vencido
    FROM optima_operativo.cc_firma_links WHERE token_hash = $1 FOR UPDATE`, [huellaToken(token)])).rows[0];
  if (!l) throw new Respuesta(404, NO_VALIDO);
  if (l.usado === true) throw new Respuesta(410, "Este recibo ya fue firmado con este link. ¡Gracias!");
  if (l.reemplazado === true) throw new Respuesta(410, "Este link fue reemplazado por uno más nuevo. Usá el último que te mandaron.");
  if (l.vencido === true) throw new Respuesta(410, "Este link venció. Pedí uno nuevo a quien te lo mandó.");
  return l;
}

export async function ejecutarFirmaRemota(c: ConexionPgNode183, empresa: string, cuerpo: Record<string, unknown>) {
  const l = await linkVigente(c, String(cuerpo.t));
  const pago = String(l.pago_id);
  const detalle = await leerPagoDetalle(c, pago, true);
  if (!detalle) throw new Respuesta(404, NO_VALIDO);
  if (detalle.estado !== "confirmado") throw new Respuesta(410, "Este recibo fue anulado: ya no se puede firmar.");
  if (detalle.firma) throw new Respuesta(410, "Este recibo ya está firmado.");
  if (cuerpo.accion === "ver") {
    // Para leer antes de firmar: sin datos internos (quién lo cargó, observaciones internas).
    const { firma: _f, creadoPor: _c, observacion: _o, cuentaId: _i, ...publico } = detalle;
    return { empresa: String(l.empresa_nombre), venceEn: String(l.vence_en), pago: publico };
  }
  const pedido = leerPedidoFirma({ pago, nombre: cuerpo.nombre, dni: cuerpo.dni ?? null, imagen: cuerpo.imagen });
  if (!pedido) throw new Respuesta(400, "Revisá tu nombre (mínimo 3 letras), el DNI (solo números) y la firma.");
  const firma = await ejecutarFirma(c, empresa, { id: `link:${String(l.id)}`, nombre: `A distancia (link de ${String(l.creado_por)})`.slice(0, 100) },
    true, pedido);
  await c.query(`UPDATE optima_operativo.cc_firma_links SET usado_en = now() WHERE id = $1`, [String(l.id)]);
  return { firma: { nombre: firma.nombre, tomadaEn: firma.tomadaEn, codigo: firma.codigo } };
}

export async function manejarFirmaRemota(req: VercelRequest, res: VercelResponse, deps: { pool: Pool }) {
  res.setHeader("X-Robots-Tag", "noindex");
  if (req.method !== "POST") return json(res, 405, { ok: false, error: "Método no permitido" });
  if (!esJson(req)) return json(res, 415, { ok: false, error: "Formato no admitido" });
  const b = req.body;
  const empresa = esObjeto(b) ? empresaDelToken(b.t) : null;
  const clavesOk = esObjeto(b) && (b.accion === "ver"
    ? Object.keys(b).every((k) => k === "accion" || k === "t")
    : b.accion === "firmar" && Object.keys(b).every((k) => ["accion", "t", "nombre", "dni", "imagen"].includes(k)));
  if (!empresa || !clavesOk) return json(res, 404, { ok: false, error: NO_VALIDO });
  if (!deps.pool.configurado()) return json(res, 503, { ok: false, error: "La firma a distancia no está disponible en este momento." });
  let c: ConexionPgNode183 | undefined;
  try {
    c = await deps.pool.connect();
    await c.query("BEGIN");
    await c.query("SELECT set_config('optima.empresa_id', $1, true)", [empresa]);
    const r = await ejecutarFirmaRemota(c, empresa, b as Record<string, unknown>);
    await c.query("COMMIT");
    return json(res, b.accion === "firmar" ? 201 : 200, { ok: true, ...r });
  } catch (error) {
    if (c) { try { await c.query("ROLLBACK"); } catch { /* se descarta */ } }
    if (error instanceof Respuesta) return json(res, error.estado, { ok: false, error: error.message });
    if (error instanceof Error && /cc_fir_una_por_pago/.test(error.message)) return json(res, 410, { ok: false, error: "Este recibo ya está firmado." });
    console.error("Error en la firma a distancia:", error instanceof Error ? error.message : error);
    return json(res, 500, { ok: false, error: "No se pudo completar. Probá de nuevo en un rato." });
  } finally {
    c?.release();
  }
}
