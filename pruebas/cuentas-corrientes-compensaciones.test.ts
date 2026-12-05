import test from "node:test";
import assert from "node:assert/strict";
import { leerPedidoCompensacion, manejarCompensacion, numeroCompensacion, type DependenciasCompensacion } from "../handlers/cuentas-corrientes/compensaciones.js";
import { armarCompensacion } from "../handlers/cuentas-corrientes/consulta.js";

const CLI = "11111111-2222-4333-8444-555555555555", PROV = "21111111-2222-4333-8444-555555555555";
const V = "31111111-2222-4333-8444-555555555555", C = "41111111-2222-4333-8444-555555555555";
const base = { accion: "registrar", cuentaCliente: CLI, cuentaProveedor: PROV, fecha: "2026-12-05",
  aplicacionesCliente: [{ documento: V, importe: 1000 }], aplicacionesProveedor: [{ documento: C, importe: 1000 }] };
const respuesta = () => { const r = { codigo: 0, cuerpo: undefined as unknown, status(c: number) { r.codigo = c; return r; }, json(b: unknown) { r.cuerpo = b; return r; }, setHeader() {} }; return r; };
const pedir = (body: unknown, tipo = "application/json", method = "POST") => ({ method, headers: { "content-type": tipo }, query: {}, body }) as never;
function deps(configurado = true) {
  const llamadas: string[] = [];
  const a = { usuarioId: "recX", usuario: "ANTO", contexto: { permisos: ["cuentasCorrientes.cargar"], empresa: { idEstable: "emp_cirt89292731" } } };
  const d: DependenciasCompensacion = {
    autorizarCarga: async () => { llamadas.push("cargar"); return a; },
    autorizarAnulacion: async () => { llamadas.push("anular"); return null; },
    pool: { configurado: () => configurado, connect: async () => { llamadas.push("conectar"); throw Error("no debería conectar"); } } as never,
  };
  return { d, llamadas };
}

test("pedido: los dos lados suman lo mismo, con al menos una factura cada uno", () => {
  const p = leerPedidoCompensacion(base);
  assert.ok(p && typeof p === "object" && p.accion === "registrar" && p.total === 1000);
  assert.match(String(leerPedidoCompensacion({ ...base, aplicacionesProveedor: [{ documento: C, importe: 999 }] })), /sumar lo mismo/);
  assert.match(String(leerPedidoCompensacion({ ...base, aplicacionesProveedor: [] })), /al menos una/);
  assert.equal(leerPedidoCompensacion({ ...base, cuentaProveedor: CLI }), null, "la misma cuenta de los dos lados");
  assert.equal(leerPedidoCompensacion({ ...base, aplicacionesCliente: [{ documento: V, importe: 10.5 }] }), null, "centavos enteros");
  assert.equal(leerPedidoCompensacion({ ...base, extra: 1 }), null);
  assert.match(String(leerPedidoCompensacion({ accion: "anular", compensacion: V, motivo: "x" })), /5 caracteres/);
  assert.ok(typeof leerPedidoCompensacion({ accion: "anular", compensacion: V, motivo: "Se cargó mal" }) === "object");
  assert.equal(numeroCompensacion(12), "COMP-000012");
});

test("anular usa el permiso ANULAR; sin escritor → 503; solo POST JSON", async () => {
  let x = deps(); let r = respuesta();
  await manejarCompensacion(pedir({ accion: "anular", compensacion: V, motivo: "Se cargó mal" }), r as never, x.d);
  assert.deepEqual(x.llamadas, ["anular"]);
  x = deps(false); r = respuesta(); await manejarCompensacion(pedir(base), r as never, x.d);
  assert.equal(r.codigo, 503); assert.ok(!x.llamadas.includes("conectar"));
  x = deps(); r = respuesta(); await manejarCompensacion(pedir(base, "text/plain"), r as never, x.d); assert.equal(r.codigo, 415);
  x = deps(); r = respuesta(); await manejarCompensacion(pedir(base, "application/json", "GET"), r as never, x.d); assert.equal(r.codigo, 405);
});

test("detalle para el PDF: ventas del lado cobro, compras del lado pago", () => {
  const d = armarCompensacion({ id: "k", numero: 3, fecha: "2026-12-05", total: "1000", estado: "confirmado", observacion: null, creado_por: "ANTO",
    nombre: "LA CALANDRIA S.R.L.", cuit: null }, [
    { sentido: "cobro", tipo: "factura_emitida", numero: "0003-00000005", fecha: "2024-01-20", importe: "1000" },
    { sentido: "pago", tipo: "factura_recibida", numero: null, fecha: "2025-09-22", importe: "1000" }]);
  assert.equal(d.ventas.length, 1); assert.equal(d.compras.length, 1); assert.equal(d.total, 1000); assert.equal(d.anulado, null);
});
