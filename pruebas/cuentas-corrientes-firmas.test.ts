import test from "node:test";
import assert from "node:assert/strict";
import { calcularHuella, codigoControl, leerPedidoFirma, manejarFirma } from "../handlers/cuentas-corrientes/firmas.js";

// PNG mínimo válido (1x1) agrandado con un bloque de texto: alcanza para pasar la validación de tamaño.
const PNG_1x1 = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000" +
  "1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082", "hex");
const png = Buffer.concat([PNG_1x1, Buffer.alloc(120)]);
const base = { pago: "11111111-2222-4333-8444-555555555555", nombre: "Julio Saiach", dni: "20.123.456", imagen: png.toString("base64") };
const datos = {
  p: { id: "p", empresa_id: "emp_cirt89292731", cuenta_id: "c", sentido: "cobro", numero: "7", fecha: "2026-12-05", total: "25050000" },
  medios: [{ id: "m1", medio: "efectivo", importe: "5050000", sucursal: "GOYA", referencia: null, detalle: null }],
  apls: [{ id: "a1", documento_id: "d1", importe: "3342540" }],
};

test("pedido de firma: nombre, DNI y PNG real", () => {
  const p = leerPedidoFirma(base);
  assert.equal(p?.dni, "20123456"); assert.equal(p?.nombre, "Julio Saiach");
  assert.equal(leerPedidoFirma({ ...base, imagen: Buffer.alloc(300).toString("base64") }), null, "no es PNG");
  assert.equal(leerPedidoFirma({ ...base, dni: "12" }), null);
  assert.equal(leerPedidoFirma({ ...base, nombre: "  " }), null);
  assert.equal(leerPedidoFirma({ ...base, empresa: "emp_x" }), null);
});

test("huella: estable, y cambia si cambia cualquier dato, el firmante o la imagen", () => {
  const h = calcularHuella(datos as never, { nombre: "Julio Saiach", dni: null }, png);
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.equal(calcularHuella(structuredClone(datos) as never, { nombre: "Julio Saiach", dni: null }, png), h);
  const otro = structuredClone(datos); otro.medios[0].sucursal = "BELLA VISTA";
  assert.notEqual(calcularHuella(otro as never, { nombre: "Julio Saiach", dni: null }, png), h);
  assert.notEqual(calcularHuella(datos as never, { nombre: "Otro", dni: null }, png), h);
  assert.notEqual(calcularHuella(datos as never, { nombre: "Julio Saiach", dni: null }, Buffer.concat([png, Buffer.from([1])])), h);
  assert.match(codigoControl(h), /^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);
});

test("firma: solo POST JSON, sin escritor 503", async () => {
  const r: any = { status(c: number) { r.c = c; return r; }, json(b: unknown) { r.b = b; return r; }, setHeader() {} };
  const deps = { autorizar: async () => ({ usuarioId: "r", usuario: "ANTO", contexto: { permisos: ["cuentasCorrientes.cargar"], empresa: { idEstable: "emp_cirt89292731" } } }),
    pool: { configurado: () => false, connect: async () => { throw Error("no"); } } };
  await manejarFirma({ method: "POST", headers: { "content-type": "application/json" }, query: {}, body: base } as never, r, deps as never);
  assert.equal(r.c, 503);
  await manejarFirma({ method: "POST", headers: { "content-type": "text/plain" }, query: {}, body: base } as never, r, deps as never);
  assert.equal(r.c, 415);
});
