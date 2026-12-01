import assert from "node:assert/strict";
import test from "node:test";
import {
  actualizarYCalcularIndices, combinarSemillaYVivo, grupoPorProducto, seriesVivasDesdeDias,
  totalesPorGrupoDelDia, type TotalesDelDia,
} from "../lib/historial-temporada.js";
import { HISTORIAL_SEMILLA } from "../lib/historial-temporada-semilla.js";
import { INDICE_ESTACIONAL, factorDeTemporada } from "../lib/compras-reglas.js";

const PRODUCTOS = [
  { productoId: "h", codigo: "1", nombre: "Helado Sape! Limón 500gr", categoria: null },
  { productoId: "g", codigo: "2", nombre: "Producto de prueba", categoria: null },
  { productoId: "b", codigo: "10002", nombre: "Bolsa camiseta Frioteka", categoria: null },
  { productoId: "o", codigo: "3", nombre: "Ocupado 7", categoria: null },
];

test("grupoPorProducto: asigna grupo y deja afuera bolsas y 'Ocupado'", () => {
  const m = grupoPorProducto(PRODUCTOS);
  assert.equal(m.get("h"), "HELADOS");
  assert.equal(m.get("g"), "GENERAL");
  assert.equal(m.has("b"), false);
  assert.equal(m.has("o"), false);
});

test("totalesPorGrupoDelDia: suma por grupo e ignora lo que no tiene grupo", () => {
  const m = grupoPorProducto(PRODUCTOS);
  assert.deepEqual(totalesPorGrupoDelDia({ h: 3, g: 2, b: 50, zz: 9 }, m), { HELADOS: 3, GENERAL: 2 });
  assert.deepEqual(totalesPorGrupoDelDia(undefined, m), {});
});

test("seriesVivasDesdeDias: unidades del mes y días con dato (también los días sin ventas)", () => {
  const dias = new Map<string, TotalesDelDia>([
    ["2026-10-01", { HELADOS: 5 }], ["2026-10-02", {}], ["2026-11-01", { HELADOS: 2.5 }],
  ]);
  const s = seriesVivasDesdeDias(dias);
  assert.deepEqual(s.HELADOS["2026-10"], [5, 2]);
  assert.deepEqual(s.HELADOS["2026-11"], [2.5, 1]);
  assert.deepEqual(s.GENERAL["2026-10"], [0, 2]);
});

test("combinarSemillaYVivo: por mes gana la fuente con más días, y la viva si empatan", () => {
  const semilla = { "2026-10": [310, 31], "2026-11": [260, 26] } as const;
  const vivo = { "2026-10": [290, 30], "2026-11": [300, 30], "2026-12": [10, 1] } as const;
  const c = combinarSemillaYVivo(semilla, vivo);
  assert.deepEqual(c["2026-10"], [310, 31]);
  assert.deepEqual(c["2026-11"], [300, 30]);
  assert.deepEqual(c["2026-12"], [10, 1]);
});

function memoria() {
  const guardado = new Map<string, TotalesDelDia>();
  const escrituras: string[] = [];
  return {
    escrituras,
    guardado,
    dep: {
      leer: async (clave: string, dias: readonly string[]) => {
        const m = new Map<string, TotalesDelDia>();
        for (const d of dias) {
          const v = guardado.get(`${clave}|${d}`);
          if (v) m.set(d, v);
        }
        return m;
      },
      guardar: async (clave: string, dia: string, t: TotalesDelDia) => {
        escrituras.push(`${clave}|${dia}`);
        guardado.set(`${clave}|${dia}`, t);
      },
    },
  };
}

test("actualizarYCalcularIndices: guarda los días cerrados nuevos una sola vez y no pisa los viejos", async () => {
  const mem = memoria();
  mem.guardado.set("BELLA|2026-11-29", { HELADOS: 99 });
  const porDia = new Map([
    ["2026-11-29", { sc: { h: 1 } }], ["2026-11-30", { sc: { h: 4, g: 2 } }], ["2026-12-01", { sc: { h: 7 } }],
  ]);
  const entrada = { clave: "BELLA", hoy: "2026-12-01", porDia, sucursalCoreId: "sc", grupos: grupoPorProducto(PRODUCTOS) };
  await actualizarYCalcularIndices(entrada, mem.dep);
  assert.deepEqual(mem.escrituras, ["BELLA|2026-11-30"]); // hoy (12-01) no se guarda; 11-29 ya estaba
  assert.deepEqual(mem.guardado.get("BELLA|2026-11-29"), { HELADOS: 99 });
  assert.deepEqual(mem.guardado.get("BELLA|2026-11-30"), { HELADOS: 4, GENERAL: 2 });
  await actualizarYCalcularIndices(entrada, mem.dep);
  assert.deepEqual(mem.escrituras, ["BELLA|2026-11-30"]); // la segunda vez no escribe nada
});

test("actualizarYCalcularIndices: con la semilla real aprende helados (pico en verano) y devuelve 12 meses", async () => {
  const mem = memoria();
  // Octubre de Bella Vista completo en el historial vivo (el archivo termina en septiembre).
  for (let d = 1; d <= 31; d += 1) mem.guardado.set(`BELLA|2026-10-${String(d).padStart(2, "0")}`, { HELADOS: 9, GENERAL: 150 });
  const r = await actualizarYCalcularIndices(
    { clave: "BELLA", hoy: "2026-12-01", porDia: new Map(), sucursalCoreId: "sc", grupos: grupoPorProducto(PRODUCTOS) },
    mem.dep,
  );
  const helados = r.HELADOS as number[];
  assert.equal(helados.length, 12);
  assert.ok(helados[1] > helados[5] * 2, `feb ${helados[1]} vs jun ${helados[5]}`);
  assert.ok(Object.values(r).every((t) => (t as number[]).every((n) => n > 0 && Number.isFinite(n))));
  // Con un solo año, los grupos casi planos (almacén, general...) todavía no aprenden: siguen con los índices fijos.
  assert.deepEqual(r.ALMACEN, INDICE_ESTACIONAL.ALMACEN);
  assert.deepEqual(r.GENERAL, INDICE_ESTACIONAL.GENERAL);
  // Un grupo cuyos meses vienen de la base (sin datos) nunca queda en cero ni rompe el cálculo del factor.
  const f = factorDeTemporada("HELADOS", "2026-12-01", 10, 60, r);
  assert.ok(f >= 0.5 && f <= 2.5, `factor ${f}`);
});

test("sin historial guardado ni semilla, no aprende nada y todo sigue con los índices fijos", async () => {
  const mem = memoria();
  const r = await actualizarYCalcularIndices(
    { clave: "BELLA", hoy: "2026-12-01", porDia: new Map(), sucursalCoreId: "sc", grupos: grupoPorProducto(PRODUCTOS), semilla: {} },
    mem.dep,
  );
  assert.deepEqual(r, {});
});

test("factorDeTemporada usa la tabla aprendida si se la pasan y la fija si no", () => {
  const fija = factorDeTemporada("HELADOS", "2026-11-28", 15, 60);
  const plana = Array(12).fill(1);
  assert.equal(factorDeTemporada("HELADOS", "2026-11-28", 15, 60, { HELADOS: plana }), 1);
  assert.equal(factorDeTemporada("HELADOS", "2026-11-28", 15, 60, { BEBIDAS: plana }), fija);
  assert.ok(INDICE_ESTACIONAL.HELADOS.length === 12 && HISTORIAL_SEMILLA.BELLA.HELADOS["2026-01"]);
});

test("si falla Redis, el error se propaga (la pantalla lo atrapa y usa los índices fijos)", async () => {
  await assert.rejects(
    actualizarYCalcularIndices(
      { clave: "BELLA", hoy: "2026-12-01", porDia: new Map([["2026-11-30", {}]]), sucursalCoreId: "sc", grupos: new Map() },
      { leer: async () => { throw new Error("Redis caído"); }, guardar: async () => {} },
    ),
    /Redis caído/,
  );
});
