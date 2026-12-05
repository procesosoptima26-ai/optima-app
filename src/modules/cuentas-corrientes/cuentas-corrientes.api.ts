/** Cuentas Corrientes — llamadas a la API. Importes en CENTAVOS. */

export type CuentaCC = {
  id: string; nombre: string; cuit: string | null; rol: string; compensable: boolean; terceroId: string;
  saldo: number; pendientes: number; importePendiente: number; masViejo: string | null; sinAplicar: number;
  aRevisar: MotivoRevision;
  vencido?: number;
};
export type MotivoRevision = "pago_sin_factura" | "cobro_sin_factura" | null;
export type PermisosCC = { verSocios: boolean; puedeExportar: boolean; puedeCargar?: boolean; puedeAnular?: boolean };
export type ListaCC = {
  cuentas: CuentaCC[];
  totales: { teDeben: number; debes: number; aRevisar: number; cuentasARevisar: number;
    vencidoACobrar?: number; vencidoAPagar?: number; cuentasVencidas?: number };
  permisos: PermisosCC;
};

export type MovimientoCC = {
  clase: "documento" | "pago"; id: string; tipo: string; numero: string | null; fecha: string;
  efecto: number; importe: number; debe: number; haber: number; saldo: number;
  sucursal: string | null; observacion: string | null; enEspera: boolean; motivoEspera: string | null;
  importado: boolean; medios: string | null; aplicado: number; pendiente: number;
  aplicaciones: Array<{ id: string; importe: number }>;
  observaciones: ObservacionCC[];
  firmado?: boolean;
  compensacion?: { id: string; numero: number } | null;
  vencimiento?: string | null;
  conFoto?: boolean;
};
export type ObservacionCC = {
  id: string; movimiento: string; clase: "documento" | "pago"; texto: string; visibleCliente: boolean;
  version: number; creadoPor: string; creadoEn: string; modificadoPor: string | null; modificadoEn: string | null;
};
export const LARGO_MAXIMO_OBSERVACION = 1000;
export type AnuladoCC = { clase: "documento" | "pago"; id: string; tipo: string; numero: string | null; fecha: string; efecto: number;
  importe: number; importado: boolean; medios: string | null; anuladoPor: string | null; anuladoEn: string | null; motivo: string | null;
  observaciones: ObservacionCC[]; compensacion?: { id: string; numero: number } | null };
export type FichaCC = {
  cuenta: { id: string; nombre: string; cuit: string | null; rol: string; compensable: boolean };
  saldo: number; aRevisar: MotivoRevision; movimientos: MovimientoCC[]; anulados?: AnuladoCC[]; permisos: PermisosCC;
  contraparte?: { id: string; rol: string } | null;
  sucursales?: string[];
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

// ---------------------------------------------------------------- cobros y pagos
export type MedioCarga =
  | { medio: "efectivo"; importe: number; sucursal: string }
  | { medio: "transferencia"; importe: number; operacion: string | null }
  | { medio: "cheque" | "echeq"; importe: number; numero: string; banco: string; librador?: string; fechaPago?: string }
  | { medio: "cartera"; importe: number; cheque: string }
  | { medio: "tarjeta"; importe: number }
  | { medio: "especie"; importe: number; detalle: string };
export type AplicacionCarga = { documento: string; importe: number };
export type ResultadoPago = { pago: string; numero: number | null; sentido: "cobro" | "pago"; total: number; aplicado: number; aFavor: number };
export type PagoDetalle = {
  id: string; cuentaId: string; cuenta: string; cuit: string | null; rol: string; sentido: "cobro" | "pago"; numero: number | null;
  fecha: string; total: number; estado: string; observacion: string | null; importado: boolean; creadoPor: string;
  anulado: { por: string | null; en: string | null; motivo: string | null } | null; saldoResultante: number;
  medios: Array<{ medio: string; importe: number; sucursal: string | null; referencia: string | null; detalle: string | null;
    fechaPago: string | null; estadoEcheq: string | null }>;
  aplicaciones: Array<{ tipo: string; numero: string | null; fecha: string; importe: number; vigente: boolean }>;
  firma?: FirmaCC | null;
};
export type FirmaCC = { nombre: string; dni: string | null; imagen: string; tomadaPor: string; tomadaEn: string; codigo: string; verificada: boolean };
export const firmarPago = (pago: string, nombre: string, dni: string | null, imagen: string) =>
  enviar<{ firma: Omit<FirmaCC, "imagen" | "verificada"> }>("/api/cuentas-corrientes?vista=cc-firma", { pago, nombre, dni, imagen });

/** "2026-12-05 11:50:00.123+00" (formato de PostgreSQL) → "05/12/2026 08:50" en hora de Argentina. */
export function fechaHoraArgentina(valor: string): string {
  const iso = valor.trim().replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00");
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return valor;
  return new Intl.DateTimeFormat("es-AR", { timeZone: "America/Argentina/Buenos_Aires", day: "2-digit", month: "2-digit",
    year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(d).replace(",", "");
}
/** Link para firmar a distancia: vale 72 horas y sirve una vez. */
export const crearLinkFirma = (pago: string, empresaNombre: string) =>
  enviar<{ token: string; venceEn: string; horas: number }>("/api/cuentas-corrientes?vista=cc-firma-link", { pago, empresaNombre });
/** Link para mandar el resumen de cuenta: vale 7 días y se puede abrir varias veces. */
export const crearLinkResumen = (cuenta: string, desde: string, hasta: string, empresaNombre: string) =>
  enviar<{ token: string; venceEn: string; dias: number }>("/api/cuentas-corrientes?vista=cc-resumen-link", { cuenta, desde, hasta, empresaNombre });
export const urlResumen = (origen: string, token: string) => `${origen}/resumen.html#t=${token}`;
/** Antigüedad de lo pendiente: 0-30, 31-60, 61-90 y más de 90 días desde la fecha del comprobante. */
export function antiguedad(pendientes: ReadonlyArray<{ fecha: string; pendiente: number }>, hoy: string) {
  const tramos = [{ etiqueta: "0 a 30 días", total: 0 }, { etiqueta: "31 a 60 días", total: 0 }, { etiqueta: "61 a 90 días", total: 0 }, { etiqueta: "Más de 90 días", total: 0 }];
  const dia = (iso: string) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));
  for (const p of pendientes) {
    const d = Math.floor((dia(hoy) - dia(p.fecha)) / 86_400_000);
    tramos[d <= 30 ? 0 : d <= 60 ? 1 : d <= 90 ? 2 : 3].total += p.pendiente;
  }
  return tramos;
}
// ---------------------------------------------------------------- cheques recibidos (cartera)
export type ChequeRecibido = {
  id: string; tipo: "cheque" | "echeq"; numero: string; banco: string; librador: string; importe: number;
  fechaRecibido: string; fechaCobro: string; vence: string; estado: string; depositadoEn: string | null; acreditadoEn: string | null;
  motivo: string | null; cliente: string; cuentaId: string; cobroNumero: number | null; entregadoA: string | null;
};
export type AvisoCheques = { cantidad: number; total: number };
export type ListaCheques = { hoy: string; cheques: ChequeRecibido[]; puedeCargar: boolean;
  avisos: { paraDepositarHoy: AvisoCheques; proximos7: AvisoCheques; porVencer7: AvisoCheques; vencidos: AvisoCheques; enCartera: AvisoCheques; depositados: AvisoCheques } };
export const obtenerCheques = () => pedir<ListaCheques>("/api/cuentas-corrientes?vista=cc-cheques");
export const accionCheque = (cuerpo: { accion: "depositar" | "acreditar"; cheque: string; fecha: string } | { accion: "rechazar" | "volver_cartera"; cheque: string; motivo: string }) =>
  enviar<{ cheque: string; estado: string }>("/api/cuentas-corrientes?vista=cc-cheque", cuerpo);
export const ESTADOS_CHEQUE: Record<string, string> = { en_cartera: "En cartera", depositado: "Depositado", acreditado: "Acreditado",
  rechazado: "Rechazado", entregado: "Entregado", anulado: "Anulado" };

// ---------------------------------------------------------------- carga por foto (IA + QR)
export type PropuestaFoto = {
  tipo: string | null; lado: "emitida" | "recibida" | null; numero: string | null; fecha: string | null; vencimiento: string | null;
  importe: number | null; desglose: Record<string, number>; categoria: string | null;
  fuentes: { numero: "qr" | "ia" | null; fecha: "qr" | "ia" | null; importe: "qr" | "ia" | null };
};
export type EstadoLectura = "lista" | "revisar" | "nueva" | "repetida";
export type LecturaComprobante = {
  estado: EstadoLectura; propuesta: PropuestaFoto; avisos: string[]; notas?: string[]; lectura: Record<string, unknown>; mime: string;
  tercero: { cuit: string | null; nombre: string | null; rol: string; lado: "emitida" | "recibida" | null;
    cuenta: { id: string; nombre: string; rol: string } | null };
};
/** Lee una foto o PDF: identifica al proveedor/cliente por CUIT y propone los datos. No guarda nada. */
export const leerComprobante = (archivo: string, qrTexto: string | null) =>
  enviar<LecturaComprobante>("/api/cuentas-corrientes?vista=cc-documento-lectura", { archivo, qrTexto });
export const obtenerFotoComprobante = (id: string) =>
  pedir<{ mime: string; imagen: string }>(`/api/cuentas-corrientes?vista=cc-documento-imagen&id=${encodeURIComponent(id)}`);

/** El código va después de "#": el navegador no lo manda al servidor ni lo guarda en registros. */
export const urlFirma = (origen: string, token: string) => `${origen}/firmar.html#t=${token}`;
const URL_PAGO = "/api/cuentas-corrientes?vista=cc-pago";
export const registrarPago = (cuerpo: { cuenta: string; sentido: "cobro" | "pago"; fecha: string; medios: MedioCarga[];
  aplicaciones: AplicacionCarga[]; observacion: string | null }) => enviar<ResultadoPago>(URL_PAGO, { accion: "registrar", ...cuerpo });
export const aplicarSaldo = (pago: string, aplicaciones: AplicacionCarga[]) => enviar<ResultadoPago>(URL_PAGO, { accion: "aplicar", pago, aplicaciones });
export const anularPago = (pago: string, motivo: string) => enviar<ResultadoPago>(URL_PAGO, { accion: "anular", pago, motivo });
export const obtenerPago = (id: string) => pedir<{ pago: PagoDetalle }>(`/api/cuentas-corrientes?vista=cc-pago&pago=${encodeURIComponent(id)}`);

// ---------------------------------------------------------------- comprobantes y cuentas nuevas
const URL_DOC = "/api/cuentas-corrientes?vista=cc-documento";
export type CargaDocumento = { cuenta: string; tipo: string; lado: "emitida" | "recibida" | null; numero: string | null; fecha: string;
  sucursal: string | null; importe: number; desglose: Record<string, number> | null; categoria: string | null;
  observacion: string | null; aplicaciones: AplicacionCarga[]; vencimiento: string | null;
  foto?: string | null; lecturaIa?: Record<string, unknown> | null };
export const cargarDocumento = (cuerpo: CargaDocumento) =>
  enviar<{ documento: string; efecto: number; aplicado: number }>(URL_DOC, { accion: "cargar", ...cuerpo });
export const aplicarNotaCredito = (notaCredito: string, aplicaciones: AplicacionCarga[]) =>
  enviar<{ documento: string; aplicado: number; disponible: number }>(URL_DOC, { accion: "aplicar_nc", notaCredito, aplicaciones });
export const cambiarEspera = (documento: string, enEspera: boolean, motivo: string | null) =>
  enviar<{ documento: string; enEspera: boolean }>(URL_DOC, enEspera ? { accion: "espera", documento, enEspera, motivo } : { accion: "espera", documento, enEspera });
export const anularDocumento = (documento: string, motivo: string) =>
  enviar<{ documento: string; desaplicadas: number; importeDesaplicado: number }>(URL_DOC, { accion: "anular", documento, motivo });
export const altaCuenta = (cuerpo: { nombre: string; cuit: string | null; rol: string; condicionIva: string | null; telefono: string | null; email: string | null }) =>
  enviar<{ cuenta: string; nombre: string; terceroExistente: boolean }>(URL_DOC, { accion: "alta_cuenta", ...cuerpo });

// ---------------------------------------------------------------- compensaciones
const URL_COMP = "/api/cuentas-corrientes?vista=cc-compensacion";
export type CompensacionDetalle = { id: string; numero: number; fecha: string; total: number; anulada: boolean; observacion: string | null;
  creadoPor: string; nombre: string; cuit: string | null; anulado: { por: string | null; en: string | null; motivo: string | null } | null;
  ventas: Array<{ tipo: string; numero: string | null; fecha: string; importe: number }>;
  compras: Array<{ tipo: string; numero: string | null; fecha: string; importe: number }> };
export type ResultadoCompensacion = { compensacion: string; numero: number; total: number };
export const registrarCompensacion = (cuerpo: { cuentaCliente: string; cuentaProveedor: string; fecha: string;
  aplicacionesCliente: AplicacionCarga[]; aplicacionesProveedor: AplicacionCarga[]; observacion: string | null }) =>
  enviar<ResultadoCompensacion>(URL_COMP, { accion: "registrar", ...cuerpo });
export const anularCompensacion = (compensacion: string, motivo: string) =>
  enviar<ResultadoCompensacion>(URL_COMP, { accion: "anular", compensacion, motivo });
export const obtenerCompensacion = (id: string) => pedir<{ compensacion: CompensacionDetalle }>(`${URL_COMP}&id=${encodeURIComponent(id)}`);
/** "COMP-000012". */
export const numeroCompensacion = (n: number | string | null | undefined) => (n == null || n === "" ? "" : `COMP-${String(n).padStart(6, "0")}`);

/** "REC-000012" para cobros, "OP-000012" para pagos (órdenes de pago). */
export const numeroComprobante = (sentido: string, numero: number | string | null) =>
  numero == null || numero === "" ? "" : `${sentido === "pago" ? "OP" : "REC"}-${String(numero).padStart(6, "0")}`;

/** Convierte lo que escribe la persona ("1.234,56", "1234,5", "1234.56", "$ 1.000") a centavos. null si no es válido. */
export function aCentavos(texto: string): number | null {
  let t = texto.replace(/[\s$]/g, "");
  if (!t) return null;
  if (t.includes(",")) t = t.replace(/\./g, "").replace(",", ".");
  else if (!/^\d+\.\d{1,2}$/.test(t)) t = t.replace(/\./g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const c = Math.round(Number(t) * 100);
  return Number.isSafeInteger(c) && c > 0 ? c : null;
}
/** Centavos → texto editable "1234,56". */
export const aTextoPesos = (c: number) => (c / 100).toFixed(2).replace(".", ",");

export type EcheqAPagar = { id: string; fechaPago: string; numero: string; banco: string | null; importe: number; aceptado: boolean;
  pagoId: string; pagoNumero: number | null; importado: boolean; cuentaId: string; nombre: string; cuit: string | null };
export type EcheqsAPagar = { desde: string; hasta: string; echeqs: EcheqAPagar[]; dias: Array<{ fecha: string; total: number; cantidad: number }>; total: number };
export const obtenerEcheqsAPagar = (desde: string, hasta: string) =>
  pedir<EcheqsAPagar>(`/api/cuentas-corrientes?vista=cc-echeqs&desde=${encodeURIComponent(desde)}&hasta=${encodeURIComponent(hasta)}`);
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
