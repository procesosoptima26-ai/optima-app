/**
 * OPTIMA - Historial de ventas por grupo y cálculo de los índices de temporada que usa Compras.
 *
 * Para qué sirve: cada vez que Compras lee las ventas de los últimos 60 días, guarda el total de cada
 * día por grupo (para siempre, es un dato muy chico) y con ese historial recalcula los índices de
 * temporada, partiendo del primer año que se cargó desde los archivos de ventas.
 *
 * Qué soluciona: que la temporada se ajuste sola a lo que realmente pasa en el negocio. Si algo falla
 * (red, Redis), Compras sigue funcionando con los índices cargados a mano.
 */
import {
  INDICE_ESTACIONAL, clasificarGrupo, type GrupoCompra,
} from "./compras-reglas.js";
import { calcularIndicesAprendidos, elegirSerie } from "./indices-aprendidos.js";
import { HISTORIAL_SEMILLA, type HistorialPorGrupo, type SerieMensual } from "./historial-temporada-semilla.js";

/** Total vendido de cada grupo en un día. */
export type TotalesDelDia = Record<string, number>;
/** Ventas de un día de UNA sucursal: producto -> cantidad. */
export type VentasDeSucursal = Record<string, number>;

/** Primer día que cubre el sistema vivo; antes de esta fecha manda la semilla de los archivos. */
export const INICIO_HISTORIAL_VIVO = "2026-10-01";
export const CLAVES_SUCURSAL = ["BELLA", "GOYA"] as const;

export type ProductoParaGrupo = { productoId: string; codigo: string; nombre: string; categoria: string | null };

const NOMBRE_EXCLUIDO = /ocupad/i;
const CODIGOS_EXCLUIDOS = new Set(["10002", "10004"]);
const GRUPOS = Object.keys(INDICE_ESTACIONAL) as GrupoCompra[];

/**
 * Grupos con temporada marcada, cuyos índices ya se revisaron con las ventas reales (28-11-2026).
 * En ellos se aprende desde el primer año. Los demás grupos son casi planos: con un solo año de datos
 * el crecimiento o la caída del negocio se confundiría con temporada, así que recién aprenden cuando
 * cada mes tiene al menos dos años de historia.
 */
export const GRUPOS_CON_TEMPORADA_REVISADA: ReadonlySet<GrupoCompra> = new Set<GrupoCompra>([
  "HELADOS", "BEBIDAS", "CERVEZAS_Y_VINOS", "NAVIDENOS", "GOLOSINAS",
]);

/** Grupo de cada producto (mismas reglas y exclusiones que el cálculo de Compras). */
export function grupoPorProducto(productos: readonly ProductoParaGrupo[]): Map<string, GrupoCompra> {
  const m = new Map<string, GrupoCompra>();
  for (const p of productos) {
    if (CODIGOS_EXCLUIDOS.has(p.codigo.replace(/^0+(?=\d)/, "")) || NOMBRE_EXCLUIDO.test(p.nombre)) continue;
    m.set(p.productoId, clasificarGrupo(p.nombre, p.categoria));
  }
  return m;
}

/** Suma las ventas de un día por grupo. Los productos sin grupo (excluidos o desconocidos) no cuentan. */
export function totalesPorGrupoDelDia(
  ventas: VentasDeSucursal | undefined,
  grupos: ReadonlyMap<string, GrupoCompra>,
): TotalesDelDia {
  const salida: TotalesDelDia = {};
  for (const [productoId, cantidad] of Object.entries(ventas ?? {})) {
    const g = grupos.get(productoId);
    if (!g || !Number.isFinite(cantidad) || cantidad <= 0) continue;
    salida[g] = Math.round(((salida[g] ?? 0) + cantidad) * 1000) / 1000;
  }
  return salida;
}

/** Pasa los totales por día guardados a series mensuales por grupo: [unidades, días con dato]. */
export function seriesVivasDesdeDias(dias: ReadonlyMap<string, TotalesDelDia>): HistorialPorGrupo {
  const diasPorMes = new Map<string, number>();
  const unidades = new Map<string, Map<string, number>>();
  for (const [dia, totales] of dias) {
    const ym = dia.slice(0, 7);
    diasPorMes.set(ym, (diasPorMes.get(ym) ?? 0) + 1);
    for (const [g, u] of Object.entries(totales)) {
      const porMes = unidades.get(g) ?? new Map<string, number>();
      porMes.set(ym, (porMes.get(ym) ?? 0) + u);
      unidades.set(g, porMes);
    }
  }
  const salida: HistorialPorGrupo = {};
  for (const g of GRUPOS) {
    const serie: Record<string, readonly [number, number]> = {};
    for (const [ym, d] of diasPorMes) serie[ym] = [Math.round((unidades.get(g)?.get(ym) ?? 0) * 10) / 10, d];
    salida[g] = serie;
  }
  return salida;
}

/** Por cada mes se queda con la fuente que tenga más días cubiertos (si empatan, la viva). */
export function combinarSemillaYVivo(semilla: SerieMensual | undefined, vivo: SerieMensual | undefined): SerieMensual {
  const salida: Record<string, readonly [number, number]> = { ...(semilla ?? {}) };
  for (const [ym, dato] of Object.entries(vivo ?? {})) {
    const previo = salida[ym];
    if (!previo || dato[1] >= previo[1]) salida[ym] = dato;
  }
  return salida;
}

function diasEntre(desde: string, hastaExcluido: string): string[] {
  const salida: string[] = [];
  const fin = Date.parse(hastaExcluido + "T00:00:00Z");
  for (let t = Date.parse(desde + "T00:00:00Z"); t < fin; t += 86_400_000) {
    salida.push(new Date(t).toISOString().slice(0, 10));
  }
  return salida;
}

export type DependenciasHistorial = {
  leer: (clave: string, dias: readonly string[]) => Promise<Map<string, TotalesDelDia>>;
  guardar: (clave: string, dia: string, totales: TotalesDelDia) => Promise<void>;
};

export type EntradaHistorial = {
  /** Sucursal que se está mirando ("BELLA" o "GOYA"). */
  clave: string;
  hoy: string;
  /** Ventas ya leídas de los últimos 60 días: día -> sucursal Core -> producto -> cantidad. */
  porDia: ReadonlyMap<string, Record<string, Record<string, number>>>;
  sucursalCoreId: string;
  grupos: ReadonlyMap<string, GrupoCompra>;
  semilla?: Readonly<Record<string, HistorialPorGrupo>>;
  inicioVivo?: string;
};

/**
 * 1) Guarda los totales por grupo de los días cerrados que todavía no estaban guardados.
 * 2) Relee todo el historial guardado y calcula los índices de cada grupo para esta sucursal.
 * Devuelve solo los grupos donde pudo aprender algo; el resto sigue con los índices cargados a mano.
 */
export async function actualizarYCalcularIndices(
  e: EntradaHistorial,
  dep: DependenciasHistorial,
): Promise<Partial<Record<GrupoCompra, number[]>>> {
  const inicio = e.inicioVivo ?? INICIO_HISTORIAL_VIVO;
  const cerrados = [...e.porDia.keys()].filter((d) => d < e.hoy && d >= inicio).sort();
  if (cerrados.length > 0) {
    const guardados = await dep.leer(e.clave, cerrados);
    for (const dia of cerrados) {
      if (guardados.has(dia)) continue;
      await dep.guardar(e.clave, dia, totalesPorGrupoDelDia(e.porDia.get(dia)?.[e.sucursalCoreId], e.grupos));
    }
  }
  const semilla = e.semilla ?? HISTORIAL_SEMILLA;
  const todosLosDias = diasEntre(inicio, e.hoy);
  const historialPorSucursal: Record<string, HistorialPorGrupo> = {};
  for (const clave of CLAVES_SUCURSAL) {
    const dias = todosLosDias.length > 0 ? await dep.leer(clave, todosLosDias) : new Map<string, TotalesDelDia>();
    const vivo = seriesVivasDesdeDias(dias);
    const hist: HistorialPorGrupo = {};
    for (const g of GRUPOS) hist[g] = combinarSemillaYVivo(semilla[clave]?.[g], vivo[g]);
    historialPorSucursal[clave] = hist;
  }
  const salida: Partial<Record<GrupoCompra, number[]>> = {};
  for (const g of GRUPOS) {
    const series = Object.fromEntries(CLAVES_SUCURSAL.map((c) => [c, historialPorSucursal[c][g] ?? {}]));
    const r = calcularIndicesAprendidos(
      elegirSerie(series, e.clave), INDICE_ESTACIONAL[g], GRUPOS_CON_TEMPORADA_REVISADA.has(g) ? 1 : 2,
    );
    if (r.usaAprendido) salida[g] = r.indices;
  }
  return salida;
}
