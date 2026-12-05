/** OPTIMA · Cuentas Corrientes — cartera de cheques y echeqs RECIBIDOS de clientes.
 * GET  /api/cuentas-corrientes?vista=cc-cheques           (permiso VER)  → lista + avisos (se arma en consulta.ts)
 * POST /api/cuentas-corrientes?vista=cc-cheque            (permiso CARGAR)
 *   { accion: "depositar", cheque, fecha }   { accion: "acreditar", cheque, fecha }
 *   { accion: "rechazar", cheque, motivo }   { accion: "volver_cartera", cheque, motivo }
 * Reglas: un cheque se puede depositar desde su fecha de cobro y hasta 30 días después (después "vence").
 * Entregar a un proveedor (endoso) se hace desde el pago; anularlo, anulando el cobro. La base controla los estados.
 */
import type { VercelRequest, VercelResponse } from "@vercel/node";
import type { ConexionPgNode183, PoolPgNode183 } from "../../core/adaptador-pg-node-12c183.js";
import { esIdEmpresaEstable } from "../../lib/empresa-estable.js";
import { fechaValida, hoyArgentina, Respuesta } from "./pagos.js";

type Autorizado = {
  usuarioId: string;
  usuario?: string;
  contexto: { permisos: readonly string[]; empresa: { idEstable?: string } };
} | null;

export const DIAS_PARA_DEPOSITAR = 30;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const esObjeto = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Suma días a "AAAA-MM-DD" sin problemas de huso horario. */
export function sumarDias(iso: string, dias: number): string {
  const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + dias); return d.toISOString().slice(0, 10);
}

export type ChequeRecibido = {
  id: string; tipo: "cheque" | "echeq"; numero: string; banco: string; librador: string; importe: number;
  fechaRecibido: string; fechaCobro: string; vence: string; estado: string; depositadoEn: string | null; acreditadoEn: string | null;
  motivo: string | null; cliente: string; cuentaId: string; cobroNumero: number | null; entregadoA: string | null;
};
export type AvisoCheques = { cantidad: number; total: number };
export type AvisosCheques = {
  paraDepositarHoy: AvisoCheques; proximos7: AvisoCheques; porVencer7: AvisoCheques; vencidos: AvisoCheques;
  enCartera: AvisoCheques; depositados: AvisoCheques;
};

const aviso = (l: readonly ChequeRecibido[]): AvisoCheques => ({ cantidad: l.length, total: l.reduce((s, c) => s + c.importe, 0) });

/** Arma la lista y los avisos a la fecha "hoy" (AAAA-MM-DD, hora de Argentina). */
export function armarCheques(filas: readonly Record<string, unknown>[], hoy: string): { cheques: ChequeRecibido[]; avisos: AvisosCheques } {
  const f10 = (v: unknown) => (v == null ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));
  const cheques = filas.map((f) => {
    const fechaCobro = f10(f.fecha_cobro)!;
    return {
      id: String(f.id), tipo: f.tipo === "echeq" ? "echeq" : "cheque", numero: String(f.numero), banco: String(f.banco),
      librador: String(f.librador), importe: Number(f.importe), fechaRecibido: f10(f.fecha_recibido)!, fechaCobro,
      vence: sumarDias(fechaCobro, DIAS_PARA_DEPOSITAR), estado: String(f.estado), depositadoEn: f10(f.depositado_en),
      acreditadoEn: f10(f.acreditado_en), motivo: f.motivo_estado == null ? null : String(f.motivo_estado),
      cliente: String(f.cliente), cuentaId: String(f.cuenta_id), cobroNumero: f.cobro_numero == null ? null : Number(f.cobro_numero),
      entregadoA: f.entregado_a == null ? null : String(f.entregado_a),
    } satisfies ChequeRecibido;
  });
  const cartera = cheques.filter((c) => c.estado === "en_cartera");
  const en7 = sumarDias(hoy, 7);
  return {
    cheques,
    avisos: {
      // Ya se pueden depositar (llegó su fecha) y todavía no vencieron.
      paraDepositarHoy: aviso(cartera.filter((c) => c.fechaCobro <= hoy && c.vence >= hoy)),
      // Llegan a su fecha de cobro en la próxima semana.
      proximos7: aviso(cartera.filter((c) => c.fechaCobro > hoy && c.fechaCobro <= en7)),
      // "Tenés N cheques que vencen en una semana": el plazo de 30 días para depositar termina en 7 días o menos.
      porVencer7: aviso(cartera.filter((c) => c.vence >= hoy && c.vence <= en7)),
      vencidos: aviso(cartera.filter((c) => c.vence < hoy)),
      enCartera: aviso(cartera),
      depositados: aviso(cheques.filter((c) => c.estado === "depositado")),
    },
  };
}

/** Cheques vigentes (en cartera o depositados) y los que cambiaron en los últimos 90 días. */
export const SQL_CHEQUES = `
SELECT ch.id, ch.tipo, ch.numero, ch.banco, ch.librador, round(ch.importe * 100)::bigint AS importe, ch.fecha_recibido, ch.fecha_cobro,
  ch.estado, ch.depositado_en, ch.acreditado_en, ch.motivo_estado, ch.cuenta_id, t.nombre AS cliente, p.numero AS cobro_numero,
  (SELECT t2.nombre FROM optima_operativo.cc_pago_medios m2 JOIN optima_operativo.cc_pagos p2 ON p2.id = m2.pago_id
     JOIN optima_operativo.cc_cuentas c2 ON c2.id = p2.cuenta_id JOIN optima_operativo.cc_terceros t2 ON t2.id = c2.tercero_id
    WHERE m2.id = ch.entregado_medio_id) AS entregado_a
FROM optima_operativo.cc_cheques_recibidos ch
JOIN optima_operativo.cc_cuentas c ON c.id = ch.cuenta_id
JOIN optima_operativo.cc_terceros t ON t.id = c.tercero_id
JOIN optima_operativo.cc_pago_medios m ON m.id = ch.pago_medio_id
JOIN optima_operativo.cc_pagos p ON p.id = m.pago_id
WHERE ch.estado IN ('en_cartera', 'depositado') OR coalesce(ch.estado_cambiado_en, ch.creado_en) > now() - interval '90 days'
ORDER BY ch.fecha_cobro, t.nombre, ch.numero`;

export type PedidoCheque =
  | { accion: "depositar"; cheque: string; fecha: string }
  | { accion: "acreditar"; cheque: string; fecha: string }
  | { accion: "rechazar"; cheque: string; motivo: string }
  | { accion: "volver_cartera"; cheque: string; motivo: string };

export function leerPedidoCheque(c: unknown): PedidoCheque | string | null {
  if (!esObjeto(c) || typeof c.cheque !== "string" || !UUID.test(c.cheque)) return null;
  if (c.accion === "depositar" || c.accion === "acreditar") {
    if (Object.keys(c).some((k) => !["accion", "cheque", "fecha"].includes(k)) || !fechaValida(c.fecha)) return null;
    return { accion: c.accion, cheque: c.cheque, fecha: c.fecha };
  }
  if (c.accion === "rechazar" || c.accion === "volver_cartera") {
    if (Object.keys(c).some((k) => !["accion", "cheque", "motivo"].includes(k)) || typeof c.motivo !== "string") return null;
    const motivo = c.motivo.trim().replace(/\s+/g, " ");
    if (motivo.length < 5 || motivo.length > 300) return "El motivo tiene que tener al menos 5 caracteres.";
    return { accion: c.accion, cheque: c.cheque, motivo };
  }
  return null;
}

export async function ejecutarCheque(c: ConexionPgNode183, empresa: string, autor: { id: string; nombre: string }, p: PedidoCheque, hoy: string) {
  const ch = (await c.query(`SELECT id, numero, estado, fecha_cobro::text AS fecha_cobro, depositado_en::text AS depositado_en
    FROM optima_operativo.cc_cheques_recibidos WHERE id = $1 FOR UPDATE`, [p.cheque])).rows[0];
  if (!ch) throw new Respuesta(404, "No se encontró el cheque.");
  const estado = String(ch.estado), numero = String(ch.numero);
  let nuevo: string;
  if (p.accion === "depositar") {
    if (estado !== "en_cartera") throw new Respuesta(409, `El cheque ${numero} no está en la cartera.`);
    if (p.fecha > hoy) throw new Respuesta(400, "La fecha de depósito no puede ser posterior a hoy.");
    if (p.fecha < String(ch.fecha_cobro).slice(0, 10)) throw new Respuesta(400, `El cheque ${numero} recién se puede depositar desde su fecha de cobro.`);
    await c.query(`UPDATE optima_operativo.cc_cheques_recibidos SET estado = 'depositado', depositado_en = $2, estado_cambiado_por = $3 WHERE id = $1`,
      [p.cheque, p.fecha, autor.nombre]);
    nuevo = "depositado";
  } else if (p.accion === "acreditar") {
    if (estado !== "depositado") throw new Respuesta(409, `El cheque ${numero} no está depositado.`);
    if (p.fecha > hoy) throw new Respuesta(400, "La fecha de acreditación no puede ser posterior a hoy.");
    if (ch.depositado_en && p.fecha < String(ch.depositado_en).slice(0, 10)) throw new Respuesta(400, "La acreditación no puede ser anterior al depósito.");
    await c.query(`UPDATE optima_operativo.cc_cheques_recibidos SET estado = 'acreditado', acreditado_en = $2, estado_cambiado_por = $3 WHERE id = $1`,
      [p.cheque, p.fecha, autor.nombre]);
    nuevo = "acreditado";
  } else if (p.accion === "rechazar") {
    if (!["en_cartera", "depositado", "entregado"].includes(estado)) throw new Respuesta(409, `El cheque ${numero} no se puede marcar como rechazado.`);
    await c.query(`UPDATE optima_operativo.cc_cheques_recibidos SET estado = 'rechazado', motivo_estado = $2, estado_cambiado_por = $3 WHERE id = $1`,
      [p.cheque, p.motivo, autor.nombre]);
    nuevo = "rechazado";
  } else {
    if (estado !== "depositado") throw new Respuesta(409, `Solo un cheque depositado vuelve a la cartera desde acá (el entregado vuelve anulando el pago).`);
    await c.query(`UPDATE optima_operativo.cc_cheques_recibidos SET estado = 'en_cartera', motivo_estado = $2, estado_cambiado_por = $3 WHERE id = $1`,
      [p.cheque, p.motivo, autor.nombre]);
    nuevo = "en_cartera";
  }
  await c.query(`INSERT INTO optima_operativo.cc_auditoria (empresa_id, tabla, registro_id, accion, usuario, antes, despues, motivo)
    VALUES ($1, 'cc_cheques_recibidos', $2, 'modificacion', $3, $4::jsonb, $5::jsonb, $6)`,
  [empresa, p.cheque, autor.id, JSON.stringify({ estado }),
    JSON.stringify({ estado: nuevo, ...(p.accion === "depositar" || p.accion === "acreditar" ? { fecha: p.fecha } : {}) }),
    p.accion === "rechazar" || p.accion === "volver_cartera" ? p.motivo : `cheque ${nuevo}`]);
  return { cheque: p.cheque, estado: nuevo };
}

export async function manejarCheque(req: VercelRequest, res: VercelResponse, deps: {
  autorizar: (req: VercelRequest, res: VercelResponse) => Promise<Autorizado>; pool: PoolPgNode183 & { configurado(): boolean }; hoy?: () => string;
}) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ ok: false, error: "Método no permitido" });
  if (String(req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase() !== "application/json") {
    return res.status(415).json({ ok: false, error: "Formato no admitido" });
  }
  const autorizado = await deps.autorizar(req, res);
  if (!autorizado) return;
  const empresa = autorizado.contexto.empresa.idEstable;
  if (!esIdEmpresaEstable(empresa)) return res.status(403).json({ ok: false, error: "La empresa no tiene identificador estable" });
  const pedido = leerPedidoCheque(req.body);
  if (typeof pedido === "string") return res.status(400).json({ ok: false, error: pedido });
  if (!pedido) return res.status(400).json({ ok: false, error: "Datos inválidos" });
  if (!deps.pool.configurado()) return res.status(503).json({ ok: false, codigo: "CC_ESCRITURA_NO_CONFIGURADA", error: "Todavía no se pueden modificar cheques en este entorno." });
  const autor = { id: autorizado.usuarioId, nombre: (autorizado.usuario || autorizado.usuarioId).slice(0, 100) };
  let c: ConexionPgNode183 | undefined;
  try {
    c = await deps.pool.connect();
    await c.query("BEGIN");
    await c.query("SELECT set_config('optima.empresa_id', $1, true)", [empresa]);
    const r = await ejecutarCheque(c, empresa, autor, pedido, (deps.hoy ?? hoyArgentina)());
    await c.query("COMMIT");
    return res.status(200).json({ ok: true, ...r });
  } catch (error) {
    if (c) { try { await c.query("ROLLBACK"); } catch { /* se descarta */ } }
    if (error instanceof Respuesta) return res.status(error.estado).json(error.cuerpo);
    if (error instanceof Error && /Cambio de estado de cheque/.test(error.message)) return res.status(409).json({ ok: false, error: "Ese cambio de estado no está permitido." });
    console.error("Error en cheques recibidos:", error instanceof Error ? error.message : error);
    return res.status(500).json({ ok: false, error: "No se pudo guardar. No se guardó nada." });
  } finally {
    c?.release();
  }
}
