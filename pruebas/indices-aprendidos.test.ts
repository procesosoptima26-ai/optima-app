import assert from "node:assert/strict";
import test from "node:test";
import {
  calcularIndicesAprendidos, elegirSerie, sumarSeries,
} from "../lib/indices-aprendidos.js";
import type { SerieMensual } from "../lib/historial-temporada-semilla.js";

const PLANA = Array(12).fill(1);
/** Serie de 12 meses (nov-2025 a oct-2026) a partir de unidades por día de cada mes de enero a diciembre. */
function anio(ritmos: readonly number[], primerAnio = 2026): SerieMensual {
  const s: Record<string, [number, number]> = {};
  ritmos.forEach((r, i) => {
    s[`${primerAnio}-${String(i + 1).padStart(2, "0")}`] = [r * 30, 30];
  });
  return s;
}

test("aprende que diciembre es el pico cuando se vende 4 veces más", () => {
  const ritmos = [10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 40];
  const r = calcularIndicesAprendidos(anio(ritmos), PLANA);
  assert.equal(r.usaAprendido, true);
  assert.ok(r.indices[11] > r.indices[0] * 1.4, `dic ${r.indices[11]} ene ${r.indices[0]}`);
  assert.deepEqual(r.observaciones, Array(12).fill(1));
});

test("con un solo año el índice pesa la mitad y se mezcla con la base", () => {
  const ritmos = [10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 20];
  const base = [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1];
  const una = calcularIndicesAprendidos(anio(ritmos), base);
  const dos = calcularIndicesAprendidos(sumarMeses(anio(ritmos), anio(ritmos, 2027)), base);
  assert.ok(una.indices[11] > 1.2 && una.indices[11] < 1.6, `un año: ${una.indices[11]}`);
  assert.ok(dos.indices[11] > una.indices[11], `con dos años confía más en lo aprendido: ${dos.indices[11]} vs ${una.indices[11]}`);
});

function sumarMeses(a: SerieMensual, b: SerieMensual): SerieMensual {
  return { ...a, ...b };
}

test("si el negocio crece de un año al otro, no se confunde con temporada (24 meses)", () => {
  const plano = Array(12).fill(10);
  const crecido = plano.map((x) => x * 1.5); // el segundo año vende 50% más, todos los meses parejos
  const serie = sumarMeses(anio(plano, 2025), anio(crecido, 2026));
  const r = calcularIndicesAprendidos(serie, PLANA);
  for (const i of r.indices) assert.ok(i > 0.9 && i < 1.1, `índice ${i}`);
});

test("un grupo que vende muy poco usa la base sin tocar", () => {
  const r = calcularIndicesAprendidos(anio(Array(12).fill(0.1)), [2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2]);
  assert.equal(r.usaAprendido, false);
  assert.deepEqual(r.indices, Array(12).fill(2));
});

test("pocos meses de historia: se devuelve la base", () => {
  const r = calcularIndicesAprendidos({ "2026-01": [300, 30], "2026-02": [300, 28], "2026-03": [300, 31] }, PLANA);
  assert.equal(r.usaAprendido, false);
});

test("un mes con pocos días de datos no cuenta", () => {
  const s = anio([10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10]);
  s["2026-12"] = [5000, 5]; // 5 días con datos: se ignora
  const r = calcularIndicesAprendidos(s, PLANA);
  assert.equal(r.observaciones[11], 0);
  assert.equal(r.indices[11], 1);
});

test("el índice final nunca se aleja más del doble de la base", () => {
  const ritmos = [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 100];
  const r = calcularIndicesAprendidos(sumarMeses(anio(ritmos, 2025), anio(ritmos, 2026)), PLANA);
  assert.ok(r.indices[11] <= 2);
});

test("elegirSerie: usa la sucursal si tiene 12 meses; si no, la suma de todas", () => {
  const larga = anio(Array(12).fill(10));
  const corta: SerieMensual = { "2026-01": [100, 30], "2026-02": [100, 28] };
  assert.equal(elegirSerie({ BELLA: larga, GOYA: corta }, "BELLA"), larga);
  const suma = elegirSerie({ BELLA: larga, GOYA: corta }, "GOYA");
  assert.deepEqual(suma["2026-01"], [400, 30]);
});

test("sumarSeries: un mes que falta en una sucursal no se suma a medias", () => {
  const a: SerieMensual = { "2026-01": [100, 30], "2026-02": [100, 28], "2026-03": [100, 31] };
  const b: SerieMensual = { "2026-01": [50, 30], "2026-02": [50, 28] };
  const s = sumarSeries([a, b]);
  assert.deepEqual(Object.keys(s), ["2026-01", "2026-02"]);
  assert.deepEqual(s["2026-02"], [150, 28]);
  assert.deepEqual(sumarSeries([a, {}]), a);
});

test("observacionesMinimas: con 1 año y mínimo 2, todo queda en la base", () => {
  const ritmos = [10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 40];
  const r = calcularIndicesAprendidos(anio(ritmos), PLANA, 2);
  assert.deepEqual(r.indices, PLANA);
  const dos = calcularIndicesAprendidos({ ...anio(ritmos, 2025), ...anio(ritmos, 2026) }, PLANA, 2);
  assert.ok(dos.indices[11] > 1.4);
});
