import test from "node:test";
import assert from "node:assert/strict";
import {
  leerPedidoDocumento, manejarDocumento, efectoDe, normalizarNumero, cuitValido, TIPOS_POR_ROL, CAMPOS_DESGLOSE,
  type DependenciasDocumento,
} from "../handlers/cuentas-corrientes/documentos.js";
import * as front from "../src/modules/cuentas-corrientes/documentos-logica.js";

const ID = "11111111-2222-4333-8444-555555555555";
const DOC = "21111111-2222-4333-8444-555555555555";
const factura = { accion: "cargar", cuenta: ID, tipo: "factura_emitida", numero: "3-40227", fecha: "2026-12-05", importe: 12100,
  desglose: { subtotal: 10000, iva_21: 2100 }, aplicaciones: [] };

function respuesta() {
  const r = { codigo: 0, cuerpo: undefined as unknown, status(c: number) { r.codigo = c; return r; }, json(b: unknown) { r.cuerpo = b; return r; }, setHeader() {} };
  return r;
}
const pedir = (body: unknown, tipo = "application/json", method = "POST") => ({ method, headers: { "content-type": tipo }, query: {}, body }) as never;
function deps(configurado = true) {
  const llamadas: string[] = [];
  const autorizado = { usuarioId: "recX", usuario: "ANTO", sucursales: ["GOYA"], contexto: { permisos: ["cuentasCorrientes.cargar"], empresa: { idEstable: "emp_cirt89292731" } } };
  const d: DependenciasDocumento = {
    autorizarCarga: async () => { llamadas.push("cargar"); return autorizado; },
    autorizarAnulacion: async () => { llamadas.push("anular"); return null; },
    pool: { configurado: () => configurado, connect: async () => { llamadas.push("conectar"); throw Error("no debería conectar"); } } as never,
  };
  return { d, llamadas };
}

test("facturas: número fiscal y desglose obligatorios, que sume exacto", () => {
  const p = leerPedidoDocumento(factura);
  assert.ok(p && typeof p === "object" && p.accion === "cargar");
  assert.equal(p.numero, "0003-00040227", "se guarda normalizado");
  assert.match(String(leerPedidoDocumento({ ...factura, desglose: undefined })), /desglose/);
  assert.match(String(leerPedidoDocumento({ ...factura, desglose: { subtotal: 10000, iva_21: 2000 } })), /sumar exacto/);
  assert.match(String(leerPedidoDocumento({ ...factura, numero: "40227" })), /punto de venta/);
  assert.match(String(leerPedidoDocumento({ ...factura, numero: undefined })), /obligatorio/);
  assert.equal(leerPedidoDocumento({ ...factura, importe: 121.5 }), null, "centavos enteros");
  assert.equal(leerPedidoDocumento({ ...factura, desglose: { subtotal: 12100, inventado: 0 } }), null, "campo de desglose desconocido");
  assert.equal(leerPedidoDocumento({ ...factura, extra: 1 }), null, "datos de más");
  assert.equal(leerPedidoDocumento({ ...factura, categoria: "otra" }), null);
});

test("notas de crédito: desglose opcional y aplicaciones que no superan el importe", () => {
  const nc = { accion: "cargar", cuenta: ID, tipo: "nota_credito", numero: "1-5", fecha: "2026-12-05", importe: 5000,
    observacion: "Mercadería cobrada y no retirada", aplicaciones: [{ documento: DOC, importe: 5000 }] };
  assert.ok(typeof leerPedidoDocumento(nc) === "object");
  assert.match(String(leerPedidoDocumento({ ...nc, aplicaciones: [{ documento: DOC, importe: 6000 }] })), /supera/);
  assert.equal(leerPedidoDocumento({ ...factura, aplicaciones: [{ documento: DOC, importe: 1 }] }), null, "solo las NC se aplican");
  assert.equal(leerPedidoDocumento({ ...nc, lado: "otro" }), null);
  // remitos y préstamos: sin número fiscal, sin desglose
  assert.ok(typeof leerPedidoDocumento({ accion: "cargar", cuenta: ID, tipo: "remito_recibido", numero: "R-12", fecha: "2026-12-05", importe: 1, aplicaciones: [] }) === "object");
  assert.equal(leerPedidoDocumento({ accion: "cargar", cuenta: ID, tipo: "prestamo_otorgado", fecha: "2026-12-05", importe: 1, desglose: { subtotal: 1 }, aplicaciones: [] }), null);
});

test("espera, anular y alta de cuenta", () => {
  assert.match(String(leerPedidoDocumento({ accion: "espera", documento: DOC, enEspera: true })), /motivo/);
  assert.ok(typeof leerPedidoDocumento({ accion: "espera", documento: DOC, enEspera: false }) === "object");
  assert.equal(leerPedidoDocumento({ accion: "anular", documento: DOC, motivo: "x" }), null, "motivo corto");
  assert.ok(typeof leerPedidoDocumento({ accion: "anular", documento: DOC, motivo: "Cargada dos veces" }) === "object");
  const alta = leerPedidoDocumento({ accion: "alta_cuenta", nombre: "Julio", cuit: "20-12345678-6", rol: "cliente" });
  assert.equal(typeof alta, cuitValido("20123456786") ? "object" : "string");
  assert.match(String(leerPedidoDocumento({ accion: "alta_cuenta", nombre: "Julio", cuit: "123", rol: "cliente" })), /11 números/);
  assert.equal(leerPedidoDocumento({ accion: "alta_cuenta", nombre: "Julio", rol: "jefe" }), null);
  assert.ok(typeof leerPedidoDocumento({ accion: "alta_cuenta", nombre: "Julio", cuit: null, rol: "cliente" }) === "object", "CUIT opcional");
});

test("CUIT: dígito verificador", () => {
  assert.equal(cuitValido("30500010912"), true);   // CUIT de ejemplo con verificador correcto
  assert.equal(cuitValido("30500010913"), false);
  assert.equal(cuitValido("3050001091"), false);
});

test("pantalla y servidor usan las mismas reglas", () => {
  assert.deepEqual(front.TIPOS_POR_ROL, TIPOS_POR_ROL);
  assert.deepEqual(front.CAMPOS_DESGLOSE.map(([k]) => k), [...CAMPOS_DESGLOSE]);
  for (const t of ["factura_emitida", "factura_recibida", "nota_credito", "nota_debito", "remito_emitido", "prestamo_recibido"])
    for (const l of ["emitida", "recibida", null] as const) assert.equal(front.efectoDe(t, l), efectoDe(t, l), `${t}/${l}`);
  for (const n of ["3-40227", "00003 - 1", "A-3", "3-0", "12345-12345678"]) assert.equal(front.normalizarNumero(n), normalizarNumero(n));
  for (const c of ["30500010912", "30500010913", "20123456786", "27000000006"]) assert.equal(front.cuitValido(c), cuitValido(c));
});

test("pantalla: IVA 21% y desglose", () => {
  for (const total of [12100, 100, 99999, 1]) {
    const d = front.completarIva21(total);
    assert.equal(d.subtotal + d.iva_21, total, "suma exacto");
  }
  assert.deepEqual(front.armarDesglose({ subtotal: "100", iva_21: "21" }, 12100), { subtotal: 10000, iva_21: 2100 });
  assert.equal(front.armarDesglose({}, 12100), null);
  assert.match(String(front.armarDesglose({ subtotal: "100" }, 12100)), /coincidir/);
  assert.match(String(front.armarDesglose({ iva_21: "121" }, 12100)), /neto/);
  assert.equal(front.problemaCuit(""), null);
  assert.equal(front.problemaCuit("30-50001091-2"), null);
  assert.match(String(front.problemaCuit("30-50001091-3")), /no es válido/);
  assert.equal(front.ladoPorRol("cliente"), "emitida");
  assert.equal(front.ladoPorRol("vinculada"), null);
});

test("anular usa el permiso ANULAR; sin escritor → 503; solo POST JSON", async () => {
  let x = deps(); let r = respuesta();
  await manejarDocumento(pedir({ accion: "anular", documento: DOC, motivo: "Cargada dos veces" }), r as never, x.d);
  assert.deepEqual(x.llamadas, ["anular"], "no pasa por CARGAR ni conecta");
  x = deps(false); r = respuesta(); await manejarDocumento(pedir(factura), r as never, x.d);
  assert.equal(r.codigo, 503); assert.ok(!x.llamadas.includes("conectar"));
  x = deps(); r = respuesta(); await manejarDocumento(pedir(factura, "text/plain"), r as never, x.d); assert.equal(r.codigo, 415);
  x = deps(); r = respuesta(); await manejarDocumento(pedir(factura, "application/json", "GET"), r as never, x.d); assert.equal(r.codigo, 405);
  x = deps(); r = respuesta(); await manejarDocumento(pedir({ ...factura, desglose: undefined }), r as never, x.d);
  assert.equal(r.codigo, 400); assert.ok(!x.llamadas.includes("conectar"));
});
