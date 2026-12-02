import assert from "node:assert/strict";
import test from "node:test";
import { juntarVentasDeVentana, renovarVencimientos, type DependenciasVentas } from "../lib/compras-ventas.js";
import type { VentasDelDia } from "../lib/compras-datos.js";

function armar(opts: { cache?: Record<string, VentasDelDia>; fallan?: string[]; relojPorLlamada?: number } = {}) {
  const guardados: string[] = [];
  const leidos: string[] = [];
  let reloj = 0;
  const dep: DependenciasVentas = {
    leerDia: async (d) => {
      leidos.push(d);
      if (opts.fallan?.includes(d)) throw new Error("falla");
      return { s: { p: 1 } };
    },
    leerCache: async (dias) => new Map(Object.entries(opts.cache ?? {}).filter(([d]) => dias.includes(d))),
    guardarCache: async (d) => { guardados.push(d); },
    ahoraMs: () => (reloj += opts.relojPorLlamada ?? 0),
  };
  return { dep, guardados, leidos };
}

const DIAS = ["2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27"];

test("usa el caché y solo pide lo que falta; hoy no se guarda", async () => {
  const { dep, guardados, leidos } = armar({ cache: { "2026-11-24": { s: { p: 9 } } } });
  const r = await juntarVentasDeVentana(DIAS, "2026-11-27", dep, { limiteMs: 1e9 });
  assert.deepEqual(r.pendientes, []);
  assert.deepEqual([...leidos].sort(), ["2026-11-25", "2026-11-26", "2026-11-27"]);
  assert.deepEqual([...guardados].sort(), ["2026-11-25", "2026-11-26"]);
  assert.equal(r.porDia.get("2026-11-24")?.s.p, 9);
});

test("si se acaba el tiempo deja pendientes en vez de colgarse", async () => {
  const { dep, leidos } = armar({ relojPorLlamada: 10 });
  const r = await juntarVentasDeVentana(DIAS, "2026-11-27", dep, { limiteMs: 25, concurrencia: 1 });
  assert.ok(leidos.length >= 1 && leidos.length < DIAS.length);
  assert.equal(r.pendientes.length, DIAS.length - leidos.length);
  assert.equal(leidos[0], "2026-11-27");
});

test("tras varios errores deja de insistir y reporta pendientes", async () => {
  const { dep } = armar({ fallan: DIAS });
  const r = await juntarVentasDeVentana(DIAS, "2026-11-27", dep, { limiteMs: 1e9, concurrencia: 1, maxErrores: 2 });
  assert.equal(r.pendientes.length, DIAS.length);
  assert.ok(r.errores >= 1 && r.errores <= 2);
});

test("con todo en caché no lee nada", async () => {
  const cache = Object.fromEntries(DIAS.slice(0, 3).map((d) => [d, {}]));
  const { dep, leidos } = armar({ cache });
  const r = await juntarVentasDeVentana(DIAS.slice(0, 3), "2026-11-27", dep, { limiteMs: 1e9 });
  assert.equal(leidos.length, 0);
  assert.deepEqual(r.pendientes, []);
});

test("renovar vencimientos pide EXPIRE por cada clave con el plazo indicado", async () => {
  const comandos: Array<Array<string | number>> = [];
  await renovarVencimientos(["a", "b", "c"], async (c) => { comandos.push(c); return 1; }, 100, 2);
  assert.deepEqual(comandos, [["EXPIRE", "a", 100], ["EXPIRE", "b", 100], ["EXPIRE", "c", 100]]);
});

test("renovar vencimientos no falla si Redis rechaza un comando", async () => {
  const hechos: string[] = [];
  await renovarVencimientos(["a", "b"], async (c) => {
    if (c[1] === "a") throw new Error("Redis caído");
    hechos.push(String(c[1]));
    return 1;
  }, 100);
  assert.deepEqual(hechos, ["b"]);
});

test("renovar vencimientos con lista vacía no hace nada", async () => {
  let llamadas = 0;
  await renovarVencimientos([], async () => { llamadas += 1; return 1; }, 100);
  assert.equal(llamadas, 0);
});
