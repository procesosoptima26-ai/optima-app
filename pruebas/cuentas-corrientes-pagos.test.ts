import test from "node:test";
import assert from "node:assert/strict";
import { leerPedidoPago, proponerAplicacion, manejarPago, fechaValida, hoyArgentina, type DependenciasPago } from "../handlers/cuentas-corrientes/pagos.js";

const ID = "11111111-2222-4333-8444-555555555555";
const DOC = "21111111-2222-4333-8444-555555555555";
const base = { accion: "registrar", cuenta: ID, sentido: "cobro", fecha: "2026-12-05",
  medios: [{ medio: "efectivo", importe: 10000, sucursal: "GOYA" }], aplicaciones: [{ documento: DOC, importe: 5000 }], observacion: null };

function respuesta() {
  const r = { codigo: 0, cuerpo: undefined as unknown, status(c: number) { r.codigo = c; return r; }, json(b: unknown) { r.cuerpo = b; return r; }, setHeader() {} };
  return r;
}
const pedir = (body: unknown, tipo = "application/json", method = "POST") => ({ method, headers: { "content-type": tipo }, query: {}, body }) as never;
function deps(configurado = true) {
  const llamadas: string[] = [];
  const autorizado = { usuarioId: "recX", usuario: "ANTO", sucursales: ["GOYA"], contexto: { permisos: ["cuentasCorrientes.cargar"], empresa: { idEstable: "emp_cirt89292731" } } };
  const d: DependenciasPago = {
    autorizarCarga: async () => { llamadas.push("cargar"); return autorizado; },
    autorizarAnulacion: async () => { llamadas.push("anular"); return null; },
    pool: { configurado: () => configurado, connect: async () => { llamadas.push("conectar"); throw Error("no debería conectar"); } },
  };
  return { d, llamadas };
}

test("valida medios por sentido, centavos enteros y aplicaciones", () => {
  assert.ok(leerPedidoPago(base));
  assert.equal(leerPedidoPago({ ...base, medios: [{ medio: "efectivo", importe: 100.5, sucursal: "GOYA" }] }), null);
  assert.equal(leerPedidoPago({ ...base, medios: [] }), null);
  assert.equal(leerPedidoPago({ ...base, medios: [{ medio: "compensacion", importe: 100 }] }), null, "compensación no se carga acá");
  assert.equal(leerPedidoPago({ ...base, aplicaciones: [{ documento: DOC, importe: 20000 }] }), null, "no se aplica más que el total");
  assert.equal(leerPedidoPago({ ...base, aplicaciones: [{ documento: DOC, importe: 1 }, { documento: DOC, importe: 1 }] }), null, "documento repetido");
  // cheques/echeqs: en cobros piden librador; en pagos, el echeq pide fecha de pago
  assert.ok(leerPedidoPago({ ...base, medios: [{ medio: "echeq", importe: 10000, numero: "123", banco: "Galicia", librador: "Julio", fechaPago: "2026-12-20" }] }));
  assert.equal(leerPedidoPago({ ...base, medios: [{ medio: "echeq", importe: 10000, numero: "123", banco: "Galicia", librador: "Julio" }] }), null,
    "un cheque recibido entra a la cartera: necesita la fecha de cobro");
  assert.equal(leerPedidoPago({ ...base, sentido: "pago", medios: [{ medio: "echeq", importe: 10000, numero: "123", banco: "Galicia" }] }), null);
  assert.ok(leerPedidoPago({ ...base, sentido: "pago", medios: [{ medio: "echeq", importe: 10000, numero: "123", banco: "Galicia", fechaPago: "2026-12-20" }] }));
  assert.ok(leerPedidoPago({ ...base, medios: [{ medio: "transferencia", importe: 10000, operacion: null }] }));
  assert.equal(leerPedidoPago({ ...base, medios: [{ medio: "especie", importe: 10000, detalle: "" }] }), null);
  assert.ok(leerPedidoPago({ accion: "anular", pago: ID, motivo: "Cargado dos veces" }));
  assert.equal(leerPedidoPago({ accion: "aplicar", pago: ID, aplicaciones: [] }), null);
});

test("fechas y hoy en Argentina", () => {
  assert.equal(fechaValida("2026-02-29"), false); assert.equal(fechaValida("2028-02-29"), true); assert.equal(fechaValida("2019-12-31"), false);
  assert.equal(hoyArgentina(new Date("2026-12-06T02:30:00Z")), "2026-12-05", "a las 23:30 de Argentina sigue siendo el 5");
});

test("propuesta de aplicación: más viejo primero, sin pasarse", () => {
  const p = proponerAplicacion(15000, [
    { id: "c", fecha: "2026-03-01", pendiente: 10000 }, { id: "a", fecha: "2026-01-01", pendiente: 8000 }, { id: "b", fecha: "2026-02-01", pendiente: 4000 }]);
  assert.deepEqual(p, [{ documento: "a", importe: 8000 }, { documento: "b", importe: 4000 }, { documento: "c", importe: 3000 }]);
  assert.deepEqual(proponerAplicacion(0, [{ id: "a", fecha: "2026-01-01", pendiente: 1 }]), []);
});

test("anular usa el permiso ANULAR; sin escritor → 503; solo POST JSON", async () => {
  let x = deps(); let r = respuesta();
  await manejarPago(pedir({ accion: "anular", pago: ID, motivo: "Cargado dos veces" }), r as never, x.d);
  assert.deepEqual(x.llamadas, ["anular"], "pidió el permiso de anular y no conectó");
  x = deps(false); r = respuesta(); await manejarPago(pedir(base), r as never, x.d);
  assert.equal(r.codigo, 503); assert.ok(!x.llamadas.includes("conectar"));
  x = deps(); r = respuesta(); await manejarPago(pedir(base, "text/plain"), r as never, x.d); assert.equal(r.codigo, 415);
  x = deps(); r = respuesta(); await manejarPago(pedir(base, "application/json", "GET"), r as never, x.d); assert.equal(r.codigo, 405);
  x = deps(); r = respuesta(); await manejarPago(pedir({ ...base, medios: [] }), r as never, x.d); assert.equal(r.codigo, 400);
});
