/**
 * Proveedores por completar (Administración).
 * Para qué sirve: los proveedores creados desde los formularios de producto nacen solo con el
 * nombre. Esta lista le muestra a administración cuáles tienen datos esenciales sin cargar
 * (razón social, CUIT, condición de IVA, teléfono) para que los complete.
 * No crea campos ni modifica nada: solo LEE la tabla PROVEEDORES de la empresa.
 */
import { productoDeEmpresa } from "./alcance-operativo.js";

/** Datos esenciales que administración necesita de cada proveedor (campo de Airtable → nombre para mostrar). */
export const DATOS_ESENCIALES: ReadonlyArray<{ campo: string; etiqueta: string }> = [
  { campo: "RAZÓN SOCIAL", etiqueta: "Razón social" },
  { campo: "CUIT", etiqueta: "CUIT" },
  { campo: "CONDICIÓN I.V.A.", etiqueta: "Condición de IVA" },
  { campo: "TELÉFONO", etiqueta: "Teléfono" },
];

export type FichaProveedor = { id: string; fields: Record<string, unknown> };

export type ProveedorPorCompletar = {
  id: string;
  nombre: string;
  /** Etiquetas de los datos esenciales que faltan. */
  faltantes: string[];
  /** true si no tiene ninguno de los datos esenciales (solo el nombre). */
  soloNombre: boolean;
  /** Enlace directo para completarlo (undefined si no se pudo armar). */
  enlace?: string;
};

function textoDe(valor: unknown): string {
  if (typeof valor === "string") return valor.trim();
  if (typeof valor === "number") return String(valor);
  if (Array.isArray(valor)) return valor.map(textoDe).filter(Boolean).join(", ");
  if (valor && typeof valor === "object") {
    const o = valor as Record<string, unknown>;
    if (typeof o.name === "string") return o.name.trim();
  }
  return "";
}

/** Qué datos esenciales le faltan a un proveedor (vacío = completo). */
export function datosFaltantes(campos: Record<string, unknown>): string[] {
  return DATOS_ESENCIALES.filter((d) => !textoDe(campos[d.campo])).map((d) => d.etiqueta);
}

/**
 * Arma la lista: solo proveedores de ESA empresa con algún dato esencial sin cargar.
 * Orden: primero los que solo tienen el nombre, después por cantidad de datos faltantes
 * (de más a menos) y por último alfabético.
 */
export function armarListaPorCompletar(
  fichas: readonly FichaProveedor[],
  empresaId: string,
  enlaceDe: (proveedorId: string) => string | undefined = () => undefined,
): ProveedorPorCompletar[] {
  const lista: ProveedorPorCompletar[] = [];
  for (const ficha of fichas) {
    if (!productoDeEmpresa(ficha.fields, empresaId)) continue;
    const nombre = textoDe(ficha.fields["NOMBRE FANTASÍA"]);
    if (!nombre) continue;
    const faltantes = datosFaltantes(ficha.fields);
    if (faltantes.length === 0) continue;
    lista.push({
      id: ficha.id,
      nombre,
      faltantes,
      soloNombre: faltantes.length === DATOS_ESENCIALES.length,
      enlace: enlaceDe(ficha.id),
    });
  }
  return lista.sort((a, b) =>
    Number(b.soloNombre) - Number(a.soloNombre)
    || b.faltantes.length - a.faltantes.length
    || a.nombre.localeCompare(b.nombre, "es", { sensitivity: "base" }));
}

/**
 * Teléfono de cada proveedor de la empresa, por nombre (para el botón de WhatsApp de Compras).
 * Si se pasan `nombres`, devuelve solo esos. Ignora teléfonos vacíos o con solo guiones.
 */
export function telefonosDeProveedores(
  fichas: readonly FichaProveedor[],
  empresaId: string,
  nombres?: ReadonlySet<string>,
): Record<string, string> {
  const salida: Record<string, string> = {};
  for (const ficha of fichas) {
    if (!productoDeEmpresa(ficha.fields, empresaId)) continue;
    const nombre = textoDe(ficha.fields["NOMBRE FANTASÍA"]);
    const telefono = textoDe(ficha.fields["TELÉFONO"]);
    if (!nombre || !/\d/.test(telefono)) continue;
    if (nombres && !nombres.has(nombre)) continue;
    salida[nombre] = telefono;
  }
  return salida;
}
