/** OPTIMA · Administración → Documentos — preparar la foto o el PDF de un comprobante en el navegador.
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

export const MAX_PDF = 2_000_000;
export type ArchivoPreparado = { b64: string; mime: "image/jpeg" | "application/pdf" };

/** Foto → JPEG achicado; PDF → tal cual (hasta 2 MB). */
export async function prepararArchivo(archivo: File): Promise<ArchivoPreparado> {
  const esPdf = archivo.type === "application/pdf" || /\.pdf$/i.test(archivo.name);
  if (!esPdf) return { b64: await prepararFoto(archivo), mime: "image/jpeg" };
  if (archivo.size > MAX_PDF) throw new Error("El PDF pesa más de 2 MB.");
  const bytes = new Uint8Array(await archivo.arrayBuffer());
  if (String.fromCharCode(...bytes.slice(0, 5)) !== "%PDF-") throw new Error("El archivo no es un PDF válido.");
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { b64: btoa(bin), mime: "application/pdf" };
}

// El lector de QR usa un único lugar oculto en la página: se lee de a una foto por vez.
let turnoQr: Promise<unknown> = Promise.resolve();

/** Texto del QR de la foto, o null si no se encuentra (o si es PDF). Nunca frena la carga. */
export function leerQrDeFoto(archivo: File): Promise<string | null> {
  if (archivo.type === "application/pdf" || /\.pdf$/i.test(archivo.name)) return Promise.resolve(null);
  const r = turnoQr.then(() => leerQrAhora(archivo), () => leerQrAhora(archivo));
  turnoQr = r.catch(() => null);
  return r;
}
/** Prueba la foto entera y, si no encuentra el QR, recortes ampliados de las esquinas (según el sistema de
 * facturación el QR va abajo a la izquierda o arriba a la derecha) porque en una foto de celular queda chico. */
async function leerQrAhora(archivo: File): Promise<string | null> {
  const ID = "cc-lector-qr-oculto";
  let div = document.getElementById(ID);
  if (!div) { div = document.createElement("div"); div.id = ID; div.style.display = "none"; document.body.appendChild(div); }
  let Html5Qrcode: typeof import("html5-qrcode").Html5Qrcode;
  try { ({ Html5Qrcode } = await import("html5-qrcode")); } catch { return null; }   // se carga solo cuando hace falta
  const probar = async (f: File) => {
    const lector = new Html5Qrcode(ID, false);
    try { return await lector.scanFile(f, false); } catch { return null; } finally { try { lector.clear(); } catch { /* sin efecto */ } }
  };
  const directo = await probar(archivo);
  if (directo) return directo;
  // Recortes: [x, y, ancho, alto] como fracción de la foto.
  const recortes: Array<[number, number, number, number]> = [[0, 0.5, 0.5, 0.5], [0.5, 0, 0.5, 0.5], [0.5, 0.5, 0.5, 0.5], [0, 0, 0.5, 0.5],
    [0.7, 0, 0.3, 0.3], [0, 0.7, 0.3, 0.3], [0, 0, 1, 1]];
  let img: HTMLImageElement | null = null;
  const url = URL.createObjectURL(archivo);
  try {
    img = await new Promise<HTMLImageElement>((ok, mal) => { const i = new Image(); i.onload = () => ok(i); i.onerror = mal; i.src = url; });
    for (const [x, y, w, h] of recortes) {
      const sx = Math.round(img.naturalWidth * x), sy = Math.round(img.naturalHeight * y);
      const sw = Math.round(img.naturalWidth * w), sh = Math.round(img.naturalHeight * h);
      // Se lleva el recorte a unos 1200 px de lado: ni tan chico que se pierdan los cuadritos, ni tan grande que el lector falle.
      const escala = Math.min(3, 1200 / Math.max(sw, sh));
      const lienzo = document.createElement("canvas");
      lienzo.width = Math.round(sw * escala); lienzo.height = Math.round(sh * escala);
      const g = lienzo.getContext("2d");
      if (!g) return null;
      g.fillStyle = "#fff"; g.fillRect(0, 0, lienzo.width, lienzo.height);
      g.imageSmoothingEnabled = false;
      g.drawImage(img, sx, sy, sw, sh, 0, 0, lienzo.width, lienzo.height);
      const blob = await new Promise<Blob | null>((ok) => lienzo.toBlob(ok, "image/png"));
      if (!blob) continue;
      const texto = await probar(new File([blob], "recorte.png", { type: "image/png" }));
      if (texto) return texto;
    }
    return null;
  } catch { return null; } finally { URL.revokeObjectURL(url); }
}
