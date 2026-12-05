import test from "node:test";
import assert from "node:assert/strict";
import { leerPedidoDocumento } from "../handlers/cuentas-corrientes/documentos.js";
import { totalizar } from "../handlers/cuentas-corrientes/consulta.js";
import { manejarResumenRemoto, manejarLinkResumen } from "../handlers/cuentas-corrientes/resumen-remoto.js";
import { crearToken } from "../handlers/cuentas-corrientes/firma-remota.js";
import { antiguedad } from "../src/modules/cuentas-corrientes/cuentas-corrientes.api.js";
import { htmlResumen } from "../src/modules/cuentas-corrientes/resumen-cuenta.js";

const ID = "11111111-2222-4333-8444-555555555555";
const factura = { accion: "cargar", cuenta: ID, tipo: "factura_emitida", numero: "3-1", fecha: "2026-11-01", importe: 12100,
  desglose: { subtotal: 10000, iva_21: 2100 }, aplicaciones: [] };
const respuesta = () => { const r = { codigo: 0, cuerpo: undefined as unknown, status(c: number) { r.codigo = c; return r; }, json(b: unknown) { r.cuerpo = b; return r; }, setHeader() {} }; return r; };
const pedir = (body: unknown) => ({ method: "POST", headers: { "content-type": "application/json" }, query: {}, body }) as never;

test("vencimiento: opcional, no antes de la fecha, no en notas de crédito", () => {
  const p = leerPedidoDocumento({ ...factura, vencimiento: "2026-11-30" });
  assert.ok(p && typeof p === "object" && p.accion === "cargar" && p.vencimiento === "2026-11-30");
  const sin = leerPedidoDocumento(factura);
  assert.ok(sin && typeof sin === "object" && sin.accion === "cargar" && sin.vencimiento === null);
  assert.match(String(leerPedidoDocumento({ ...factura, vencimiento: "2026-10-31" })), /anterior a la fecha/);
  assert.equal(leerPedidoDocumento({ ...factura, vencimiento: "31/12/2026" }), null);
  assert.equal(leerPedidoDocumento({ accion: "cargar", cuenta: ID, tipo: "nota_credito", numero: "1-1", fecha: "2026-11-01", importe: 1, vencimiento: "2026-12-01", aplicaciones: [] }), null);
});

test("totales: vencido a cobrar y a pagar, sin socios", () => {
  const c = (rol: string, saldo: number, vencido: number) => ({ id: rol + saldo, nombre: "x", cuit: null, rol, compensable: false, terceroId: "t",
    saldo, pendientes: 0, importePendiente: 0, masViejo: null, sinAplicar: 0, vencido, aRevisar: null });
  const t = totalizar([c("cliente", 500, 300), c("proveedor", -800, -200), c("socio", 900, 900), c("cliente", 100, 0)]);
  assert.equal(t.vencidoACobrar, 300); assert.equal(t.vencidoAPagar, 200); assert.equal(t.cuentasVencidas, 2);
});

test("antigüedad en cuatro tramos", () => {
  // 4, 30, 45, 65, 90, 91 y 338 días
  const t = antiguedad([{ fecha: "2026-12-01", pendiente: 1 }, { fecha: "2026-11-05", pendiente: 2 }, { fecha: "2026-10-21", pendiente: 4 },
    { fecha: "2026-10-01", pendiente: 8 }, { fecha: "2026-09-06", pendiente: 16 }, { fecha: "2026-09-05", pendiente: 32 }, { fecha: "2026-01-01", pendiente: 64 }], "2026-12-05");
  assert.deepEqual(t.map((x) => x.total), [3, 4, 24, 96]);
});

test("el resumen marca las vencidas solo si hay vencimientos", () => {
  const base = { empresa: "E", cuenta: "C", cuit: null, desde: "2026-11-01", hasta: "2026-12-05", emitido: "2026-12-05", saldoAnterior: 0, saldoFinal: 100, movimientos: [] };
  const sin = htmlResumen({ ...base, pendientes: [{ fecha: "2026-11-01", detalle: "F", importe: 100, pendiente: 100, dias: 34 }] });
  assert.doesNotMatch(sin, /<th>Vence<\/th>/);
  const con = htmlResumen({ ...base, pendientes: [{ fecha: "2026-11-01", detalle: "F", importe: 100, pendiente: 100, dias: 34, vencimiento: "2026-11-15", vencida: true }] });
  assert.match(con, /<th>Vence<\/th>/); assert.match(con, /\(vencida\)/);
});

test("link de resumen: crear exige sesión; la página pública no toca la base sin código válido", async () => {
  const llamadas: string[] = [];
  const pool = { configurado: () => true, connect: async () => { llamadas.push("conectar"); throw Error("no"); } } as never;
  let r = respuesta();
  await manejarLinkResumen(pedir({ cuenta: ID, desde: "2026-11-01", hasta: "2026-12-05", empresaNombre: "X" }), r as never,
    { autorizar: async () => { llamadas.push("autorizar"); return null; }, pool });
  assert.deepEqual(llamadas, ["autorizar"]);
  for (const body of [{ t: "nada" }, { t: crearToken("emp_cirt89292731").token, extra: 1 }, {}]) {
    r = respuesta(); await manejarResumenRemoto(pedir(body), r as never, { pool, hoy: () => "2026-12-05" }); assert.equal(r.codigo, 404);
  }
  assert.deepEqual(llamadas, ["autorizar"]);
});
