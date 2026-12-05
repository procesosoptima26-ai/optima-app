import test from "node:test";
import assert from "node:assert/strict";
import { aCentavos, aTextoPesos, numeroComprobante } from "../src/modules/cuentas-corrientes/cuentas-corrientes.api.js";
import { armarAplicaciones, armarMedios, documentosAplicables, filaVacia, proponer } from "../src/modules/cuentas-corrientes/pagos-logica.js";
import { desdeMeses, diasEntre, htmlRecibo } from "../src/modules/cuentas-corrientes/resumen-cuenta.js";

test("importes escritos a mano → centavos", () => {
  assert.equal(aCentavos("1.234,56"), 123456);
  assert.equal(aCentavos("$ 1.000"), 100000);
  assert.equal(aCentavos("1234,5"), 123450);
  assert.equal(aCentavos("1234.56"), 123456);
  assert.equal(aCentavos("1.234.567"), 123456700);
  assert.equal(aCentavos("0"), null); assert.equal(aCentavos("abc"), null); assert.equal(aCentavos("1,234"), null); assert.equal(aCentavos(""), null);
  assert.equal(aTextoPesos(123456), "1234,56");
  assert.equal(numeroComprobante("cobro", 12), "REC-000012"); assert.equal(numeroComprobante("pago", 7), "OP-000007");
});

test("medios: datos obligatorios según medio y sentido", () => {
  const f = (cambio: object) => ({ ...filaVacia("GOYA"), importe: "100", ...cambio });
  assert.deepEqual(armarMedios([f({})], "cobro"), [{ medio: "efectivo", importe: 10000, sucursal: "GOYA" }]);
  assert.match(armarMedios([f({ sucursal: "" })], "cobro") as string, /sucursal/);
  assert.match(armarMedios([f({ tipo: "echeq", numero: "1", banco: "X" })], "cobro") as string, /libra/);
  assert.match(armarMedios([f({ tipo: "echeq", numero: "1", banco: "X" })], "pago") as string, /fecha de pago/);
  assert.deepEqual(armarMedios([f({ tipo: "echeq", numero: "1", banco: "X", fechaPago: "2026-12-20" })], "pago"),
    [{ medio: "echeq", importe: 10000, numero: "1", banco: "X", fechaPago: "2026-12-20" }]);
  assert.match(armarMedios([f({ importe: "x" })], "cobro") as string, /importe/);
  assert.equal(armarMedios([], "cobro"), "Agregá al menos un medio.");
});

test("aplicaciones: documentos del sentido opuesto, más viejos primero, sin pasarse", () => {
  const mov = (id: string, fecha: string, efecto: number, pendiente: number, tipo = "factura_emitida") =>
    ({ clase: "documento", id, tipo, fecha, efecto, pendiente, numero: null }) as never;
  const ficha = { movimientos: [mov("b", "2026-02-01", 1, 500), mov("a", "2026-01-01", 1, 300), mov("nc", "2026-01-01", -1, 100, "nota_credito"),
    mov("r", "2026-01-01", -1, 900, "factura_recibida"), mov("z", "2026-03-01", 1, 0)] } as never;
  assert.deepEqual(documentosAplicables(ficha, "cobro").map((d) => d.id), ["a", "b"]);
  assert.deepEqual(documentosAplicables(ficha, "pago").map((d) => d.id), ["r"]);
  assert.deepEqual(proponer(600, documentosAplicables(ficha, "cobro")), { a: 300, b: 300 });
  const docs = documentosAplicables(ficha, "cobro");
  assert.deepEqual(armarAplicaciones({ a: "3", b: "" }, docs, 1000), [{ documento: "a", importe: 300 }]);
  assert.match(armarAplicaciones({ a: "4" }, docs, 1000) as string, /supera lo pendiente/);
  assert.match(armarAplicaciones({ a: "3", b: "5" }, docs, 700) as string, /supera el total/);
});

test("períodos rápidos y antigüedad", () => {
  assert.equal(desdeMeses(1, "2026-12-05"), "2026-11-05");
  assert.equal(desdeMeses(3, "2026-03-31"), "2025-12-31");
  assert.equal(desdeMeses(1, "2026-03-31"), "2026-02-28", "fin de mes");
  assert.equal(diasEntre("2026-05-31", "2026-12-05"), 188);
});

test("recibo: número, medios, anulado y texto escapado", () => {
  const p = { id: "x", cuentaId: "c", cuenta: "JULIO <b>", cuit: "20-1", rol: "cliente", sentido: "cobro" as const, numero: 12, fecha: "2026-12-05",
    total: 1600000, estado: "anulado", observacion: "interna", importado: false, creadoPor: "ANTO",
    anulado: { por: "ANTO", en: "2026-12-05T12:00:00Z", motivo: "Cargado dos veces" }, saldoResultante: 132359560,
    medios: [{ medio: "transferencia", importe: 1000000, sucursal: null, referencia: "ABC123", detalle: null, fechaPago: null, estadoEcheq: null },
      { medio: "efectivo", importe: 600000, sucursal: "GOYA", referencia: null, detalle: null, fechaPago: null, estadoEcheq: null }],
    aplicaciones: [{ tipo: "factura_emitida", numero: "0003-1", fecha: "2026-05-31", importe: 1500000, vigente: true }] };
  const h = htmlRecibo(p, "FRIOTEKA", "2026-12-05");
  assert.match(h, /Recibo REC-000012/); assert.match(h, /Op\. ABC123/); assert.match(h, /GOYA/);
  assert.match(h, /ANULADO/); assert.match(h, /Cargado dos veces/); assert.match(h, /JULIO &lt;b&gt;/);
  assert.doesNotMatch(h, /interna/, "la observación interna del pago no sale en el recibo");
  assert.match(h, /Saldo a favor sin aplicar/);
  assert.match(htmlRecibo({ ...p, sentido: "pago", estado: "confirmado", anulado: null }, "F"), /Orden de pago OP-000012/);
});
