import test from "node:test";
import assert from "node:assert/strict";
import { armarAnulados } from "../handlers/cuentas-corrientes/consulta.js";

test("anulados: datos de quién, cuándo y por qué; sin tocar el saldo", () => {
  const r = armarAnulados([{ clase: "pago", id: "p1", tipo: "cobro", numero: "20", fecha: "2026-12-05", efecto: -1, importe: "16000000",
    origen: "optima", medios: "efectivo", anulado_por: "ANTO", anulado_en: "2026-12-05 08:24:29-03", motivo_anulacion: "Cargado por error" }]);
  assert.equal(r.length, 1);
  assert.equal(r[0].importe, 16000000);
  assert.equal(r[0].anuladoPor, "ANTO");
  assert.equal(r[0].motivo, "Cargado por error");
  assert.equal(r[0].importado, false);
  assert.deepEqual(r[0].observaciones, []);
  assert.equal("saldo" in r[0], false, "los anulados no llevan saldo");
});
