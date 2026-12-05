/** OPTIMA · Cuentas Corrientes — validación de los archivos de comprobantes (foto o PDF): formato real y tamaño. */
export const MAX_IMAGEN = 2_000_000;
const MIMES = ["image/jpeg", "image/png", "image/webp", "application/pdf"] as const;
export type MimeImagen = (typeof MIMES)[number];

/** Reconoce el formato real del archivo por sus primeros bytes (no por lo que diga el pedido). */
export function formatoImagen(b: Uint8Array): MimeImagen | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b.length > 12 && String.fromCharCode(...b.slice(0, 4)) === "RIFF" && String.fromCharCode(...b.slice(8, 12)) === "WEBP") return "image/webp";
  if (b.length > 8 && String.fromCharCode(...b.slice(0, 5)) === "%PDF-") return "application/pdf";
  return null;
}
/** Valida y decodifica el archivo en base64. Devuelve los bytes y su formato, o null. */
export function leerImagen(b64: unknown): { bytes: Buffer; mime: MimeImagen } | null {
  if (typeof b64 !== "string" || b64.length < 1400 || b64.length > Math.ceil(MAX_IMAGEN * 4 / 3) + 8 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return null;
  const bytes = Buffer.from(b64, "base64");
  if (bytes.length < 1000 || bytes.length > MAX_IMAGEN) return null;
  const mime = formatoImagen(bytes);
  return mime ? { bytes, mime } : null;
}
