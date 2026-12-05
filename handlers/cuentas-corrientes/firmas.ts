/** OPTIMA · Cuentas Corrientes — firma electrónica en el momento de recibos y órdenes de pago.
 * POST /api/cuentas-corrientes?vista=cc-firma   { pago, nombre, dni|null, imagen }   (imagen = PNG en base64)
 * Reglas:
 *   - Permiso CARGAR. Empresa de la sesión; transacción con seguridad por fila.
 *   - Solo pagos confirmados; UNA firma por pago; una vez guardada no se cambia ni se borra
 *     (el usuario de escritura no tiene UPDATE ni DELETE sobre cc_firmas).
 *   - "Huella" SHA-256 calculada EN EL SERVIDOR con datos que ya no pueden cambiar:
 *     pago (número, sentido, fecha, total), sus medios, las aplicaciones existentes al firmar,
 *     el firmante y la propia imagen. Al leer el recibo se recalcula: si no coincide, se avisa.
 */
import { createHash } from "node:crypto";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import type { ConexionPgNode183, PoolPgNode183 } from "../../core/adaptador-pg-node-12c183.js";
import { esIdEmpresaEstable } from "../../lib/empresa-estable.js";

type Autorizado = {
  usuarioId: string;
  usuario?: string;
  contexto: { permisos: readonly string[]; empresa: { idEstable?: string } };
} | null;
export type DependenciasFirma = Readonly<{
  autorizar: (req: VercelRequest, res: VercelResponse) => Promise<Autorizado>;
  pool: PoolPgNode183 & { configurado(): boolean };
}>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
export const MAX_PNG = 204_800;

export type PedidoFirma = { pago: string; nombre: string; dni: string | null; png: Buffer };

/** Valida el pedido; la imagen tiene que ser un PNG real y chico. */
export function leerPedidoFirma(cuerpo: unknown): PedidoFirma | null {
  if (!cuerpo || typeof cuerpo !== "object" || Array.isArray(cuerpo)) return null;
  const c = cuerpo as Record<string, unknown>;
  const permitidas = ["pago", "nombre", "dni", "imagen"];
  if (!Object.keys(c).every((k) => permitidas.includes(k)) || !("pago" in c && "nombre" in c && "imagen" in c)) return null;
  if (typeof c.pago !== "string" || !UUID.test(c.pago)) return null;
  const nombre = typeof c.nombre === "string" ? c.nombre.trim().replace(/\s+/g, " ") : "";
  if (nombre.length < 3 || nombre.length > 120) return null;
  let dni: string | null = null;
  if (c.dni != null && c.dni !== "") {
    if (typeof c.dni !== "string") return null;
    dni = c.dni.replace(/[.\s-]/g, "");
    if (!/^\d{6,11}$/.test(dni)) return null;
  }
  if (typeof c.imagen !== "string" || c.imagen.length > Math.ceil(MAX_PNG * 4 / 3) + 4 || !BASE64.test(c.imagen)) return null;
  const png = Buffer.from(c.imagen, "base64");
  if (png.length < 100 || png.length > MAX_PNG || !png.subarray(0, 8).equals(PNG)) return null;
  return { pago: c.pago, nombre, dni, png };
}

/** Datos inmutables del recibo con los que se calcula la huella. */
export async function datosHuella(c: ConexionPgNode183, pago: string, hasta: string) {
  const p = (await c.query(`SELECT id, empresa_id, cuenta_id, sentido, numero, fecha::text AS fecha,
      round(total * 100)::bigint AS total FROM optima_operativo.cc_pagos WHERE id = $1`, [pago])).rows[0];
  if (!p) return null;
  const medios = (await c.query(`SELECT id, medio, round(importe * 100)::bigint AS importe, sucursal, referencia, detalle
    FROM optima_operativo.cc_pago_medios WHERE pago_id = $1 ORDER BY id`, [pago])).rows;
  const apls = (await c.query(`SELECT id, documento_id, round(importe * 100)::bigint AS importe
    FROM optima_operativo.cc_aplicaciones WHERE pago_id = $1 AND creado_en <= $2::timestamptz ORDER BY id`, [pago, hasta])).rows;
  return { p, medios, apls };
}

const t = (v: unknown) => (v === null || v === undefined ? null : String(v));
/** SHA-256 de un texto canónico (orden fijo de campos; importes en centavos). */
export function calcularHuella(d: NonNullable<Awaited<ReturnType<typeof datosHuella>>>,
  firmante: { nombre: string; dni: string | null }, png: Buffer): string {
  const canonico = JSON.stringify({
    v: 1,
    pago: [t(d.p.id), t(d.p.empresa_id), t(d.p.cuenta_id), t(d.p.sentido), t(d.p.numero), t(d.p.fecha), t(d.p.total)],
    medios: d.medios.map((m) => [t(m.id), t(m.medio), t(m.importe), t(m.sucursal), t(m.referencia), t(m.detalle)]),
    aplicaciones: d.apls.map((a) => [t(a.id), t(a.documento_id), t(a.importe)]),
    firmante: [firmante.nombre, firmante.dni],
    imagen: createHash("sha256").update(png).digest("hex"),
  });
  return createHash("sha256").update(canonico).digest("hex");
}

/** "ABCD-EF01-2345-6789": los primeros 16 caracteres de la huella, legibles. */
export const codigoControl = (huella: string) => huella.slice(0, 16).toUpperCase().match(/.{4}/g)!.join("-");

/** Lee la firma de un pago y la verifica recalculando la huella (se usa al mostrar el recibo). */
export async function leerFirmaVerificada(c: ConexionPgNode183, pago: string) {
  const f = (await c.query(`SELECT firmante_nombre, firmante_dni, replace(encode(imagen_png, 'base64'), E'\n', '') AS imagen, huella,
      tomada_por, tomada_en::text AS tomada_en FROM optima_operativo.cc_firmas WHERE pago_id = $1`, [pago])).rows[0];
  if (!f) return null;
  const datos = await datosHuella(c, pago, String(f.tomada_en));
  const png = Buffer.from(String(f.imagen).replace(/\s+/g, ""), "base64");
  const recalculada = datos ? calcularHuella(datos, { nombre: String(f.firmante_nombre), dni: t(f.firmante_dni) }, png) : "";
  return {
    nombre: String(f.firmante_nombre), dni: t(f.firmante_dni), imagen: png.toString("base64"),
    tomadaPor: String(f.tomada_por), tomadaEn: String(f.tomada_en),
    codigo: codigoControl(String(f.huella)), verificada: recalculada === String(f.huella),
  };
}

class Respuesta extends Error {
  readonly estado: number;
  constructor(estado: number, mensaje: string) { super(mensaje); this.estado = estado; }
}

export async function ejecutarFirma(c: ConexionPgNode183, empresa: string, autor: { id: string; nombre: string },
  verSocios: boolean, p: PedidoFirma) {
  const pago = (await c.query(`SELECT p.estado, cu.rol FROM optima_operativo.cc_pagos p
    JOIN optima_operativo.cc_cuentas cu ON cu.id = p.cuenta_id WHERE p.id = $1`, [p.pago])).rows[0];
  if (!pago || (pago.rol === "socio" && !verSocios)) throw new Respuesta(404, "No se encontró el pago");
  if (pago.estado !== "confirmado") throw new Respuesta(409, "No se puede firmar un pago anulado.");
  const yaFirmado = (await c.query(`SELECT 1 FROM optima_operativo.cc_firmas WHERE pago_id = $1`, [p.pago])).rows[0];
  if (yaFirmado) throw new Respuesta(409, "Este recibo ya está firmado. La firma no se puede reemplazar.");
  const ahora = String((await c.query("SELECT now()::text AS ahora")).rows[0].ahora);
  const datos = await datosHuella(c, p.pago, ahora);
  if (!datos) throw new Respuesta(404, "No se encontró el pago");
  const huella = calcularHuella(datos, { nombre: p.nombre, dni: p.dni }, p.png);
  await c.query(`INSERT INTO optima_operativo.cc_firmas (empresa_id, pago_id, firmante_nombre, firmante_dni, imagen_png, huella, tomada_por, tomada_en)
    VALUES ($1, $2, $3, $4, decode($5, 'base64'), $6, $7, $8::timestamptz)`,
  [empresa, p.pago, p.nombre, p.dni, p.png.toString("base64"), huella, autor.nombre, ahora]);
  await c.query(`INSERT INTO optima_operativo.cc_auditoria (empresa_id, tabla, registro_id, accion, usuario, despues, motivo)
    VALUES ($1, 'cc_pagos', $2, 'firma', $3, $4::jsonb, 'firma del recibo')`,
  [empresa, p.pago, autor.id, JSON.stringify({ firmante: p.nombre, dni: p.dni, huella, tomadaPor: autor.nombre })]);
  return { nombre: p.nombre, dni: p.dni, tomadaPor: autor.nombre, tomadaEn: ahora, codigo: codigoControl(huella) };
}

export async function manejarFirma(req: VercelRequest, res: VercelResponse, deps: DependenciasFirma) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ ok: false, error: "Método no permitido" });
  const tipo = String(req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  if (tipo !== "application/json") return res.status(415).json({ ok: false, error: "Formato no admitido" });
  const autorizado = await deps.autorizar(req, res);
  if (!autorizado) return;
  const empresa = autorizado.contexto.empresa.idEstable;
  if (!esIdEmpresaEstable(empresa)) return res.status(403).json({ ok: false, error: "La empresa no tiene identificador estable" });
  const pedido = leerPedidoFirma(req.body);
  if (!pedido) return res.status(400).json({ ok: false, error: "Datos inválidos: revisá el nombre (mínimo 3 letras), el DNI (solo números) y la firma." });
  if (!deps.pool.configurado()) {
    return res.status(503).json({ ok: false, codigo: "CC_ESCRITURA_NO_CONFIGURADA", error: "Todavía no se pueden guardar firmas en este entorno." });
  }
  const verSocios = autorizado.contexto.permisos.includes("cuentasCorrientes.verSocios");
  const autor = { id: autorizado.usuarioId, nombre: (autorizado.usuario || autorizado.usuarioId).slice(0, 100) };
  let c: ConexionPgNode183 | undefined;
  try {
    c = await deps.pool.connect();
    await c.query("BEGIN");
    await c.query("SELECT set_config('optima.empresa_id', $1, true)", [empresa]);
    const firma = await ejecutarFirma(c, empresa, autor, verSocios, pedido);
    await c.query("COMMIT");
    return res.status(201).json({ ok: true, firma });
  } catch (error) {
    if (c) { try { await c.query("ROLLBACK"); } catch { /* se descarta */ } }
    if (error instanceof Respuesta) return res.status(error.estado).json({ ok: false, error: error.message });
    if (error instanceof Error && /cc_fir_una_por_pago/.test(error.message)) {
      return res.status(409).json({ ok: false, error: "Este recibo ya está firmado. La firma no se puede reemplazar." });
    }
    console.error("Error al guardar la firma:", error instanceof Error ? error.message : error);
    return res.status(500).json({ ok: false, error: "No se pudo guardar la firma. No se guardó nada." });
  } finally {
    c?.release();
  }
}
