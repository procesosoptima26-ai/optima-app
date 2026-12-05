import test from "node:test";
import assert from "node:assert/strict";
import { armarCheques, leerPedidoCheque, manejarCheque, sumarDias } from "../handlers/cuentas-corrientes/cheques.js";
import { leerPedidoPago } from "../handlers/cuentas-corrientes/pagos.js";
import { armarMedios, filaVacia } from "../src/modules/cuentas-corrientes/pagos-logica.js";

const ID = "11111111-2222-4333-8444-555555555555", CH = "31111111-2222-4333-8444-555555555555";
const respuesta = () => { const r = { codigo: 0, cuerpo: undefined as unknown, status(c: number) { r.codigo = c; return r; }, json(b: unknown) { r.cuerpo = b; return r; }, setHeader() {} }; return r; };

test("cobro con cheque o echeq: la fecha de cobro es obligatoria (entra a la cartera)", () => {
  const base = { accion: "registrar", cuenta: ID, sentido: "cobro", fecha: "2026-12-05", aplicaciones: [], observacion: null };
  assert.equal(leerPedidoPago({ ...base, medios: [{ medio: "cheque", importe: 100, numero: "1", banco: "N", librador: "J" }] }), null);
  assert.ok(leerPedidoPago({ ...base, medios: [{ medio: "echeq", importe: 100, numero: "1", banco: "N", librador: "J", fechaPago: "2026-12-20" }] }));
});

test("endoso: el medio de cartera solo existe en pagos", () => {
  const base = { accion: "registrar", cuenta: ID, fecha: "2026-12-05", aplicaciones: [], observacion: null, medios: [{ medio: "cartera", importe: 100, cheque: CH }] };
  assert.ok(leerPedidoPago({ ...base, sentido: "pago" }));
  assert.equal(leerPedidoPago({ ...base, sentido: "cobro" }), null);
  assert.equal(leerPedidoPago({ ...base, sentido: "pago", medios: [{ medio: "cartera", importe: 100, cheque: "x" }] }), null);
});

test("pantalla: arma los medios igual que el servidor", () => {
  const f = { ...filaVacia("GOYA"), tipo: "cheque" as const, importe: "100", numero: "1", banco: "N", librador: "J" };
  assert.match(String(armarMedios([f], "cobro")), /fecha de cobro/);
  assert.deepEqual(armarMedios([{ ...f, fechaPago: "2026-12-20" }], "cobro"), [{ medio: "cheque", importe: 10000, numero: "1", banco: "N", librador: "J", fechaPago: "2026-12-20" }]);
  const c = { ...filaVacia("GOYA"), tipo: "cartera" as const, importe: "100" };
  assert.match(String(armarMedios([c], "pago")), /elegí el cheque/);
  assert.deepEqual(armarMedios([{ ...c, cheque: CH }], "pago"), [{ medio: "cartera", importe: 10000, cheque: CH }]);
});

test("avisos de la cartera: 30 días para depositar", () => {
  assert.equal(sumarDias("2026-12-10", 30), "2027-01-09");
  const f = (numero: string, fecha_cobro: string, estado = "en_cartera") => ({ id: numero, tipo: "cheque", numero, banco: "B", librador: "L", importe: 100,
    fecha_recibido: "2026-10-01", fecha_cobro, estado, cliente: "C", cuenta_id: "c" });
  const { avisos, cheques } = armarCheques([f("a", "2026-11-03"), f("b", "2026-11-08"), f("c", "2026-11-01"), f("d", "2026-12-05"), f("e", "2026-12-09"), f("g", "2026-11-03", "depositado")], "2026-12-05");
  assert.equal(cheques.find((c) => c.numero === "b")?.vence, "2026-12-08");
  assert.equal(avisos.porVencer7.cantidad, 1, "tenés 1 cheque que vence en una semana");
  assert.equal(avisos.vencidos.cantidad, 2);
  assert.equal(avisos.paraDepositarHoy.cantidad, 2);
  assert.equal(avisos.proximos7.cantidad, 1);
  assert.equal(avisos.depositados.cantidad, 1);
});

test("cambios de estado: pedido válido y permiso CARGAR", async () => {
  assert.ok(leerPedidoCheque({ accion: "depositar", cheque: CH, fecha: "2026-12-05" }));
  assert.equal(leerPedidoCheque({ accion: "depositar", cheque: CH, fecha: "5/12" }), null);
  assert.match(String(leerPedidoCheque({ accion: "rechazar", cheque: CH, motivo: "no" })), /5 caracteres/);
  assert.equal(leerPedidoCheque({ accion: "entregar", cheque: CH }), null, "el endoso se hace desde el pago");
  const llamadas: string[] = [];
  const r = respuesta();
  await manejarCheque({ method: "POST", headers: { "content-type": "application/json" }, query: {}, body: { accion: "depositar", cheque: CH, fecha: "2026-12-05" } } as never, r as never,
    { autorizar: async () => { llamadas.push("autorizar"); return null; }, pool: { configurado: () => true, connect: async () => { llamadas.push("conectar"); throw Error("no"); } } as never });
  assert.deepEqual(llamadas, ["autorizar"]);
});
