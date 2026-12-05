/** OPTIMA · Cuentas Corrientes — leer un comprobante desde una FOTO (IA + QR de ARCA).
 * POST /api/cuentas-corrientes?vista=cc-documento-lectura   (permiso CARGAR)
 *   { cuenta, imagen (base64), mime, qrTexto|null }
 *   → { propuesta, avisos, lectura }   (NO guarda nada: la persona revisa y confirma en el formulario)
 * Orden de confianza:
 *   1) QR de ARCA (exacto): CUIT del emisor, punto de venta, número, tipo, fecha e importe total.
 *   2) IA (Gemini): desglose de impuestos, vencimiento, categoría y lo que el QR no trae.
 *   3) OPTIMA controla que el desglose sume el total y que el CUIT coincida con la cuenta; si no, avisa.
 * La clave de la IA vive solo en Vercel (OPTIMA_IA_GEMINI_KEY); nunca se muestra ni se registra.
 */
import type { VercelRequest, VercelResponse } from "@vercel/node";
import type { ConexionPgNode183, PoolPgNode183 } from "../../core/adaptador-pg-node-12c183.js";
import { esIdEmpresaEstable } from "../../lib/empresa-estable.js";
import { claseComprobante, leerQrArca, numeroDelQr, type DatosQrArca } from "../../src/modules/cuentas-corrientes/qr-arca.js";
import { CAMPOS_DESGLOSE, cuitValido } from "./documentos.js";
import { Respuesta } from "./pagos.js";
import { leerImagen } from "./imagenes.js";

type Autorizado = {
  usuarioId: string;
  usuario?: string;
  contexto: { permisos: readonly string[]; empresa: { idEstable?: string } };
} | null;
type Campo = typeof CAMPOS_DESGLOSE[number];

export const MODELO_POR_DEFECTO = "gemini-4-hydrogen";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const esObjeto = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

// ---------------------------------------------------------------- pedido a Gemini
const ESQUEMA = {
  type: "object",
  properties: {
    tipo_comprobante: { type: "string", enum: ["factura", "nota_credito", "nota_debito", "remito", "otro"] },
    letra: { type: ["string", "null"], description: "A, B, C o M; null si no figura" },
    punto_venta: { type: ["string", "null"] },
    numero: { type: ["string", "null"] },
    fecha_emision: { type: ["string", "null"], description: "AAAA-MM-DD" },
    vencimiento_pago: { type: ["string", "null"], description: "AAAA-MM-DD. Fecha de vencimiento del PAGO. NO es el vencimiento del CAE." },
    cuit_emisor: { type: ["string", "null"] },
    razon_social_emisor: { type: ["string", "null"] },
    cuit_receptor: { type: ["string", "null"] },
    total: { type: ["number", "null"], description: "En pesos, con decimales" },
    neto_gravado: { type: ["number", "null"] },
    no_gravado_exento: { type: ["number", "null"] },
    iva_21: { type: ["number", "null"] },
    iva_10_5: { type: ["number", "null"] },
    iva_27: { type: ["number", "null"] },
    percepcion_iva: { type: ["number", "null"] },
    percepcion_iibb: { type: ["number", "null"] },
    otros_impuestos: { type: ["number", "null"] },
    iva_discriminado: { type: "boolean" },
    categoria_sugerida: { type: ["string", "null"], enum: ["bienes_de_cambio", "gastos", "activos", null] },
    dudas: { type: ["string", "null"], description: "Partes ilegibles o dudosas, en castellano, una frase" },
  },
  required: ["tipo_comprobante", "total", "iva_discriminado"],
} as const;

export function instrucciones(rol: string, qr: DatosQrArca | null): string {
  return [
    "Sos un asistente contable argentino. Leé la foto de este comprobante y devolvé SOLO el JSON pedido.",
    "Reglas:",
    "- Copiá los datos tal como figuran. Si un dato no se ve o no estás seguro, poné null y explicalo en \"dudas\". Nunca inventes.",
    "- Importes en pesos con decimales (ej. 12100.50), sin separador de miles.",
    "- vencimiento_pago es la fecha en que vence el PAGO del comprobante. No uses la fecha de vencimiento del CAE.",
    "- Si el IVA no está discriminado (facturas B o C, tickets), poné iva_discriminado = false, los IVA en null y el total en no_gravado_exento.",
    "- neto_gravado + no_gravado_exento + todos los IVA + percepciones + otros_impuestos tiene que dar el total.",
    "- categoria_sugerida: bienes_de_cambio si es mercadería para revender; gastos si es un servicio o consumo; activos si es un bien de uso (heladera, computadora, vehículo).",
    `- El comprobante pertenece a la cuenta de un ${rol === "cliente" ? "CLIENTE (lo emitimos nosotros)" : rol === "proveedor" ? "PROVEEDOR (lo emitió el proveedor)" : "tercero vinculado"}.`,
    qr ? `- El código QR del comprobante ya fue leído y dice: CUIT emisor ${qr.cuitEmisor}, punto de venta ${qr.puntoVenta}, número ${qr.numero}, fecha ${qr.fecha}, total ${(qr.importe / 100).toFixed(2)} ${qr.moneda}. Usalo como referencia.` : "",
  ].filter(Boolean).join("\n");
}

export function armarPedidoGemini(modelo: string, imagenB64: string, mime: string, rol: string, qr: DatosQrArca | null) {
  return {
    model: modelo,
    input: [
      { type: "text", text: instrucciones(rol, qr) },
      { type: "image", data: imagenB64, mime_type: mime },
    ],
    response_format: { type: "text", mime_type: "application/json", schema: ESQUEMA },
  };
}

/** Saca el texto de la respuesta de Gemini (formato "interactions"; acepta las dos formas documentadas). */
export function textoDeRespuesta(r: unknown): string | null {
  if (!esObjeto(r)) return null;
  if (typeof r.output_text === "string") return r.output_text;
  const pasos = Array.isArray(r.steps) ? r.steps : Array.isArray(r.outputs) ? r.outputs : null;
  if (pasos) {
    for (let i = pasos.length - 1; i >= 0; i--) {
      const p = pasos[i];
      if (esObjeto(p) && typeof p.text === "string") return p.text;
      const contenido = esObjeto(p) && Array.isArray(p.content) ? p.content : [];
      for (const c of contenido) if (esObjeto(c) && typeof c.text === "string") return c.text;
    }
  }
  return null;
}

/** El JSON que devolvió la IA (tolera texto alrededor o bloques ```json). */
export function jsonDeTexto(t: string): Record<string, unknown> | null {
  const i = t.indexOf("{"), j = t.lastIndexOf("}");
  if (i < 0 || j <= i) return null;
  try { const o = JSON.parse(t.slice(i, j + 1)); return esObjeto(o) ? o : null; } catch { return null; }
}

// ---------------------------------------------------------------- propuesta para el formulario
export type Propuesta = {
  tipo: string | null; lado: "emitida" | "recibida" | null; numero: string | null; fecha: string | null; vencimiento: string | null;
  importe: number | null; desglose: Partial<Record<Campo, number>>; categoria: string | null;
  fuentes: { numero: "qr" | "ia" | null; fecha: "qr" | "ia" | null; importe: "qr" | "ia" | null };
};
const soloDigitos = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v).replace(/\D/g, "") : "");
const centavos = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v.replace(/\s/g, "")) : NaN;
  return Number.isFinite(n) && n >= 0 && n < 1e12 ? Math.round(n * 100) : null;
};
const fechaOk = (v: unknown): string | null => {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const d = new Date(`${v}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v && v >= "2000-01-01" && v <= "2099-12-31" ? v : null;
};
const fmt = (c: number) => (c / 100).toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Combina el QR (exacto) con lo que leyó la IA y controla todo. No confía en la IA para nada que no pueda verificar. */
export function armarPropuesta(rol: string, cuitCuenta: string | null, qr: DatosQrArca | null, ia: Record<string, unknown> | null):
  { propuesta: Propuesta; avisos: string[] } {
  const avisos: string[] = [];
  const clase = qr ? claseComprobante(qr.tipoCmp).clase
    : ia && ["factura", "nota_credito", "nota_debito", "remito", "otro"].includes(String(ia.tipo_comprobante)) ? String(ia.tipo_comprobante) : null;
  const cuitEmisor = qr?.cuitEmisor ?? (ia ? soloDigitos(ia.cuit_emisor) : "");
  // Lado: lo emitimos nosotros o lo recibimos. En cliente/proveedor lo dice la cuenta; en vinculada, el CUIT del emisor.
  const lado: "emitida" | "recibida" | null = rol === "cliente" ? "emitida" : rol === "proveedor" ? "recibida"
    : cuitCuenta && cuitEmisor ? (cuitEmisor === cuitCuenta ? "recibida" : "emitida") : null;
  let tipo: string | null = null;
  if (clase === "factura") tipo = lado === "emitida" ? "factura_emitida" : lado === "recibida" ? "factura_recibida" : null;
  else if (clase === "nota_credito" || clase === "nota_debito") tipo = clase;
  else if (clase === "remito") tipo = lado === "emitida" ? "remito_emitido" : lado === "recibida" ? "remito_recibido" : null;
  else if (clase === "otro" && rol === "proveedor") tipo = "comprobante_recibido";
  if (rol === "socio") { tipo = null; avisos.push("Las cuentas de socio no llevan facturas: revisá el tipo."); }

  let numero: string | null = null, fuenteNumero: Propuesta["fuentes"]["numero"] = null;
  if (qr) { numero = numeroDelQr(qr); fuenteNumero = "qr"; }
  else if (ia) {
    const pv = soloDigitos(ia.punto_venta), nro = soloDigitos(ia.numero);
    if (pv && nro && pv.length <= 5 && nro.length <= 8 && Number(nro) > 0) { numero = `${pv.padStart(4, "0")}-${nro.padStart(8, "0")}`; fuenteNumero = "ia"; }
  }
  const fecha = qr ? qr.fecha : fechaOk(ia?.fecha_emision);
  let vencimiento = fechaOk(ia?.vencimiento_pago);
  if (vencimiento && fecha && vencimiento < fecha) { avisos.push("El vencimiento que se leyó es anterior a la fecha: no se completó."); vencimiento = null; }

  let importe: number | null = null, fuenteImporte: Propuesta["fuentes"]["importe"] = null;
  if (qr && qr.moneda === "PES") { importe = qr.importe; fuenteImporte = "qr"; }
  else {
    if (qr) avisos.push(`El comprobante está en ${qr.moneda} (cotización ${qr.cotizacion}): revisá el importe en pesos.`);
    const t = centavos(ia?.total); if (t) { importe = t; fuenteImporte = "ia"; }
  }

  const desglose: Partial<Record<Campo, number>> = {};
  const mapa: Array<[Campo, string]> = [["subtotal", "neto_gravado"], ["no_gravado", "no_gravado_exento"], ["iva_21", "iva_21"], ["iva_10_5", "iva_10_5"],
    ["iva_27", "iva_27"], ["perc_iva", "percepcion_iva"], ["perc_iibb", "percepcion_iibb"], ["otros_impuestos", "otros_impuestos"]];
  if (ia) for (const [k, origen] of mapa) { const c = centavos(ia[origen]); if (c) desglose[k] = c; }
  const suma = Object.values(desglose).reduce((s, n) => s + (n ?? 0), 0);
  if (importe && suma && suma !== importe) {
    const dif = Math.abs(suma - importe);
    if (dif <= 5) {
      // Diferencia de redondeo (hasta 5 centavos). Primero se busca el IVA que no coincide con su alícuota sobre el neto
      // (ahí está el error); si no se encuentra, se ajusta el renglón más grande, como hacen los sistemas de facturación.
      const delta = importe - suma;
      const alicuotas: Array<[Campo, number]> = [["iva_21", 0.21], ["iva_10_5", 0.105], ["iva_27", 0.27]];
      const neto = desglose.subtotal ?? 0;
      const iva = alicuotas.find(([k, a]) => desglose[k] != null && neto > 0 && Math.round(neto * a) === (desglose[k] ?? 0) + delta);
      const campo = iva ? iva[0] : (Object.entries(desglose) as Array<[Campo, number]>).sort((x, y) => y[1] - x[1])[0][0];
      desglose[campo] = (desglose[campo] ?? 0) + delta;
    } else avisos.push(`El desglose leído suma $ ${fmt(suma)} y el total es $ ${fmt(importe)}: revisalo antes de guardar.`);
  }
  if (ia && ia.iva_discriminado === false) avisos.push("El IVA no está discriminado (factura B, C o ticket): todo quedó como no gravado.");

  // El CUIT tiene que ser el de la cuenta: proveedor → emisor; cliente → receptor.
  if (cuitCuenta && cuitValido(cuitCuenta)) {
    const otro = rol === "cliente" ? (qr?.docReceptor ?? (ia ? soloDigitos(ia.cuit_receptor) : "")) : rol === "proveedor" ? cuitEmisor : "";
    if (otro && /^\d{11}$/.test(otro) && otro !== cuitCuenta) {
      avisos.push(`Ojo: el comprobante es del CUIT ${otro} y la cuenta es del CUIT ${cuitCuenta}. ¿Es la cuenta correcta?`);
    }
  }
  if (!qr) avisos.push("No se pudo leer el código QR: revisá con cuidado número, fecha e importe.");
  if (!ia) avisos.push("La IA no pudo leer la foto: completá a mano lo que falte.");
  if (ia && typeof ia.dudas === "string" && ia.dudas.trim()) avisos.push(`La IA avisa: ${ia.dudas.trim().slice(0, 300)}`);
  const categoria = ia && ["bienes_de_cambio", "gastos", "activos"].includes(String(ia.categoria_sugerida))
    && ["factura_recibida", "remito_recibido", "comprobante_recibido"].includes(tipo ?? "") ? String(ia.categoria_sugerida) : null;
  return {
    propuesta: { tipo, lado: tipo === "nota_credito" || tipo === "nota_debito" ? lado : null, numero, fecha, vencimiento, importe,
      desglose, categoria, fuentes: { numero: fuenteNumero, fecha: qr ? "qr" : fecha ? "ia" : null, importe: fuenteImporte } },
    avisos,
  };
}

// ---------------------------------------------------------------- llamada
export type DependenciasLectura = Readonly<{
  autorizar: (req: VercelRequest, res: VercelResponse) => Promise<Autorizado>;
  pool: PoolPgNode183 & { configurado(): boolean };
  clave: () => string | undefined;
  modelo: () => string;
  llamar?: typeof fetch;
}>;

export async function preguntarAGemini(deps: Pick<DependenciasLectura, "clave" | "modelo" | "llamar">, imagenB64: string, mime: string,
  rol: string, qr: DatosQrArca | null): Promise<Record<string, unknown> | null> {
  const clave = deps.clave();
  if (!clave) throw new Respuesta(503, "La lectura con IA todavía no está configurada en este entorno.");
  const control = new AbortController();
  const corte = setTimeout(() => control.abort(), 45_000);
  try {
    const r = await (deps.llamar ?? fetch)("https://generativelanguage.googleapis.com/v1beta/interactions", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": clave, "Api-Revision": "2026-05-20" },
      body: JSON.stringify(armarPedidoGemini(deps.modelo(), imagenB64, mime, rol, qr)),
      signal: control.signal,
    });
    if (!r.ok) {
      console.error("Gemini respondió", r.status);   // nunca se registra la clave ni la imagen
      if (r.status === 401 || r.status === 403) throw new Respuesta(503, "La clave de la IA no es válida o no tiene permiso. Revisala en Vercel.");
      if (r.status === 429) throw new Respuesta(503, "La IA está con mucha demanda o se terminó el saldo. Probá en un rato.");
      return null;
    }
    const t = textoDeRespuesta(await r.json());
    return t ? jsonDeTexto(t) : null;
  } catch (e) {
    if (e instanceof Respuesta) throw e;
    console.error("Error al llamar a Gemini:", e instanceof Error ? e.name : "desconocido");
    return null;
  } finally {
    clearTimeout(corte);
  }
}

export async function manejarLecturaDocumento(req: VercelRequest, res: VercelResponse, deps: DependenciasLectura) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ ok: false, error: "Método no permitido" });
  if (String(req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase() !== "application/json") {
    return res.status(415).json({ ok: false, error: "Formato no admitido" });
  }
  const autorizado = await deps.autorizar(req, res);
  if (!autorizado) return;
  const empresa = autorizado.contexto.empresa.idEstable;
  if (!esIdEmpresaEstable(empresa)) return res.status(403).json({ ok: false, error: "La empresa no tiene identificador estable" });
  const b = req.body;
  if (!esObjeto(b) || Object.keys(b).some((k) => !["cuenta", "imagen", "qrTexto"].includes(k)) || typeof b.cuenta !== "string" || !UUID.test(b.cuenta)) {
    return res.status(400).json({ ok: false, error: "Datos inválidos" });
  }
  const imagen = leerImagen(b.imagen);
  if (!imagen) return res.status(400).json({ ok: false, error: "La foto no es válida (JPEG, PNG o WEBP de hasta 2 MB)." });
  const qr = typeof b.qrTexto === "string" ? leerQrArca(b.qrTexto) : null;
  if (!deps.pool.configurado()) return res.status(503).json({ ok: false, error: "Cuentas Corrientes no está disponible en este entorno." });
  let c: ConexionPgNode183 | undefined;
  let cuenta: Record<string, unknown> | undefined;
  try {
    c = await deps.pool.connect();
    await c.query("BEGIN READ ONLY");
    await c.query("SELECT set_config('optima.empresa_id', $1, true)", [empresa]);
    cuenta = (await c.query(`SELECT c.rol, t.cuit FROM optima_operativo.cc_cuentas c JOIN optima_operativo.cc_terceros t ON t.id = c.tercero_id
      WHERE c.id = $1 AND c.activa`, [b.cuenta])).rows[0];
    await c.query("COMMIT");
  } catch (error) {
    if (c) { try { await c.query("ROLLBACK"); } catch { /* se descarta */ } }
    console.error("Error al leer la cuenta para la foto:", error instanceof Error ? error.message : error);
    return res.status(500).json({ ok: false, error: "No se pudo leer la cuenta." });
  } finally {
    c?.release();
  }
  if (!cuenta) return res.status(404).json({ ok: false, error: "No se encontró la cuenta" });
  const rol = String(cuenta.rol);
  try {
    const ia = await preguntarAGemini(deps, imagen.bytes.toString("base64"), imagen.mime, rol, qr);
    const { propuesta, avisos } = armarPropuesta(rol, cuenta.cuit == null ? null : String(cuenta.cuit), qr, ia);
    return res.status(200).json({ ok: true, propuesta, avisos, mime: imagen.mime,
      lectura: { modelo: deps.modelo(), qr, ia, leidoEn: new Date().toISOString() } });
  } catch (error) {
    if (error instanceof Respuesta) return res.status(error.estado).json({ ok: false, error: error.message });
    console.error("Error en la lectura por foto:", error instanceof Error ? error.message : error);
    return res.status(500).json({ ok: false, error: "No se pudo leer la foto. Podés cargarla a mano." });
  }
}
