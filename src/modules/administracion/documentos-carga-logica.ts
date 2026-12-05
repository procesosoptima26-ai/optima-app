/** OPTIMA · Administración → Documentos — reglas de la bandeja de carga (sin pantalla, para poder probarlas). */
import type { CargaDocumento, EstadoLectura, LecturaComprobante } from "../cuentas-corrientes/cuentas-corrientes.api";
import { ladoPorRol, TIPOS_POR_ROL, type Rol } from "../cuentas-corrientes/documentos-logica";

export const MAX_POR_TANDA = 20;
export type EstadoItem = "preparando" | "leyendo" | "error" | EstadoLectura | "guardando" | "guardada" | "descartada";
export type ItemBandeja = {
  id: string; nombre: string; estado: EstadoItem; error?: string;
  archivo?: { b64: string; mime: string }; lectura?: LecturaComprobante; guardadoComo?: string;
};

export const ETIQUETA_ESTADO: Record<EstadoItem, string> = {
  preparando: "Preparando…", leyendo: "Leyendo…", error: "No se pudo leer", lista: "✅ Lista", revisar: "⚠️ Revisar",
  nueva: "🆕 Proveedor nuevo", repetida: "⛔ Ya cargada", guardando: "Guardando…", guardada: "✔ Guardada", descartada: "Descartada",
};

/** Pedido de carga armado directamente desde la lectura (para "Confirmar todas las listas"). Null si falta algo. */
export function pedidoDesdeLectura(item: ItemBandeja): CargaDocumento | null {
  const l = item.lectura, cuenta = l?.tercero.cuenta;
  if (!l || !cuenta || !item.archivo) return null;
  const p = l.propuesta;
  if (!p.tipo || !p.numero || !p.fecha || !p.importe) return null;
  if (!(TIPOS_POR_ROL[cuenta.rol as Rol] ?? []).includes(p.tipo)) return null;
  const nota = p.tipo === "nota_credito" || p.tipo === "nota_debito";
  const lado = nota ? (ladoPorRol(cuenta.rol) ?? p.lado) : null;
  if (nota && !lado) return null;
  const desglose = Object.keys(p.desglose).length ? p.desglose : null;
  if (p.tipo.startsWith("factura")) {
    const suma = desglose ? Object.values(desglose).reduce((s, n) => s + n, 0) : 0;
    if (suma !== p.importe) return null;
  }
  return {
    cuenta: cuenta.id, tipo: p.tipo, lado, numero: p.numero, fecha: p.fecha, sucursal: null, importe: p.importe, desglose,
    categoria: p.categoria, observacion: null, aplicaciones: [],
    vencimiento: p.tipo !== "nota_credito" && p.vencimiento && p.vencimiento >= p.fecha ? p.vencimiento : null,
    foto: item.archivo.b64, lecturaIa: l.lectura,
  };
}

/** Las que se confirman con un solo botón: solo las "lista" con pedido completo. */
export const listasParaConfirmar = (items: readonly ItemBandeja[]) =>
  items.filter((i) => i.estado === "lista" && pedidoDesdeLectura(i) !== null);

/** Después de dar de alta al proveedor (o cliente), la factura queda para revisar con su cuenta nueva. */
export function conCuentaNueva(item: ItemBandeja, cuenta: { id: string; nombre: string; rol: string }): ItemBandeja {
  if (!item.lectura) return item;
  return { ...item, estado: "revisar",
    lectura: { ...item.lectura, estado: "revisar", tercero: { ...item.lectura.tercero, nombre: cuenta.nombre, rol: cuenta.rol, cuenta } } };
}

export const resumenBandeja = (items: readonly ItemBandeja[]) => {
  const n = (e: EstadoItem) => items.filter((i) => i.estado === e).length;
  return { listas: listasParaConfirmar(items).length, revisar: n("revisar"), nuevas: n("nueva"), repetidas: n("repetida"),
    errores: n("error"), guardadas: n("guardada"), enCurso: n("preparando") + n("leyendo") + n("guardando") };
};
