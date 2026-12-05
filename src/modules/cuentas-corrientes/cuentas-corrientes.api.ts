/** Cuentas Corrientes — llamadas a la API (solo lectura). Importes en CENTAVOS. */

export type CuentaCC = {
  id: string; nombre: string; cuit: string | null; rol: string; compensable: boolean; terceroId: string;
  saldo: number; pendientes: number; importePendiente: number; masViejo: string | null; sinAplicar: number;
  aRevisar: MotivoRevision;
};
export type MotivoRevision = "pago_sin_factura" | "cobro_sin_factura" | null;
export type PermisosCC = { verSocios: boolean; puedeExportar: boolean; puedeCargar?: boolean };
export type ListaCC = {
  cuentas: CuentaCC[];
  totales: { teDeben: number; debes: number; aRevisar: number; cuentasARevisar: number };
  permisos: PermisosCC;
};

export type MovimientoCC = {
  clase: "documento" | "pago"; id: string; tipo: string; numero: string | null; fecha: string;
  efecto: number; importe: number; debe: number; haber: number; saldo: number;
  sucursal: string | null; observacion: string | null; enEspera: boolean; motivoEspera: string | null;
  importado: boolean; medios: string | null; aplicado: number; pendiente: number;
  aplicaciones: Array<{ id: string; importe: number }>;
  observaciones: ObservacionCC[];
};
export type ObservacionCC = {
  id: string; movimiento: string; clase: "documento" | "pago"; texto: string; visibleCliente: boolean;
  version: number; creadoPor: string; creadoEn: string; modificadoPor: string | null; modificadoEn: string | null;
};
export const LARGO_MAXIMO_OBSERVACION = 1000;
export type FichaCC = {
  cuenta: { id: string; nombre: string; cuit: string | null; rol: string; compensable: boolean };
  saldo: number; aRevisar: MotivoRevision; movimientos: MovimientoCC[]; permisos: PermisosCC;
};

/** Error con el código del servidor, para mostrar "en preparación" distinto de un error real. */
export class ErrorCC extends Error {
  readonly codigo: string | null;
  readonly estado: number;
  constructor(mensaje: string, codigo: string | null, estado: number) {
    super(mensaje);
    this.codigo = codigo;
    this.estado = estado;
  }
}

async function pedir<T>(url: string): Promise<T> {
  const r = await fetch(url, { credentials: "same-origin" });
  let data: (T & { ok?: boolean; error?: string; codigo?: string }) | null = null;
  try { data = await r.json(); } catch { /* respuesta no JSON */ }
  if (!r.ok || !data || data.ok === false) {
    throw new ErrorCC(data?.error || "No se pudo completar la consulta.", data?.codigo ?? null, r.status);
  }
  return data;
}

async function enviar<T>(url: string, cuerpo: unknown): Promise<T> {
  const r = await fetch(url, {
    method: "POST", credentials: "same-origin",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify(cuerpo),
  });
  let data: (T & { ok?: boolean; error?: string; codigo?: string }) | null = null;
  try { data = await r.json(); } catch { /* respuesta no JSON */ }
  if (!r.ok || !data || data.ok === false) {
    throw new ErrorCC(data?.error || "No se pudo guardar.", data?.codigo ?? null, r.status);
  }
  return data;
}
const URL_OBS = "/api/cuentas-corrientes?vista=cc-observacion";
export const crearObservacion = (cuenta: string, clase: "documento" | "pago", movimiento: string, texto: string, visibleCliente: boolean) =>
  enviar<{ observacion: ObservacionCC }>(URL_OBS, { accion: "crear", cuenta, movimiento: { clase, id: movimiento }, texto, visibleCliente });
export const editarObservacion = (o: ObservacionCC, texto: string, visibleCliente: boolean) =>
  enviar<{ observacion: ObservacionCC }>(URL_OBS, { accion: "editar", observacion: o.id, version: o.version, texto, visibleCliente });
export const eliminarObservacion = (o: ObservacionCC) =>
  enviar<{ observacion: ObservacionCC }>(URL_OBS, { accion: "eliminar", observacion: o.id, version: o.version });

export const obtenerCuentasCC = () => pedir<ListaCC>("/api/cuentas-corrientes?vista=cc-cuentas");
export const obtenerFichaCC = (id: string) =>
  pedir<FichaCC>(`/api/cuentas-corrientes?vista=cc-ficha&cuenta=${encodeURIComponent(id)}`);

// ---------------------------------------------------------------- formato
const pesos = new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS", minimumFractionDigits: 2 });
export const dinero = (centavos: number) => pesos.format(centavos / 100);
export const fechaCorta = (iso: string | null) => (iso ? iso.split("-").reverse().join("/") : "—");

export const ROLES_CC: Record<string, string> = { cliente: "Cliente", proveedor: "Proveedor", socio: "Socio", vinculada: "Vinculada" };
export const TIPOS_CC: Record<string, string> = {
  factura_emitida: "Factura emitida", remito_emitido: "Remito emitido", factura_recibida: "Factura recibida",
  remito_recibido: "Remito recibido", comprobante_recibido: "Comprobante", nota_credito: "Nota de crédito",
  nota_debito: "Nota de débito", prestamo_otorgado: "Préstamo otorgado", prestamo_recibido: "Préstamo recibido",
  gasto_por_cuenta: "Gasto por cuenta", saldo_inicial: "Saldo inicial", cobro: "Cobro", pago: "Pago",
};

/** Texto del saldo desde el punto de vista de la empresa (positivo = nos deben). */
export function leyendaSaldo(saldo: number, aRevisar: MotivoRevision = null): string {
  if (aRevisar === "pago_sin_factura") return "Pago sin factura";
  if (aRevisar === "cobro_sin_factura") return "Cobro sin factura";
  if (saldo > 0) return "Te debe";
  if (saldo < 0) return "Le debés";
  return "Al día";
}

/** CSV con ; (Excel en español) y comillas escapadas. Los importes salen en pesos con coma decimal. */
export function aCSV(filas: ReadonlyArray<ReadonlyArray<string | number | null>>): string {
  const celda = (v: string | number | null) => {
    const t = v === null ? "" : typeof v === "number" ? (v / 100).toFixed(2).replace(".", ",") : v;
    // Evita que Excel interprete el texto como fórmula (=, +, -, @).
    const seguro = /^[=+\-@]/.test(t) && typeof v !== "number" ? `'${t}` : t;
    return /[";\n]/.test(seguro) ? `"${seguro.replace(/"/g, '""')}"` : seguro;
  };
  return "﻿" + filas.map((f) => f.map(celda).join(";")).join("\r\n");
}

export function descargar(nombre: string, contenido: string) {
  const url = URL.createObjectURL(new Blob([contenido], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url; a.download = nombre; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
