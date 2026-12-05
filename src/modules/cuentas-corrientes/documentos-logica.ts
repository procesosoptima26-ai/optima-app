/** Cuentas Corrientes — reglas del formulario de comprobantes (sin pantalla: se prueban solas).
 *  Son las mismas reglas que controla el servidor; acá sirven para avisar antes de enviar. */
import { aCentavos } from "./cuentas-corrientes.api.js";

export type Rol = "cliente" | "proveedor" | "vinculada" | "socio";
export const TIPOS_POR_ROL: Record<Rol, readonly string[]> = {
  cliente: ["factura_emitida", "remito_emitido", "nota_credito", "nota_debito"],
  proveedor: ["factura_recibida", "remito_recibido", "comprobante_recibido", "nota_credito", "nota_debito"],
  vinculada: ["factura_emitida", "factura_recibida", "remito_emitido", "remito_recibido", "nota_credito", "nota_debito",
    "prestamo_otorgado", "prestamo_recibido", "gasto_por_cuenta"],
  socio: ["prestamo_otorgado", "prestamo_recibido", "gasto_por_cuenta"],
};
export const ES_FACTURA = (t: string) => t === "factura_emitida" || t === "factura_recibida";
export const LLEVA_NUMERO_FISCAL = (t: string) => ES_FACTURA(t) || t === "nota_credito" || t === "nota_debito";
export const ES_NOTA = (t: string) => t === "nota_credito" || t === "nota_debito";

export const CAMPOS_DESGLOSE = [
  ["subtotal", "Neto gravado"], ["no_gravado", "No gravado / exento"], ["iva_21", "IVA 21%"], ["iva_10_5", "IVA 10,5%"],
  ["iva_27", "IVA 27%"], ["perc_iva", "Percepción IVA"], ["perc_iibb", "Percepción IIBB"], ["otros_impuestos", "Otros impuestos"],
] as const;
export type CampoDesglose = typeof CAMPOS_DESGLOSE[number][0];
export const CATEGORIAS: Record<string, string> = { bienes_de_cambio: "Mercadería (bienes de cambio)", gastos: "Gastos", activos: "Bienes de uso (activos)" };

/** Quién debe después del comprobante: +1 el tercero nos debe más; −1 nosotros le debemos más. */
export function efectoDe(tipo: string, lado: "emitida" | "recibida" | null): 1 | -1 | null {
  if (["factura_emitida", "remito_emitido", "prestamo_otorgado", "gasto_por_cuenta"].includes(tipo)) return 1;
  if (["factura_recibida", "remito_recibido", "comprobante_recibido", "prestamo_recibido"].includes(tipo)) return -1;
  if (tipo === "nota_debito") return lado === "emitida" ? 1 : lado === "recibida" ? -1 : null;
  if (tipo === "nota_credito") return lado === "emitida" ? -1 : lado === "recibida" ? 1 : null;
  return null;
}
/** El lado de una nota sale solo de la cuenta, salvo en vinculadas (ahí hay que elegirlo). */
export function ladoPorRol(rol: string): "emitida" | "recibida" | null {
  return rol === "cliente" ? "emitida" : rol === "proveedor" ? "recibida" : null;
}

/** "3-40227" → "0003-00040227". null si no tiene la forma punto de venta-número. */
export function normalizarNumero(v: string): string | null {
  const m = v.trim().match(/^(\d{1,5})\s*-\s*(\d{1,8})$/);
  if (!m || Number(m[2]) === 0) return null;
  return `${m[1].padStart(4, "0")}-${m[2].padStart(8, "0")}`;
}

/** CUIT de 11 dígitos con el dígito verificador correcto (el último número). */
export function cuitValido(cuit: string): boolean {
  if (!/^\d{11}$/.test(cuit)) return false;
  const suma = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2].reduce((s, p, i) => s + p * Number(cuit[i]), 0);
  let dv = 11 - (suma % 11);
  if (dv === 11) dv = 0;
  return dv !== 10 && dv === Number(cuit[10]);
}
/** null si está bien (o vacío); si no, el mensaje para mostrar. */
export function problemaCuit(texto: string): string | null {
  const c = texto.replace(/[\s.-]/g, "");
  if (!c) return null;
  if (/^\d{11}$/.test(c)) return cuitValido(c) ? null : "El CUIT no es válido: revisá los números (el último dígito no coincide).";
  if (/^\d{7,8}$/.test(c)) return null;
  return "El CUIT tiene que tener 11 números (o un DNI de 7 u 8).";
}

/** Total con IVA 21% → neto + IVA que suman exacto el total. */
export function completarIva21(total: number): { subtotal: number; iva_21: number } {
  const subtotal = Math.round(total / 1.21);
  return { subtotal, iva_21: total - subtotal };
}

/** Convierte lo escrito en el desglose a centavos. Devuelve el desglose, null si va vacío, o un mensaje. */
export function armarDesglose(valores: Partial<Record<CampoDesglose, string>>, importe: number):
  Partial<Record<CampoDesglose, number>> | null | string {
  const out: Partial<Record<CampoDesglose, number>> = {};
  let suma = 0;
  for (const [k, nombre] of CAMPOS_DESGLOSE) {
    const t = (valores[k] ?? "").trim();
    if (!t || /^0+([.,]0+)?$/.test(t)) continue;
    const c = aCentavos(t);
    if (c == null) return `Revisá el importe de "${nombre}".`;
    out[k] = c; suma += c;
  }
  if (!Object.keys(out).length) return null;
  if ((out.subtotal ?? 0) + (out.no_gravado ?? 0) <= 0) return "El desglose necesita el neto gravado o el no gravado.";
  if (suma !== importe) return `El desglose suma ${(suma / 100).toFixed(2).replace(".", ",")} y el total es ${(importe / 100).toFixed(2).replace(".", ",")}: tienen que coincidir.`;
  return out;
}
