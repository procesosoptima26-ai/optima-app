import test from "node:test";
import assert from "node:assert/strict";
import { armarPedidoGemini, armarPropuesta, controladaSinQr, elegirCuenta, estadoDeLectura, identificar, jsonDeTexto, manejarLecturaDocumento, textoDeRespuesta } from "../handlers/cuentas-corrientes/lectura-ia.js";
import { listasParaConfirmar, pedidoDesdeLectura, conCuentaNueva, type ItemBandeja } from "../src/modules/administracion/documentos-carga-logica.js";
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
  const p = armarPedidoGemini("gemini-4-hydrogen", "AAAA", "image/jpeg", ["30717786706"], null);
  assert.equal(p.model, "gemini-4-hydrogen"); assert.equal(p.input[1].type, "image"); assert.equal(p.response_format.mime_type, "application/json");
  assert.match(String(p.input[0].text), /No uses la fecha de vencimiento del CAE/);
  assert.match(String(p.input[0].text), /CUIT 30717786706/);
  assert.equal(armarPedidoGemini("m", "AAAA", "application/pdf", [], null).input[1].type, "document", "el PDF va como documento");
});

test("foto: se reconoce el formato real y el tamaño", () => {
  assert.equal(formatoImagen(Buffer.from([0xff, 0xd8, 0xff, 0])), "image/jpeg");
  assert.equal(formatoImagen(Buffer.from("%PDF-1.4 xxxxxxx")), "application/pdf");
  assert.equal(formatoImagen(Buffer.from("<html> no soy pdf")), null);
  assert.ok(leerImagen(jpeg));
  assert.equal(leerImagen(Buffer.alloc(3000, 1).toString("base64")), null, "no es imagen");
  assert.equal(leerImagen("data:image/jpeg;base64,xxx"), null);
  const base = { accion: "cargar", cuenta: ID, tipo: "factura_emitida", numero: "3-1", fecha: "2026-12-01", importe: 100, desglose: { subtotal: 100 }, aplicaciones: [] };
  const p = leerPedidoDocumento({ ...base, foto: jpeg, lecturaIa: { modelo: "x" } });
  assert.ok(p && typeof p === "object" && p.accion === "cargar" && p.foto?.mime === "image/jpeg");
  assert.match(String(leerPedidoDocumento({ ...base, foto: "AAAA" })), /no es válido/);
  assert.equal(leerPedidoDocumento({ ...base, lecturaIa: { a: 1 } }), null, "lectura sin foto no");
});

test("lectura: exige permiso CARGAR y no llama a la IA sin foto válida", async () => {
  const llamadas: string[] = [];
  const r: any = { status(c: number) { r.c = c; return r; }, json(b: unknown) { r.b = b; return r; }, setHeader() {} };
  const deps = { autorizar: async () => { llamadas.push("autorizar"); return { usuarioId: "u", contexto: { permisos: [], empresa: { idEstable: "emp_cirt89292731" } } }; },
    pool: { configurado: () => true, connect: async () => { llamadas.push("conectar"); throw Error("no"); } } as never,
    clave: () => "x", modelo: () => "m", llamar: (async () => { llamadas.push("ia"); return new Response("{}"); }) as never };
  await manejarLecturaDocumento({ method: "POST", headers: { "content-type": "application/json" }, query: {}, body: { archivo: "AAAA", qrTexto: null } } as never, r, deps as never);
  assert.equal(r.c, 400); assert.deepEqual(llamadas, ["autorizar"]);
});

const EMPRESA = "30717786706", PROV = "30711111111", CLI = "20123456786";
test("identificar: por el CUIT de la empresa sabe si es compra o venta y de quién", () => {
  const compra = identificar([EMPRESA], leerQrArca(qr({ ...datos, cuit: Number(PROV), nroDocRec: Number(EMPRESA) })), { razon_social_emisor: "  Viola   Hnos SA " });
  assert.deepEqual(compra, { lado: "recibida", cuit: PROV, nombre: "Viola Hnos SA", aviso: null });
  const venta = identificar([EMPRESA], leerQrArca(qr({ ...datos, cuit: Number(EMPRESA), nroDocRec: Number(CLI) })), { razon_social_receptor: "Julio" });
  assert.deepEqual(venta, { lado: "emitida", cuit: CLI, nombre: "Julio", aviso: null });
  const ajena = identificar([EMPRESA], leerQrArca(qr(datos)), null);
  assert.equal(ajena.lado, "recibida"); assert.match(String(ajena.aviso), /a nombre del CUIT 20123456786, no de la empresa/);
  const sinQr = identificar([EMPRESA], null, { cuit_emisor: "30-71111111-1", cuit_receptor: EMPRESA });
  assert.equal(sinQr.cuit, PROV); assert.equal(sinQr.aviso, null);
  assert.match(String(identificar([EMPRESA], null, { cuit_emisor: "30711111110", cuit_receptor: EMPRESA }).aviso), /CUIT válido/, "dígito verificador mal");
  assert.match(String(identificar([], null, { cuit_emisor: PROV }).aviso), /Falta cargar el CUIT de la empresa/);
});

test("cuenta y estado: lista solo si todo cierra", () => {
  const cuentas = [{ id: "a", nombre: "X", rol: "cliente" }, { id: "b", nombre: "X", rol: "proveedor" }];
  assert.equal(elegirCuenta("recibida", cuentas)?.id, "b"); assert.equal(elegirCuenta("emitida", cuentas)?.id, "a");
  assert.equal(elegirCuenta("recibida", [{ id: "v", nombre: "X", rol: "vinculada" }])?.id, "v");
  assert.equal(elegirCuenta("recibida", [{ id: "a", nombre: "X", rol: "cliente" }]), null, "no usa la de cliente para una compra");
  const q = leerQrArca(qr(datos))!;
  const p = { tipo: "factura_recibida", lado: null, numero: "0003-00040227", fecha: "2026-12-01", vencimiento: null, importe: 12100,
    desglose: { subtotal: 10000, iva_21: 2100 }, categoria: null, fuentes: { numero: "qr", fecha: "qr", importe: "qr" } } as const;
  const c = cuentas[1];
  assert.equal(estadoDeLectura({ ...p, desglose: { ...p.desglose } }, [], c, false, q), "lista");
  assert.equal(estadoDeLectura({ ...p, desglose: { ...p.desglose } }, ["algo"], c, false, q), "revisar");
  assert.equal(estadoDeLectura({ ...p, desglose: { ...p.desglose } }, [], c, false, null), "revisar", "foto sin QR se revisa");
  assert.equal(estadoDeLectura({ ...p, desglose: { ...p.desglose } }, [], c, false, null, true), "lista", "PDF digital sin QR puede estar lista");
  assert.equal(estadoDeLectura({ ...p, desglose: { subtotal: 10000 } }, [], c, false, null, true), "revisar", "PDF que no suma, se revisa");
  assert.ok(!armarPropuesta("proveedor", null, null, { tipo_comprobante: "factura", total: 1 }, true).avisos.some((a) => /QR/.test(a)), "al PDF no se le pide QR");
  // Foto sin QR legible (ej. Rinos: 58.830,58 + 12.354,42 = 71.185,00, CUIT válido, a nombre de la empresa)
  const rinos = { ...p, numero: "0002-00018337", importe: 7118500, desglose: { subtotal: 5883058, iva_21: 1235442 } };
  const ok = { lado: "recibida" as const, cuit: "30718917561", nombre: "RINOS SRL", aviso: null };
  assert.equal(controladaSinQr(rinos, [], ok), true);
  assert.equal(controladaSinQr(rinos, ["La IA avisa: el total está borroso"], ok), false, "con dudas de la IA no");
  assert.equal(controladaSinQr(rinos, [], { ...ok, aviso: "a nombre de otro" }), false, "a nombre de otra empresa no");
  assert.equal(controladaSinQr({ ...rinos, desglose: { subtotal: 5883058 } }, [], ok), false, "si no suma no");
  assert.equal(controladaSinQr({ ...rinos, numero: "18337" }, [], ok), false, "número incompleto no");
  assert.equal(estadoDeLectura(rinos, [], c, false, null, false, true), "lista");
  assert.equal(estadoDeLectura({ ...p, desglose: { subtotal: 10000 } }, [], c, false, q), "revisar", "no suma");
  assert.equal(estadoDeLectura({ ...p, desglose: { ...p.desglose } }, [], null, false, q), "nueva");
  assert.equal(estadoDeLectura({ ...p, desglose: { ...p.desglose } }, [], c, true, q), "repetida");
});

test("bandeja: el pedido de 'Confirmar todas' sale completo o no sale", () => {
  const lectura = { estado: "lista", avisos: [], mime: "image/jpeg", lectura: { modelo: "m" },
    propuesta: { tipo: "factura_recibida", lado: null, numero: "0003-00040227", fecha: "2026-12-01", vencimiento: "2026-12-31", importe: 12100,
      desglose: { subtotal: 10000, iva_21: 2100 }, categoria: "bienes_de_cambio", fuentes: { numero: "qr", fecha: "qr", importe: "qr" } },
    tercero: { cuit: PROV, nombre: "Viola", rol: "proveedor", lado: "recibida", cuenta: { id: ID, nombre: "Viola", rol: "proveedor" } } } as const;
  const item: ItemBandeja = { id: "1", nombre: "f.jpg", estado: "lista", archivo: { b64: jpeg, mime: "image/jpeg" }, lectura: structuredClone(lectura) as never };
  const ped = pedidoDesdeLectura(item)!;
  assert.equal(ped.cuenta, ID); assert.equal(ped.foto, jpeg); assert.equal(ped.vencimiento, "2026-12-31"); assert.deepEqual(ped.aplicaciones, []);
  assert.equal(typeof leerPedidoDocumento({ accion: "cargar", ...ped }), "object", "el servidor lo acepta");
  const mal = structuredClone(item); mal.lectura!.propuesta.desglose = { subtotal: 10000 };
  assert.equal(pedidoDesdeLectura(mal), null, "desglose que no suma");
  const clienteConFacturaRecibida = structuredClone(item); clienteConFacturaRecibida.lectura!.tercero.cuenta = { id: ID, nombre: "V", rol: "cliente" };
  assert.equal(pedidoDesdeLectura(clienteConFacturaRecibida), null, "tipo que no corresponde a la cuenta");
  assert.equal(listasParaConfirmar([item, { ...item, id: "2", estado: "revisar" }, mal]).length, 1);
  const nueva: ItemBandeja = { ...structuredClone(item), estado: "nueva" }; nueva.lectura!.tercero.cuenta = null;
  const despues = conCuentaNueva(nueva, { id: ID, nombre: "Viola SA", rol: "proveedor" });
  assert.equal(despues.estado, "revisar"); assert.equal(despues.lectura?.tercero.cuenta?.nombre, "Viola SA");
  assert.equal(listasParaConfirmar([despues]).length, 0, "la de alta nueva se revisa de a una");
});
