import test from "node:test";
import assert from "node:assert/strict";
import { armarPedidoGemini, armarPropuesta, jsonDeTexto, manejarLecturaDocumento, textoDeRespuesta } from "../handlers/cuentas-corrientes/lectura-ia.js";
import { formatoImagen, leerImagen } from "../handlers/cuentas-corrientes/imagenes.js";
import { leerPedidoDocumento } from "../handlers/cuentas-corrientes/documentos.js";
import { claseComprobante, leerQrArca, numeroDelQr } from "../src/modules/cuentas-corrientes/qr-arca.js";

const ID = "11111111-2222-4333-8444-555555555555";
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, 7)]).toString("base64");
const qr = (o: object, dominio = "www.afip.gob.ar") => `https://${dominio}/fe/qr/?p=${Buffer.from(JSON.stringify(o)).toString("base64")}`;
const datos = { ver: 1, fecha: "2026-12-01", cuit: 30711111113, ptoVta: 3, tipoCmp: 1, nroCmp: 40227, importe: 12100.5, moneda: "PES", ctz: 1, tipoDocRec: 80, nroDocRec: 20123456786, tipoCodAut: "E", codAut: 76123456789012 };

test("QR de ARCA: datos exactos, solo dominios de ARCA/AFIP", () => {
  const q = leerQrArca(qr(datos))!;
  assert.equal(q.cuitEmisor, "30711111113"); assert.equal(q.importe, 1210050); assert.equal(numeroDelQr(q), "0003-00040227");
  assert.equal(q.docReceptor, "20123456786"); assert.equal(q.cae, "76123456789012");
  assert.ok(leerQrArca(qr(datos, "www.arca.gob.ar")));
  assert.equal(leerQrArca(qr(datos, "afip.gob.ar.trucho.com")), null);
  assert.equal(leerQrArca(qr({ ...datos, cuit: 123 })), null);
  assert.equal(leerQrArca("no es un link"), null);
  assert.deepEqual(claseComprobante(8), { clase: "nota_credito", letra: "B" });
  assert.deepEqual(claseComprobante(11), { clase: "factura", letra: "C" });
});

test("propuesta: el QR manda; aviso si el CUIT no es el de la cuenta; vencimiento del CAE no", () => {
  const q = leerQrArca(qr(datos))!;
  const r = armarPropuesta("proveedor", "20123456786", q, { tipo_comprobante: "factura", numero: "1", total: 99, neto_gravado: 10000.41, iva_21: 2100.09, iva_discriminado: true });
  assert.equal(r.propuesta.tipo, "factura_recibida"); assert.equal(r.propuesta.numero, "0003-00040227"); assert.equal(r.propuesta.importe, 1210050);
  assert.deepEqual(r.propuesta.desglose, { subtotal: 1000041, iva_21: 210009 });
  assert.ok(r.avisos.some((a) => /CUIT 30711111113/.test(a)));
  const usd = armarPropuesta("proveedor", null, leerQrArca(qr({ ...datos, moneda: "DOL", ctz: 1000 }))!, { total: 12100500, iva_discriminado: true });
  assert.ok(usd.avisos.some((a) => /DOL/.test(a))); assert.equal(usd.propuesta.fuentes.importe, "ia");
  const malSuma = armarPropuesta("cliente", null, q, { tipo_comprobante: "factura", neto_gravado: 9000, iva_21: 1890, iva_discriminado: true });
  assert.ok(malSuma.avisos.some((a) => /suma/.test(a)));
});

test("respuesta de Gemini: formato nuevo y JSON con texto alrededor", () => {
  assert.equal(textoDeRespuesta({ output_text: "{}" }), "{}");
  assert.equal(textoDeRespuesta({ steps: [{ content: [{ type: "text", text: "hola" }] }] }), "hola");
  assert.equal(textoDeRespuesta({ nada: 1 }), null);
  assert.deepEqual(jsonDeTexto("```json\n{\"a\":1}\n```"), { a: 1 });
  assert.equal(jsonDeTexto("sin json"), null);
  const p = armarPedidoGemini("gemini-4-hydrogen", "AAAA", "image/jpeg", "proveedor", null);
  assert.equal(p.model, "gemini-4-hydrogen"); assert.equal(p.input[1].type, "image"); assert.equal(p.response_format.mime_type, "application/json");
  assert.match(String(p.input[0].text), /No uses la fecha de vencimiento del CAE/);
});

test("foto: se reconoce el formato real y el tamaño", () => {
  assert.equal(formatoImagen(Buffer.from([0xff, 0xd8, 0xff, 0])), "image/jpeg");
  assert.equal(formatoImagen(Buffer.from("%PDF-1.4 xxxxxxx")), null);
  assert.ok(leerImagen(jpeg));
  assert.equal(leerImagen(Buffer.alloc(3000, 1).toString("base64")), null, "no es imagen");
  assert.equal(leerImagen("data:image/jpeg;base64,xxx"), null);
  const base = { accion: "cargar", cuenta: ID, tipo: "factura_emitida", numero: "3-1", fecha: "2026-12-01", importe: 100, desglose: { subtotal: 100 }, aplicaciones: [] };
  const p = leerPedidoDocumento({ ...base, foto: jpeg, lecturaIa: { modelo: "x" } });
  assert.ok(p && typeof p === "object" && p.accion === "cargar" && p.foto?.mime === "image/jpeg");
  assert.match(String(leerPedidoDocumento({ ...base, foto: "AAAA" })), /foto no es válida/);
  assert.equal(leerPedidoDocumento({ ...base, lecturaIa: { a: 1 } }), null, "lectura sin foto no");
});

test("lectura: exige permiso CARGAR y no llama a la IA sin foto válida", async () => {
  const llamadas: string[] = [];
  const r: any = { status(c: number) { r.c = c; return r; }, json(b: unknown) { r.b = b; return r; }, setHeader() {} };
  const deps = { autorizar: async () => { llamadas.push("autorizar"); return { usuarioId: "u", contexto: { permisos: [], empresa: { idEstable: "emp_cirt89292731" } } }; },
    pool: { configurado: () => true, connect: async () => { llamadas.push("conectar"); throw Error("no"); } } as never,
    clave: () => "x", modelo: () => "m", llamar: (async () => { llamadas.push("ia"); return new Response("{}"); }) as never };
  await manejarLecturaDocumento({ method: "POST", headers: { "content-type": "application/json" }, query: {}, body: { cuenta: ID, imagen: "AAAA", qrTexto: null } } as never, r, deps as never);
  assert.equal(r.c, 400); assert.deepEqual(llamadas, ["autorizar"]);
});
