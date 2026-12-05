/** OPTIMA · lectura del código QR de las facturas electrónicas (ARCA, ex AFIP).
 * El QR es un link del tipo https://www.afip.gob.ar/fe/qr/?p=<datos en base64> (o arca.gob.ar).
 * Los datos vienen EXACTOS del comprobante autorizado: CUIT del emisor, punto de venta, tipo, número,
 * fecha, importe total, moneda y CAE. Por eso se usan antes que lo que lea la IA.
 * Sin pantalla ni servidor: se usa en los dos lados.
 */

export type DatosQrArca = {
  cuitEmisor: string;            // 11 dígitos
  puntoVenta: number;
  tipoCmp: number;               // código ARCA (1 = Factura A, 6 = B, 11 = C, …)
  numero: number;
  fecha: string;                 // AAAA-MM-DD
  importe: number;               // en la moneda del comprobante, en centavos
  moneda: string;                // "PES", "DOL", …
  cotizacion: number;            // 1 para pesos
  docReceptor: string | null;    // CUIT/DNI del receptor, si figura
  cae: string | null;
};

/** Clase de comprobante según el código ARCA. */
export function claseComprobante(tipoCmp: number): { clase: "factura" | "nota_debito" | "nota_credito" | "otro"; letra: string | null } {
  const letras: Record<number, string> = { 1: "A", 2: "A", 3: "A", 6: "B", 7: "B", 8: "B", 11: "C", 12: "C", 13: "C", 51: "M", 52: "M", 53: "M",
    201: "A", 202: "A", 203: "A", 206: "B", 207: "B", 208: "B", 211: "C", 212: "C", 213: "C" };
  const facturas = [1, 6, 11, 51, 201, 206, 211], debitos = [2, 7, 12, 52, 202, 207, 212], creditos = [3, 8, 13, 53, 203, 208, 213];
  const clase = facturas.includes(tipoCmp) ? "factura" : debitos.includes(tipoCmp) ? "nota_debito" : creditos.includes(tipoCmp) ? "nota_credito" : "otro";
  return { clase, letra: letras[tipoCmp] ?? null };
}

function base64ATexto(b64: string): string | null {
  try {
    let s = b64.replace(/-/g, "+").replace(/_/g, "/").replace(/\s/g, "");
    while (s.length % 4) s += "=";
    const bin = atob(s);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return new TextDecoder("utf-8").decode(bytes);
  } catch { return null; }
}

const entero = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && /^\d+$/.test(v.trim()) ? Number(v) : NaN);

/** Interpreta el texto del QR. Devuelve null si no es un QR de factura de ARCA válido. */
export function leerQrArca(texto: string): DatosQrArca | null {
  if (typeof texto !== "string" || texto.length > 2000) return null;
  let url: URL;
  try { url = new URL(texto.trim()); } catch { return null; }
  if (!/(^|\.)(afip|arca)\.gob\.ar$/i.test(url.hostname)) return null;
  const p = url.searchParams.get("p");
  if (!p) return null;
  const json = base64ATexto(p);
  if (!json) return null;
  let d: Record<string, unknown>;
  try { d = JSON.parse(json); } catch { return null; }
  if (!d || typeof d !== "object") return null;
  const cuit = String(entero(d.cuit));
  const puntoVenta = entero(d.ptoVta), tipoCmp = entero(d.tipoCmp), numero = entero(d.nroCmp);
  const importe = typeof d.importe === "number" ? d.importe : typeof d.importe === "string" ? Number(d.importe) : NaN;
  const fecha = typeof d.fecha === "string" ? d.fecha.slice(0, 10) : "";
  if (!/^\d{11}$/.test(cuit) || !Number.isInteger(puntoVenta) || puntoVenta <= 0 || !Number.isInteger(tipoCmp) ||
    !Number.isInteger(numero) || numero <= 0 || !Number.isFinite(importe) || importe < 0 || !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return null;
  const moneda = typeof d.moneda === "string" && d.moneda.trim() ? d.moneda.trim().toUpperCase() : "PES";
  const ctz = typeof d.ctz === "number" && d.ctz > 0 ? d.ctz : 1;
  const doc = entero(d.nroDocRec);
  return {
    cuitEmisor: cuit, puntoVenta, tipoCmp, numero, fecha, importe: Math.round(importe * 100), moneda, cotizacion: ctz,
    docReceptor: Number.isFinite(doc) && doc > 0 ? String(doc) : null,
    cae: d.codAut != null && /^\d{6,20}$/.test(String(d.codAut)) ? String(d.codAut) : null,
  };
}

/** "0003-00040227" a partir del QR. */
export const numeroDelQr = (q: DatosQrArca) => `${String(q.puntoVenta).padStart(4, "0")}-${String(q.numero).padStart(8, "0")}`;
