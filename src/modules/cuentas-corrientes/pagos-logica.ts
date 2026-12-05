/** Cuentas Corrientes — reglas del formulario de cobros y pagos (sin pantalla: se prueban solas). */
import { aCentavos, type AplicacionCarga, type FichaCC, type MedioCarga } from "./cuentas-corrientes.api.js";

export type TipoMedio = MedioCarga["medio"];
export type FilaMedio = { tipo: TipoMedio; importe: string; sucursal: string; operacion: string; numero: string; banco: string;
  librador: string; fechaPago: string; detalle: string; cheque?: string };
export const NOMBRE_MEDIO: Record<TipoMedio, string> = { efectivo: "Efectivo", transferencia: "Transferencia", cheque: "Cheque",
  echeq: "Echeq", tarjeta: "Tarjeta", especie: "En especie", cartera: "Cheque de cartera" };

/** Documentos que este cobro/pago puede cancelar: confirmados, con pendiente, del sentido opuesto. */
export function documentosAplicables(ficha: FichaCC, sentido: "cobro" | "pago") {
  const efectoDoc = sentido === "cobro" ? 1 : -1;
  return ficha.movimientos
    .filter((m) => m.clase === "documento" && m.tipo !== "nota_credito" && m.efecto === efectoDoc && m.pendiente > 0)
    .sort((a, b) => a.fecha.localeCompare(b.fecha) || a.id.localeCompare(b.id));
}
/** Propuesta FIFO (más viejos primero) — misma regla que el servidor. */
export function proponer(monto: number, docs: ReadonlyArray<{ id: string; pendiente: number }>): Record<string, number> {
  const out: Record<string, number> = {};
  let resto = monto;
  for (const d of docs) { if (resto <= 0) break; const imp = Math.min(resto, d.pendiente); out[d.id] = imp; resto -= imp; }
  return out;
}

/** Convierte las filas del formulario en medios válidos. Devuelve un mensaje si falta algo. */
export function armarMedios(filas: readonly FilaMedio[], sentido: "cobro" | "pago"): MedioCarga[] | string {
  const out: MedioCarga[] = [];
  for (const [i, f] of filas.entries()) {
    const n = `Medio ${i + 1} (${NOMBRE_MEDIO[f.tipo]})`;
    const importe = aCentavos(f.importe);
    if (!importe) return `${n}: el importe no es válido.`;
    if (f.tipo === "efectivo") { if (!f.sucursal) return `${n}: elegí la sucursal.`; out.push({ medio: "efectivo", importe, sucursal: f.sucursal }); }
    else if (f.tipo === "transferencia") out.push({ medio: "transferencia", importe, operacion: f.operacion.trim() || null });
    else if (f.tipo === "cheque" || f.tipo === "echeq") {
      if (!f.numero.trim() || !f.banco.trim()) return `${n}: completá número y banco.`;
      if (sentido === "cobro") {
        if (!f.librador.trim()) return `${n}: completá quién lo libra.`;
        if (!f.fechaPago) return `${n}: completá la fecha de cobro (la fecha del cheque).`;
        out.push({ medio: f.tipo, importe, numero: f.numero.trim(), banco: f.banco.trim(), librador: f.librador.trim(), fechaPago: f.fechaPago });
      } else if (f.tipo === "echeq") {
        if (!f.fechaPago) return `${n}: completá la fecha de pago del echeq.`;
        out.push({ medio: "echeq", importe, numero: f.numero.trim(), banco: f.banco.trim(), fechaPago: f.fechaPago });
      } else out.push({ medio: "cheque", importe, numero: f.numero.trim(), banco: f.banco.trim() });
    } else if (f.tipo === "cartera") {
      if (sentido !== "pago") return `${n}: los cheques de cartera solo se entregan en pagos.`;
      if (!f.cheque) return `${n}: elegí el cheque de la cartera.`;
      out.push({ medio: "cartera", importe, cheque: f.cheque });
    } else if (f.tipo === "tarjeta") out.push({ medio: "tarjeta", importe });
    else { if (!f.detalle.trim()) return `${n}: indicá qué se entregó.`; out.push({ medio: "especie", importe, detalle: f.detalle.trim() }); }
  }
  return out.length ? out : "Agregá al menos un medio.";
}

export const filaVacia = (sucursal: string): FilaMedio => ({ tipo: "efectivo", importe: "", sucursal, operacion: "", numero: "", banco: "",
  librador: "", fechaPago: "", detalle: "" });

/** Convierte los importes escritos en aplicaciones válidas, controlando contra lo pendiente. */
export function armarAplicaciones(valores: Record<string, string>, docs: ReadonlyArray<{ id: string; pendiente: number }>, monto: number): AplicacionCarga[] | string {
  const out: AplicacionCarga[] = [];
  for (const d of docs) {
    const t = (valores[d.id] ?? "").trim();
    if (!t) continue;
    const imp = aCentavos(t);
    if (!imp) return "Hay un importe aplicado que no es válido.";
    if (imp > d.pendiente) return "Uno de los importes aplicados supera lo pendiente del comprobante.";
    out.push({ documento: d.id, importe: imp });
  }
  if (out.reduce((s, a) => s + a.importe, 0) > monto) return "Lo aplicado supera el total.";
  return out;
}

