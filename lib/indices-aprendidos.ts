/**
 * OPTIMA - Índices de temporada aprendidos de las ventas reales (lógica pura, sin red).
 *
 * Para qué sirve: a partir del historial mensual de ventas de cada grupo, calcula cuánto se vende cada
 * mes del año respecto de un mes "normal" (índice 1,0), y lo mezcla con los índices cargados a mano.
 *
 * Qué soluciona: los índices fijos no aprenden. Con esto, a medida que pasan los meses y los años, la
 * temporada se ajusta sola a lo que de verdad pasa en el negocio, sin confundir "el negocio creció"
 * con "es temporada alta" (se compara cada mes contra el nivel general de su período).
 */
import type { SerieMensual } from "./historial-temporada-semilla.js";

/** Menos de estos días con datos y el mes no cuenta (un mes a medio cargar distorsiona). */
export const DIAS_MINIMOS_POR_MES = 20;
/** Un grupo que vende menos que esto por día es demasiado ruidoso: se usan los índices de base. */
export const VENTA_DIARIA_MINIMA = 0.5;
/** Cantidad de observaciones (años) a partir de la cual el índice aprendido pesa el 100%. */
export const OBSERVACIONES_PARA_CONFIAR = 2;
/** El índice final nunca se aleja de la base más que esto (por arriba o por abajo). */
export const LIMITE_RESPECTO_A_BASE = 2;

export type ResultadoIndices = {
  /** Índice mensual final (enero..diciembre) ya mezclado con la base. */
  indices: number[];
  /** Cuántas observaciones tuvo cada mes (0 = sin datos, se usó la base). */
  observaciones: number[];
  /** Índice aprendido sin mezclar (null en los meses sin datos). */
  aprendido: Array<number | null>;
  /** true si se pudo aprender algo; false = se devolvió la base sin tocar. */
  usaAprendido: boolean;
};

function claveSiguiente(ym: string, n: number): string {
  const [a, m] = ym.split("-").map(Number);
  const t = a * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`;
}

/**
 * Une varias series (por ejemplo dos sucursales) sumando unidades y días de cada mes.
 * Solo cuentan los meses que tienen datos en TODAS las series con datos: si una sucursal no tiene un
 * mes, sumar solo la otra haría parecer que ese mes se vendió muy poco.
 */
export function sumarSeries(series: readonly SerieMensual[]): SerieMensual {
  const conDatos = series.filter((s) => Object.keys(s).length > 0);
  const salida: Record<string, [number, number]> = {};
  if (conDatos.length === 0) return salida;
  for (const ym of Object.keys(conDatos[0])) {
    if (!conDatos.every((s) => s[ym] !== undefined)) continue;
    salida[ym] = [
      conDatos.reduce((t, s) => t + s[ym][0], 0),
      Math.max(...conDatos.map((s) => s[ym][1])),
    ];
  }
  return salida;
}

/** Unidades por día de cada mes con datos suficientes. */
function ritmos(serie: SerieMensual): Map<string, number> {
  const m = new Map<string, number>();
  for (const [ym, [u, d]] of Object.entries(serie)) {
    if (d >= DIAS_MINIMOS_POR_MES && Number.isFinite(u) && u >= 0) m.set(ym, u / d);
  }
  return m;
}

/**
 * Nivel de referencia de cada mes: con 24 meses o más es el promedio móvil de 12 meses centrado en
 * ese mes (así el crecimiento o la caída del negocio no se confunden con temporada); con menos
 * historia es el promedio de todos los meses disponibles.
 */
function nivelDeReferencia(r: Map<string, number>): Map<string, number> {
  const claves = [...r.keys()].sort();
  const nivel = new Map<string, number>();
  const promedioTotal = claves.reduce((s, k) => s + (r.get(k) as number), 0) / Math.max(1, claves.length);
  for (const k of claves) {
    if (claves.length < 24) {
      nivel.set(k, promedioTotal);
      continue;
    }
    const vecinos: number[] = [];
    for (let i = -6; i <= 5; i += 1) {
      const v = r.get(claveSiguiente(k, i));
      if (v !== undefined) vecinos.push(v);
    }
    nivel.set(k, vecinos.length >= 9 ? vecinos.reduce((s, x) => s + x, 0) / vecinos.length : promedioTotal);
  }
  return nivel;
}

/**
 * Calcula los 12 índices de un grupo.
 * `base` son los índices cargados a mano (enero..diciembre) que se usan donde falta información.
 */
export function calcularIndicesAprendidos(
  serie: SerieMensual,
  base: readonly number[],
  /** Observaciones (años) mínimas de un mes para dejar de usar la base en ese mes. */
  observacionesMinimas = 1,
): ResultadoIndices {
  const sinCambios: ResultadoIndices = {
    indices: [...base],
    observaciones: Array(12).fill(0),
    aprendido: Array(12).fill(null),
    usaAprendido: false,
  };
  const r = ritmos(serie);
  if (r.size < 6) return sinCambios;
  const promedio = [...r.values()].reduce((s, x) => s + x, 0) / r.size;
  if (promedio < VENTA_DIARIA_MINIMA) return sinCambios;

  const nivel = nivelDeReferencia(r);
  const sumas: number[] = Array(12).fill(0);
  const cuentas: number[] = Array(12).fill(0);
  for (const [ym, ritmo] of r) {
    const ref = nivel.get(ym) as number;
    if (!(ref > 0)) continue;
    const mes = Number(ym.slice(5, 7)) - 1;
    sumas[mes] += ritmo / ref;
    cuentas[mes] += 1;
  }
  const aprendido: Array<number | null> = sumas.map((s, i) => (cuentas[i] > 0 ? s / cuentas[i] : null));
  // Los meses sin datos se rellenan con la base escalada al mismo nivel, para que el conjunto sea coherente.
  const conDato = aprendido.map((v, i) => (v === null ? null : { v, b: base[i] }));
  const sumaApr = conDato.reduce((s, x) => s + (x ? x.v : 0), 0);
  const sumaBase = conDato.reduce((s, x) => s + (x ? x.b : 0), 0);
  const escala = sumaBase > 0 ? sumaApr / sumaBase : 1;

  const indices = base.map((b, i) => {
    const a = aprendido[i];
    if (a === null || cuentas[i] < observacionesMinimas) return b;
    const peso = Math.min(1, cuentas[i] / OBSERVACIONES_PARA_CONFIAR);
    // El índice aprendido se pone en la misma escala que la base (promedio de los meses con dato).
    const aprendidoEnEscalaBase = escala > 0 ? a / escala : a;
    const mezcla = peso * aprendidoEnEscalaBase + (1 - peso) * b;
    const piso = b / LIMITE_RESPECTO_A_BASE;
    const techo = b * LIMITE_RESPECTO_A_BASE;
    return Math.round(Math.min(techo, Math.max(piso, mezcla)) * 100) / 100;
  });
  return { indices, observaciones: cuentas, aprendido: aprendido.map((v) => (v === null ? null : Math.round(v * 100) / 100)), usaAprendido: true };
}

/**
 * Elige la serie de una sucursal si ya tiene al menos 12 meses con datos; si no, usa la suma de todas
 * las sucursales (más datos, menos ruido).
 */
export function elegirSerie(
  porSucursal: Readonly<Record<string, SerieMensual>>,
  sucursal: string,
  mesesMinimos = 12,
): SerieMensual {
  const propia = porSucursal[sucursal];
  if (propia && ritmos(propia).size >= mesesMinimos) return propia;
  return sumarSeries(Object.values(porSucursal));
}
