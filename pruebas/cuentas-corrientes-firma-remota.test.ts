import test from "node:test";
import assert from "node:assert/strict";
import { crearToken, empresaDelToken, huellaToken, manejarFirmaRemota, manejarLinkFirma } from "../handlers/cuentas-corrientes/firma-remota.js";
import { htmlRecibo } from "../src/modules/cuentas-corrientes/resumen-cuenta.js";

const respuesta = () => { const r = { codigo: 0, cuerpo: undefined as unknown, status(c: number) { r.codigo = c; return r; }, json(b: unknown) { r.cuerpo = b; return r; }, setHeader() {} }; return r; };
const pedir = (body: unknown, tipo = "application/json", method = "POST") => ({ method, headers: { "content-type": tipo }, query: {}, body }) as never;
const poolQueNoConecta = (llamadas: string[]) => ({ configurado: () => true, connect: async () => { llamadas.push("conectar"); throw Error("no debería conectar"); } }) as never;

test("código del link: 256 bits, empresa adelante, se guarda solo la huella", () => {
  const a = crearToken("emp_cirt89292731"), b = crearToken("emp_cirt89292731");
  assert.notEqual(a.token, b.token);
  assert.equal(empresaDelToken(a.token), "emp_cirt89292731");
  assert.equal(a.hash, huellaToken(a.token)); assert.match(a.hash, /^[0-9a-f]{64}$/);
  assert.equal(a.token.includes(a.hash), false);
  for (const malo of ["", "hola", "emp_cirt89292731", `emp_CIRT89292731.${"a".repeat(43)}`, `emp_cirt89292731.${"a".repeat(42)}`, null, 5])
    assert.equal(empresaDelToken(malo), null);
});

test("página pública: sin código válido no toca la base", async () => {
  const llamadas: string[] = [];
  for (const body of [{ accion: "ver", t: "nada" }, { accion: "borrar", t: crearToken("emp_cirt89292731").token },
    { accion: "ver", t: crearToken("emp_cirt89292731").token, extra: 1 }]) {
    const r = respuesta(); await manejarFirmaRemota(pedir(body), r as never, { pool: poolQueNoConecta(llamadas) });
    assert.equal(r.codigo, 404);
  }
  let r = respuesta(); await manejarFirmaRemota(pedir({}, "application/json", "GET"), r as never, { pool: poolQueNoConecta(llamadas) }); assert.equal(r.codigo, 405);
  r = respuesta(); await manejarFirmaRemota(pedir({}, "text/plain"), r as never, { pool: poolQueNoConecta(llamadas) }); assert.equal(r.codigo, 415);
  assert.deepEqual(llamadas, []);
});

test("crear link exige sesión con permiso CARGAR", async () => {
  const llamadas: string[] = [];
  const r = respuesta();
  await manejarLinkFirma(pedir({ pago: "11111111-2222-4333-8444-555555555555", empresaNombre: "X" }), r as never,
    { autorizar: async () => { llamadas.push("autorizar"); return null; }, pool: poolQueNoConecta(llamadas) });
  assert.deepEqual(llamadas, ["autorizar"]);
});

test("el recibo dice que se firmó a distancia y quién mandó el link", () => {
  const html = htmlRecibo({ id: "p", cuentaId: "c", cuenta: "JULIO", cuit: null, rol: "cliente", sentido: "cobro", numero: 34, fecha: "2026-12-05", total: 1500000,
    estado: "confirmado", observacion: null, importado: false, creadoPor: "Q", anulado: null, saldoResultante: 0, medios: [], aplicaciones: [],
    firma: { nombre: "Julio Saiach", dni: null, imagen: "AAAA", tomadaPor: "A distancia (link de QUIROGAS_ADMIN)", tomadaEn: "2026-12-05 14:00:00+00", codigo: "BAD4-1B2E-0DE7-0B32", verificada: true } }, "MORELLIS");
  assert.match(html, /firmado electrónicamente a distancia/i);
  assert.match(html, /con link enviado por QUIROGAS_ADMIN/);
});
