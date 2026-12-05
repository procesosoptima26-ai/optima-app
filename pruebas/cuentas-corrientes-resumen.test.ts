import test from "node:test";
import assert from "node:assert/strict";
import { armarResumen, htmlResumen, escapar, desdePorDefecto } from "../src/modules/cuentas-corrientes/resumen-cuenta.js";

const obs = (texto: string, visibleCliente: boolean) => ({ id: texto, movimiento: "x", clase: "documento" as const, texto, visibleCliente,
  version: 1, creadoPor: "ANTO", creadoEn: "2026-12-05T10:00:00Z", modificadoPor: null, modificadoEn: null });
const mov = (id: string, fecha: string, tipo: string, efecto: number, importe: number, saldo: number, pendiente = 0, o: ReturnType<typeof obs>[] = []) => ({
  clase: (tipo === "cobro" ? "pago" : "documento") as "pago" | "documento", id, tipo, numero: id, fecha, efecto, importe,
  debe: efecto > 0 ? importe : 0, haber: efecto < 0 ? importe : 0, saldo, sucursal: null, observacion: "nota importada interna",
  enEspera: false, motivoEspera: null, importado: true, medios: tipo === "cobro" ? "efectivo" : null, aplicado: 0, pendiente,
  aplicaciones: [], observaciones: o,
});
const ficha = {
  cuenta: { id: "c", nombre: "JULIO <S.A.>", cuit: "20-1", rol: "cliente", compensable: false },
  saldo: 150000, aRevisar: null, permisos: { verSocios: false, puedeExportar: true },
  movimientos: [
    mov("F1", "2026-03-10", "factura_emitida", 1, 100000, 100000, 0),
    mov("C1", "2026-04-02", "cobro", -1, 100000, 0),
    mov("F2", "2026-06-25", "factura_emitida", 1, 120000, 120000, 120000, [obs("Se descontó mercadería no retirada", true), obs("INTERNA reclamo", false)]),
    mov("F3", "2026-07-14", "factura_emitida", 1, 30000, 150000, 30000),
  ],
};

test("resumen: saldo anterior + movimientos del período = saldo final; pendientes a la fecha", () => {
  const d = armarResumen(ficha as never, "FRIOTEKA", "2026-05-01", "2026-12-05", "2026-12-05");
  assert.equal(d.saldoAnterior, 0);
  assert.equal(d.saldoFinal, 150000);
  assert.deepEqual(d.movimientos.map((m) => m.detalle), ["Factura emitida F2", "Factura emitida F3"]);
  assert.deepEqual(d.pendientes.map((p) => p.pendiente), [120000, 30000]);
  const corte = armarResumen(ficha as never, "FRIOTEKA", "2026-01-01", "2026-06-30", "2026-12-05");
  assert.equal(corte.saldoFinal, 120000, "el saldo final es el de la fecha 'hasta'");
  assert.equal(corte.pendientes.length, 1, "no incluye pendientes posteriores a 'hasta'");
});

test("resumen: solo observaciones para el cliente; nunca internas ni importadas; todo escapado", () => {
  const html = htmlResumen(armarResumen(ficha as never, "FRIOTEKA", "2026-05-01", "2026-12-05", "2026-12-05"));
  assert.match(html, /Se descontó mercadería no retirada/);
  assert.doesNotMatch(html, /INTERNA reclamo/);
  assert.doesNotMatch(html, /nota importada interna/);
  assert.match(html, /JULIO &lt;S\.A\.&gt;/);
  assert.match(html, /Saldo a su cargo/);
  assert.equal(escapar(`<a href="x">'&'</a>`), "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
});

test("resumen: saldo a favor del cliente y período por defecto", () => {
  const aFavor = { ...ficha, movimientos: [mov("C9", "2026-11-01", "cobro", -1, 5000, -5000)] };
  assert.match(htmlResumen(armarResumen(aFavor as never, "F", "2026-10-01", "2026-12-05", "2026-12-05")), /Saldo a su favor/);
  assert.equal(desdePorDefecto(new Date(2026, 11, 5)), "2026-10-01");
  assert.equal(desdePorDefecto(new Date(2026, 1, 10)), "2025-12-01", "cruza de año");
});
