/** OPTIMA · Cuentas Corrientes — preparar la foto de un comprobante en el navegador.
 * 1) Se achica a un máximo de 1600 px y se pasa a JPEG (una foto de celular de 4-5 MB queda en ~300 KB):
 *    se lee igual de bien y se manda y se guarda mucho más rápido.
 * 2) Se intenta leer el código QR de ARCA con la misma librería que ya usa el escáner de Inventario.
 */
export const LADO_MAXIMO = 1600;

/** Devuelve la imagen achicada, en base64 (sin el prefijo "data:"). */
export async function prepararFoto(archivo: File): Promise<string> {
  const url = URL.createObjectURL(archivo);
  try {
    const img = await new Promise<HTMLImageElement>((ok, mal) => {
      const i = new Image(); i.onload = () => ok(i); i.onerror = () => mal(new Error("No se pudo abrir la foto.")); i.src = url;
    });
    const escala = Math.min(1, LADO_MAXIMO / Math.max(img.naturalWidth, img.naturalHeight));
    const lienzo = document.createElement("canvas");
    lienzo.width = Math.round(img.naturalWidth * escala); lienzo.height = Math.round(img.naturalHeight * escala);
    const g = lienzo.getContext("2d");
    if (!g) throw new Error("El navegador no pudo procesar la foto.");
    g.fillStyle = "#fff"; g.fillRect(0, 0, lienzo.width, lienzo.height);
    g.drawImage(img, 0, 0, lienzo.width, lienzo.height);
    for (const calidad of [0.85, 0.75, 0.6]) {
      const b64 = lienzo.toDataURL("image/jpeg", calidad).replace(/^data:image\/jpeg;base64,/, "");
      if (b64.length * 0.75 <= 1_500_000) return b64;
    }
    throw new Error("La foto es demasiado pesada aun achicada.");
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Texto del QR de la foto, o null si no se encuentra. Nunca frena la carga. */
export async function leerQrDeFoto(archivo: File): Promise<string | null> {
  const ID = "cc-lector-qr-oculto";
  let div = document.getElementById(ID);
  if (!div) { div = document.createElement("div"); div.id = ID; div.style.display = "none"; document.body.appendChild(div); }
  try {
    const { Html5Qrcode } = await import("html5-qrcode");   // se carga solo cuando hace falta
    const lector = new Html5Qrcode(ID, false);
    try { return await lector.scanFile(archivo, false); } finally { try { lector.clear(); } catch { /* sin efecto */ } }
  } catch { return null; }
}
