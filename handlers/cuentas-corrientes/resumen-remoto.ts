/** OPTIMA · Cuentas Corrientes — mandar el RESUMEN DE CUENTA con un link (por WhatsApp).
 * POST /api/cuentas-corrientes?vista=cc-resumen-link     { cuenta, desde, hasta, empresaNombre }   (permiso EXPORTAR)
 *   → link que vale 7 días; se puede abrir varias veces.
 * POST /api/cuentas-corrientes?vista=cc-resumen-remoto   PÚBLICO (sin sesión): lo usa la página resumen.html
 *   { t } → el resumen armado con EXACTAMENTE el mismo código que el PDF de la ficha.
 * Seguridad: igual que el link de firma (código de 256 bits, en la base solo su huella, empresa adelante para la RLS,
 * el código viaja en el cuerpo y no en la dirección). Solo salen observaciones marcadas "para el cliente".
 */
import type { VercelRequest, VercelResponse } from "@vercel/node";
import type { ConexionPgNode183, PoolPgNode183 } from "../../core/adaptador-pg-node-12c183.js";
import { esIdEmpresaEstable } from "../../lib/empresa-estable.js";
import { fechaValida, Respuesta } from "./pagos.js";
import { crearToken, empresaDelToken, huellaToken } from "./firma-remota.js";
import { leerFichaCuenta } from "./consulta.js";
import { armarResumen, htmlResumen } from "../../src/modules/cuentas-corrientes/resumen-cuenta.js";

type Autorizado = {
  usuarioId: string;
  usuario?: string;
  contexto: { permisos: readonly string[]; empresa: { idEstable?: string } };
} | null;
type Pool = PoolPgNode183 & { configurado(): boolean };

export const DIAS_LINK_RESUMEN = 7;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NO_VALIDO = "Este link no es válido. Pedí uno nuevo a quien te lo mandó.";
const esObjeto = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const esJson = (req: VercelRequest) => String(req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase() === "application/json";
function json(res: VercelResponse, estado: number, cuerpo: Record<string, unknown>) {
  res.setHeader("Cache-Control", "no-store");
  return res.status(estado).json(cuerpo);
}

export async function crearLinkResumen(c: ConexionPgNode183, empresa: string, autor: string, verSocios: boolean,
  p: { cuenta: string; desde: string; hasta: string; empresaNombre: string }) {
  const cuenta = (await c.query(`SELECT rol, activa FROM optima_operativo.cc_cuentas WHERE id = $1`, [p.cuenta])).rows[0];
  if (!cuenta || cuenta.activa !== true || (cuenta.rol === "socio" && !verSocios)) throw new Respuesta(404, "No se encontró la cuenta");
  if (cuenta.rol === "socio") throw new Respuesta(400, "Las cuentas de socio no tienen resumen para enviar.");
  const { token, hash } = crearToken(empresa);
  const venceEn = String((await c.query(`INSERT INTO optima_operativo.cc_resumen_links
      (empresa_id, cuenta_id, token_hash, empresa_nombre, desde, hasta, vence_en, creado_por)
      VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(days => $7), $8) RETURNING vence_en::text AS v`,
  [empresa, p.cuenta, hash, p.empresaNombre, p.desde, p.hasta, DIAS_LINK_RESUMEN, autor])).rows[0].v);
  return { token, venceEn };
}

export async function manejarLinkResumen(req: VercelRequest, res: VercelResponse, deps: {
  autorizar: (req: VercelRequest, res: VercelResponse) => Promise<Autorizado>; pool: Pool; hoy?: () => string;
}) {
  if (req.method !== "POST") return json(res, 405, { ok: false, error: "Método no permitido" });
  if (!esJson(req)) return json(res, 415, { ok: false, error: "Formato no admitido" });
  const autorizado = await deps.autorizar(req, res);
  if (!autorizado) return;
  const empresa = autorizado.contexto.empresa.idEstable;
  if (!esIdEmpresaEstable(empresa)) return json(res, 403, { ok: false, error: "La empresa no tiene identificador estable" });
  const b = req.body;
  const nombre = esObjeto(b) && typeof b.empresaNombre === "string" ? b.empresaNombre.trim().replace(/\s+/g, " ").slice(0, 120) : "";
  if (!esObjeto(b) || Object.keys(b).some((k) => !["cuenta", "desde", "hasta", "empresaNombre"].includes(k)) ||
    typeof b.cuenta !== "string" || !UUID.test(b.cuenta) || !fechaValida(b.desde) || !fechaValida(b.hasta) || !nombre) {
    return json(res, 400, { ok: false, error: "Datos inválidos" });
  }
  if ((b.desde as string) > (b.hasta as string)) return json(res, 400, { ok: false, error: "\"Desde\" tiene que ser anterior o igual a \"hasta\"." });
  if (Date.parse(b.hasta as string) - Date.parse(b.desde as string) > 400 * 86_400_000) return json(res, 400, { ok: false, error: "El período puede ser de hasta 13 meses." });
  if (!deps.pool.configurado()) return json(res, 503, { ok: false, codigo: "CC_ESCRITURA_NO_CONFIGURADA", error: "Todavía no se pueden generar links en este entorno." });
  const verSocios = autorizado.contexto.permisos.includes("cuentasCorrientes.verSocios");
  const autor = (autorizado.usuario || autorizado.usuarioId).slice(0, 100);
  let c: ConexionPgNode183 | undefined;
  try {
    c = await deps.pool.connect();
    await c.query("BEGIN");
    await c.query("SELECT set_config('optima.empresa_id', $1, true)", [empresa]);
    const r = await crearLinkResumen(c, empresa, autor, verSocios,
      { cuenta: b.cuenta, desde: b.desde as string, hasta: b.hasta as string, empresaNombre: nombre });
    await c.query("COMMIT");
    return json(res, 201, { ok: true, ...r, dias: DIAS_LINK_RESUMEN });
  } catch (error) {
    if (c) { try { await c.query("ROLLBACK"); } catch { /* se descarta */ } }
    if (error instanceof Respuesta) return json(res, error.estado, { ok: false, error: error.message });
    console.error("Error al crear el link de resumen:", error instanceof Error ? error.message : error);
    return json(res, 500, { ok: false, error: "No se pudo generar el link." });
  } finally {
    c?.release();
  }
}

/** Arma el HTML del resumen para un link vigente (dentro de una transacción ya abierta con la empresa del link). */
export async function resumenDelLink(c: ConexionPgNode183, token: string, emitido: string) {
  const l = (await c.query(`SELECT cuenta_id, empresa_nombre, desde::text AS desde, hasta::text AS hasta, vence_en < now() AS vencido
    FROM optima_operativo.cc_resumen_links WHERE token_hash = $1`, [huellaToken(token)])).rows[0];
  if (!l) throw new Respuesta(404, NO_VALIDO);
  if (l.vencido === true) throw new Respuesta(410, "Este link venció. Pedí uno nuevo a quien te lo mandó.");
  const ficha = await leerFichaCuenta(c, String(l.cuenta_id), false);
  if (!ficha) throw new Respuesta(404, NO_VALIDO);
  const datos = armarResumen(ficha as never, String(l.empresa_nombre), String(l.desde).slice(0, 10), String(l.hasta).slice(0, 10), emitido);
  return { html: htmlResumen(datos), cuenta: datos.cuenta };
}

export async function manejarResumenRemoto(req: VercelRequest, res: VercelResponse, deps: { pool: Pool; hoy: () => string }) {
  res.setHeader("X-Robots-Tag", "noindex");
  if (req.method !== "POST") return json(res, 405, { ok: false, error: "Método no permitido" });
  if (!esJson(req)) return json(res, 415, { ok: false, error: "Formato no admitido" });
  const b = req.body;
  const empresa = esObjeto(b) && Object.keys(b).length === 1 ? empresaDelToken(b.t) : null;
  if (!empresa) return json(res, 404, { ok: false, error: NO_VALIDO });
  if (!deps.pool.configurado()) return json(res, 503, { ok: false, error: "El resumen no está disponible en este momento." });
  let c: ConexionPgNode183 | undefined;
  try {
    c = await deps.pool.connect();
    await c.query("BEGIN READ ONLY");
    await c.query("SELECT set_config('optima.empresa_id', $1, true)", [empresa]);
    const r = await resumenDelLink(c, String((b as Record<string, unknown>).t), deps.hoy());
    await c.query("COMMIT");
    return json(res, 200, { ok: true, ...r });
  } catch (error) {
    if (c) { try { await c.query("ROLLBACK"); } catch { /* se descarta */ } }
    if (error instanceof Respuesta) return json(res, error.estado, { ok: false, error: error.message });
    console.error("Error en el resumen por link:", error instanceof Error ? error.message : error);
    return json(res, 500, { ok: false, error: "No se pudo abrir el resumen. Probá de nuevo en un rato." });
  } finally {
    c?.release();
  }
}
