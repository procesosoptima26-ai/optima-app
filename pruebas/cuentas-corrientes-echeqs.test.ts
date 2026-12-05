import test from "node:test";
import assert from "node:assert/strict";
import { armarEcheqs, rangoValido } from "../handlers/cuentas-corrientes/consulta.js";
import { proximoSabado, sumarDias } from "../src/modules/administracion/pagos-a-vencer-fechas.js";

test("rango de fechas: válido, ordenado y de hasta 3 meses", () => {
  assert.deepEqual(rangoValido("2026-12-05", "2026-12-12"), { desde: "2026-12-05", hasta: "2026-12-12" });
  assert.equal(rangoValido("2026-12-12", "2026-12-05"), null);
  assert.equal(rangoValido("2026-01-01", "2026-12-31"), null);
  assert.equal(rangoValido("2026-02-30", "2026-03-01"), null);
  assert.equal(rangoValido(undefined, "2026-03-01"), null);
});

test("echeqs agrupados por día, con total", () => {
  const f = (id: string, fecha: string, importe: number) => ({ id, fecha_pago: fecha, numero: id, banco: null, importe, estado_manual: null,
    pago_id: "p", pago_numero: 1, origen: "optima", cuenta_id: "c", nombre: "X", cuit: null });
  const r = armarEcheqs([f("a", "2026-12-08", 100), f("b", "2026-12-08", 50), f("c", "2026-12-12", 7)]);
  assert.equal(r.total, 157);
  assert.deepEqual(r.dias, [{ fecha: "2026-12-08", total: 150, cantidad: 2 }, { fecha: "2026-12-12", total: 7, cantidad: 1 }]);
  assert.equal(r.echeqs[0].importado, false);
});

test("fechas de la pantalla", () => {
  assert.equal(sumarDias("2026-12-28", 7), "2027-01-04");
  assert.equal(proximoSabado("2026-12-05"), "2026-12-05", "hoy es sábado");
  assert.equal(proximoSabado("2026-12-07"), "2026-12-12");
  assert.equal(proximoSabado("2026-12-06"), "2026-12-12");
});
