/** OPTIMA · Administración → Documentos — leer un comprobante desde una FOTO o un PDF (IA + QR de ARCA).
 * POST /api/cuentas-corrientes?vista=cc-documento-lectura   (permiso CARGAR)
 *   { archivo (base64 de JPEG/PNG/WEBP/PDF), qrTexto|null }
 *   → { estado, tercero, propuesta, avisos, mime, lectura }   (NO guarda nada: la persona revisa y confirma)
 * Orden de confianza:
 *   1) QR de ARCA (exacto): CUIT del emisor y del receptor, punto de venta, número, tipo, fecha e importe total.
 *   2) IA (Gemini): desglose de impuestos, vencimiento, categoría, razón social y lo que el QR no trae.
 *   3) OPTIMA identifica al proveedor o cliente por CUIT (comparando con el CUIT de la empresa), busca su cuenta,
 *      controla que no esté ya cargado y que el desglose sume el total. Si algo no cierra, avisa.
 * estado: "lista" (todo cierra), "revisar" (hay avisos), "nueva" (el CUIT no tiene cuenta), "repetida" (ya está cargado).
 * La clave de la IA vive solo en Vercel (OPTIMA_IA_GEMINI_KEY); nunca se muestra ni se registra.
 */
import { createHash } from "node:crypto";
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

const AVISO_SIN_QR = "No se pudo leer el código QR: revisá con cuidado número, fecha e importe.";

/** Sin QR legible (fotos de WhatsApp, QR chico), la factura igual puede quedar "lista" si se controla por otro lado:
 * CUIT del otro válido y a nombre de la empresa, número y fecha completos, desglose que suma exacto y la IA sin dudas. */
export function controladaSinQr(p: Propuesta, avisosSinQr: readonly string[], ident: Identificacion): boolean {
  const suma = Object.values(p.desglose).reduce((s, n) => s + (n ?? 0), 0);
  return !ident.aviso && !!ident.cuit && !!p.tipo && !!p.numero && /^\d{4,5}-\d{8}$/.test(p.numero) && !!p.fecha && !!p.importe
    && suma === p.importe && avisosSinQr.length === 0;
}

export const MODELO_POR_DEFECTO = "gemini-4-hydrogen";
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
    razon_social_receptor: { type: ["string", "null"] },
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
    dudas: { type: ["string", "null"], description: "Solo datos que FIGURAN pero están borrosos, cortados o se leen dudosos. null si todo se lee bien." },
  },
  required: ["tipo_comprobante", "total", "iva_discriminado"],
} as const;

export function instrucciones(cuitsEmpresa: readonly string[], qr: DatosQrArca | null): string {
  return [
    "Sos un asistente contable argentino. Leé este comprobante (foto o PDF) y devolvé SOLO el JSON pedido.",
    "Reglas:",
    "- Copiá los datos tal como figuran. Nunca inventes.",
    "- \"dudas\" es SOLO para datos que figuran en el comprobante pero están borrosos, cortados o no estás seguro de haberlos leído bien. Si un dato directamente no figura (por ejemplo, no tiene fecha de vencimiento de pago), poné null en ese campo y NO lo menciones en dudas. Si todo se lee bien, dudas = null.",
    "- Importes en pesos con decimales (ej. 12100.50), sin separador de miles.",
    "- vencimiento_pago es la fecha en que vence el PAGO del comprobante. No uses la fecha de vencimiento del CAE.",
    "- Si el IVA no está discriminado (facturas B o C, tickets), poné iva_discriminado = false, los IVA en null y el total en no_gravado_exento.",
    "- neto_gravado + no_gravado_exento + todos los IVA + percepciones + otros_impuestos tiene que dar el total.",
    "- categoria_sugerida: bienes_de_cambio si es mercadería para revender; gastos si es un servicio o consumo; activos si es un bien de uso (heladera, computadora, vehículo).",
    cuitsEmpresa.length ? `- Nuestra empresa es CUIT ${cuitsEmpresa.join(" / ")}. Si figura como receptor, el comprobante lo emitió un proveedor; si figura como emisor, lo emitimos nosotros a un cliente.` : "",
    "- razon_social_emisor y cuit_emisor son de quien EMITE el comprobante; cuit_receptor y razon_social_receptor, de quien lo recibe.",
    qr ? `- El código QR del comprobante ya fue leído y dice: CUIT emisor ${qr.cuitEmisor}, punto de venta ${qr.puntoVenta}, número ${qr.numero}, fecha ${qr.fecha}, total ${(qr.importe / 100).toFixed(2)} ${qr.moneda}. Usalo como referencia.` : "",
  ].filter(Boolean).join("\n");
}

export function armarPedidoGemini(modelo: string, archivoB64: string, mime: string, cuitsEmpresa: readonly string[], qr: DatosQrArca | null) {
  return {
    model: modelo,
    input: [
      { type: "text", text: instrucciones(cuitsEmpresa, qr) },
      // Los PDF van como "document"; las fotos, como "image".
      { type: mime === "application/pdf" ? "document" : "image", data: archivoB64, mime_type: mime },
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
export function armarPropuesta(rol: string, cuitCuenta: string | null, qr: DatosQrArca | null, ia: Record<string, unknown> | null, esPdf = false):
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
  // En un PDF de ARCA el texto es digital (se lee exacto); en una foto, sin QR hay que mirar los números con cuidado.
  if (!qr && !esPdf) avisos.push(AVISO_SIN_QR);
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

export async function preguntarAGemini(deps: Pick<DependenciasLectura, "clave" | "modelo" | "llamar">, archivoB64: string, mime: string,
  cuitsEmpresa: readonly string[], qr: DatosQrArca | null): Promise<Record<string, unknown> | null> {
  const clave = deps.clave();
  if (!clave) throw new Respuesta(503, "La lectura con IA todavía no está configurada en este entorno.");
  const control = new AbortController();
  const corte = setTimeout(() => control.abort(), 45_000);
  try {
    const r = await (deps.llamar ?? fetch)("https://generativelanguage.googleapis.com/v1beta/interactions", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": clave, "Api-Revision": "2026-05-20" },
      body: JSON.stringify(armarPedidoGemini(deps.modelo(), archivoB64, mime, cuitsEmpresa, qr)),
      signal: control.signal,
    });
    if (!r.ok) {
      console.error("Gemini respondió", r.status);   // nunca se registra la clave ni el archivo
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

// ---------------------------------------------------------------- de quién es el comprobante
export type Identificacion = {
  lado: "emitida" | "recibida" | null;   // emitida = la hicimos nosotros (venta); recibida = nos la hicieron (compra)
  cuit: string | null;                   // CUIT del otro (proveedor o cliente)
  nombre: string | null;                 // razón social leída del comprobante
  aviso: string | null;
};

/** Con el CUIT de la empresa se sabe si el comprobante es de compra o de venta y quién es el otro. */
export function identificar(cuitsEmpresa: readonly string[], qr: DatosQrArca | null, ia: Record<string, unknown> | null): Identificacion {
  const emisor = qr?.cuitEmisor ?? (ia ? soloDigitos(ia.cuit_emisor) : "");
  const receptor = (qr?.docReceptor && /^\d{11}$/.test(qr.docReceptor) ? qr.docReceptor : "") || (ia ? soloDigitos(ia.cuit_receptor) : "");
  const texto = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().replace(/\s+/g, " ").slice(0, 120) : null);
  const valido = (c: string) => (/^\d{11}$/.test(c) && cuitValido(c) ? c : null);
  const esNuestro = (c: string) => cuitsEmpresa.includes(c);
  if (emisor && esNuestro(emisor)) {
    return { lado: "emitida", cuit: valido(receptor), nombre: ia ? texto(ia.razon_social_receptor) : null,
      aviso: valido(receptor) ? null : "Es un comprobante emitido por la empresa, pero no se pudo leer el CUIT del cliente." };
  }
  if (receptor && esNuestro(receptor)) {
    return { lado: "recibida", cuit: valido(emisor), nombre: ia ? texto(ia.razon_social_emisor) : null,
      aviso: valido(emisor) ? null : "No se pudo leer un CUIT válido del proveedor." };
  }
  // No figura nuestro CUIT: se toma como compra (lo más común) y se avisa.
  const aviso = !cuitsEmpresa.length ? "Falta cargar el CUIT de la empresa: no se puede controlar a nombre de quién está el comprobante."
    : receptor ? `El comprobante está a nombre del CUIT ${receptor}, no de la empresa (${cuitsEmpresa.join(" / ")}). ¿Es de otra empresa?`
    : "No se pudo leer a nombre de quién está el comprobante: revisá que sea de la empresa.";
  return { lado: "recibida", cuit: valido(emisor), nombre: ia ? texto(ia.razon_social_emisor) : null, aviso };
}

export type CuentaEncontrada = { id: string; nombre: string; rol: string };
/** Entre las cuentas del tercero, la que corresponde: proveedor para compras, cliente para ventas; si no, vinculada. */
export function elegirCuenta(lado: "emitida" | "recibida" | null, cuentas: readonly CuentaEncontrada[]): CuentaEncontrada | null {
  const preferido = lado === "emitida" ? "cliente" : "proveedor";
  return cuentas.find((c) => c.rol === preferido) ?? cuentas.find((c) => c.rol === "vinculada") ?? null;
}

export type EstadoLectura = "lista" | "revisar" | "nueva" | "repetida";
/** "lista" solo si TODO cierra: QR leído (o PDF digital), cuenta encontrada, datos completos, desglose exacto y ningún aviso. */
export function estadoDeLectura(p: Propuesta, avisos: readonly string[], cuenta: CuentaEncontrada | null, repetida: boolean,
  qr: DatosQrArca | null, esPdf = false, controladaSinQrOk = false): EstadoLectura {
  if (repetida) return "repetida";
  if (!cuenta) return "nueva";
  const suma = Object.values(p.desglose).reduce((s, n) => s + (n ?? 0), 0);
  const completa = !!(p.tipo && p.numero && p.fecha && p.importe) && (!p.tipo.startsWith("factura") || suma === p.importe);
  return (qr || esPdf || controladaSinQrOk) && completa && avisos.length === 0 ? "lista" : "revisar";
}

const hoyArgentina = () => new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);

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
  if (!esObjeto(b) || Object.keys(b).some((k) => !["archivo", "qrTexto"].includes(k)) || (b.qrTexto != null && typeof b.qrTexto !== "string")) {
    return res.status(400).json({ ok: false, error: "Datos inválidos" });
  }
  const archivo = leerImagen(b.archivo);
  if (!archivo) return res.status(400).json({ ok: false, error: "El archivo no es válido (foto JPEG, PNG o WEBP, o PDF, de hasta 2 MB)." });
  const qr = typeof b.qrTexto === "string" && b.qrTexto.length <= 2000 ? leerQrArca(b.qrTexto) : null;
  if (!deps.pool.configurado()) return res.status(503).json({ ok: false, error: "Cuentas Corrientes no está disponible en este entorno." });

  const enLectura = async <T>(f: (c: ConexionPgNode183) => Promise<T>): Promise<T> => {
    let c: ConexionPgNode183 | undefined;
    try {
      c = await deps.pool.connect();
      await c.query("BEGIN READ ONLY");
      await c.query("SELECT set_config('optima.empresa_id', $1, true)", [empresa]);
      const r = await f(c);
      await c.query("COMMIT");
      return r;
    } catch (error) {
      if (c) { try { await c.query("ROLLBACK"); } catch { /* se descarta */ } }
      throw error;
    } finally {
      c?.release();
    }
  };

  try {
    // 1) CUIT de la empresa (sin conexión abierta mientras responde la IA).
    const cuitsEmpresa = await enLectura(async (c) =>
      (await c.query("SELECT cuit FROM optima_operativo.cc_empresa_cuits ORDER BY cuit")).rows.map((r) => String(r.cuit)));
    // 2) IA
    const ia = await preguntarAGemini(deps, archivo.bytes.toString("base64"), archivo.mime, cuitsEmpresa, qr);
    // 3) De quién es y qué cuenta le corresponde
    const ident = identificar(cuitsEmpresa, qr, ia);
    const sha = createHash("sha256").update(archivo.bytes).digest("hex");
    const datos = await enLectura(async (c) => {
      const cuentas = ident.cuit ? (await c.query(`SELECT c.id, t.nombre, c.rol FROM optima_operativo.cc_cuentas c
          JOIN optima_operativo.cc_terceros t ON t.id = c.tercero_id
        WHERE t.cuit = $1 AND c.activa AND c.rol <> 'socio' ORDER BY c.creado_en`, [ident.cuit])).rows
        .map((r) => ({ id: String(r.id), nombre: String(r.nombre), rol: String(r.rol) })) : [];
      const mismoArchivo = (await c.query(`SELECT 1 FROM optima_operativo.cc_documento_imagenes i
          JOIN optima_operativo.cc_documentos d ON d.id = i.documento_id
        WHERE i.sha256 = $1 AND d.estado <> 'anulado' LIMIT 1`, [sha])).rows.length > 0;
      return { cuentas, mismoArchivo };
    });
    const cuenta = elegirCuenta(ident.lado, datos.cuentas);
    const rol = cuenta?.rol ?? (ident.lado === "emitida" ? "cliente" : "proveedor");
    const esPdf = archivo.mime === "application/pdf";
    const { propuesta, avisos } = armarPropuesta(rol, ident.cuit, qr, ia, esPdf);
    if (ident.aviso) avisos.unshift(ident.aviso);
    if (propuesta.fecha && propuesta.fecha > hoyArgentina()) avisos.push("La fecha leída es posterior a hoy: revisala.");
    // 4) ¿Ya está cargado? Mismo archivo, o mismo tipo y número en la misma cuenta.
    let repetida = datos.mismoArchivo;
    if (!repetida && cuenta && propuesta.tipo && propuesta.numero) {
      repetida = await enLectura(async (c) => (await c.query(`SELECT 1 FROM optima_operativo.cc_documentos
        WHERE cuenta_id = $1 AND tipo = $2 AND numero = $3 AND estado <> 'anulado' LIMIT 1`,
      [cuenta.id, propuesta.tipo, propuesta.numero])).rows.length > 0);
    }
    if (repetida) avisos.unshift("Este comprobante ya está cargado.");
    // Foto sin QR legible: si todo lo demás se controló, el QR se saltea (queda como nota, no frena).
    const notas: string[] = [];
    let sinQrOk = false;
    if (!qr && !esPdf) {
      const resto = avisos.filter((a) => a !== AVISO_SIN_QR);
      if (controladaSinQr(propuesta, resto, ident)) {
        sinQrOk = true;
        avisos.splice(0, avisos.length, ...resto);
        notas.push("Sin QR legible: se controló con el CUIT, el destinatario y la suma de los importes.");
      }
    }
    const estado = estadoDeLectura(propuesta, avisos, cuenta, repetida, qr, esPdf, sinQrOk);
    return res.status(200).json({ ok: true, estado, propuesta, avisos, notas, mime: archivo.mime,
      tercero: { cuit: ident.cuit, nombre: cuenta?.nombre ?? ident.nombre, rol, lado: ident.lado, cuenta },
      lectura: { modelo: deps.modelo(), qr, ia, leidoEn: new Date().toISOString() } });
  } catch (error) {
    if (error instanceof Respuesta) return res.status(error.estado).json({ ok: false, error: error.message });
    console.error("Error en la lectura del comprobante:", error instanceof Error ? error.message : error);
    return res.status(500).json({ ok: false, error: "No se pudo leer el comprobante. Podés cargarlo a mano." });
  }
}
