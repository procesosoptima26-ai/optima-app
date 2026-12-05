import test from "node:test";
import assert from "node:assert/strict";
import { leerPedidoObservacion, manejarObservacion, type DependenciasObservacion } from "../handlers/cuentas-corrientes/observaciones.js";
import { configuracionEscrituraCCValida, rolEscrituraCCValido, PERMISOS_ESCRITURA_CC } from "../lib/pool-escritura-cuentas-corrientes.js";

const ID = "11111111-2222-4333-8444-555555555555";
const ID2 = "21111111-2222-4333-8444-555555555555";
const crear = { accion: "crear", cuenta: ID, movimiento: { clase: "documento", id: ID2 }, texto: "Se descontó mercadería", visibleCliente: true };

function respuesta() {
  const r = { codigo: 0, cuerpo: undefined as unknown, status(c: number) { r.codigo = c; return r; },
    json(b: unknown) { r.cuerpo = b; return r; }, setHeader() {} };
  return r;
}
function poolFalso(responder: (sql: string) => Record<string, unknown>[], configurado = true) {
  const consultas: string[] = []; let liberadas = 0;
  return {
    consultas, liberadas: () => liberadas,
    pool: { configurado: () => configurado, connect: async () => ({
      query: async (sql: string) => { consultas.push(sql); const rows = responder(sql); return { rows, rowCount: rows.length }; },
      release: () => { liberadas++; },
    }) },
  };
}
const deps = (pool: DependenciasObservacion["pool"], permisos = ["cuentasCorrientes.cargar"], empresa = "emp_cirt89292731"): DependenciasObservacion =>
  ({ autorizar: async () => ({ usuarioId: "recX", usuario: "ANTO", contexto: { permisos, empresa: { idEstable: empresa } } }), pool });
const pedir = (body: unknown, tipo = "application/json", method = "POST") => ({ method, headers: { "content-type": tipo }, query: {}, body }) as never;

test("valida el pedido: campos exactos, texto 1..1000, versión entera", () => {
  assert.equal(leerPedidoObservacion(crear)?.accion, "crear");
  assert.equal(leerPedidoObservacion({ ...crear, empresa: "emp_otra" }), null, "no acepta la empresa desde el navegador");
  assert.equal(leerPedidoObservacion({ ...crear, texto: "" }), null);
  assert.equal(leerPedidoObservacion({ ...crear, texto: "a".repeat(1001) }), null);
  assert.equal(leerPedidoObservacion({ ...crear, visibleCliente: "si" }), null);
  assert.equal(leerPedidoObservacion({ ...crear, cuenta: "1; DROP" }), null);
  assert.equal(leerPedidoObservacion({ accion: "editar", observacion: ID, version: 2, texto: "x", visibleCliente: false })?.accion, "editar");
  assert.equal(leerPedidoObservacion({ accion: "editar", observacion: ID, texto: "x", visibleCliente: false }), null, "sin versión no");
  assert.equal(leerPedidoObservacion({ accion: "eliminar", observacion: ID, version: 1 })?.accion, "eliminar");
  assert.equal(leerPedidoObservacion([]), null);
});

test("solo POST con JSON; sin autorización no toca la base", async () => {
  const f = poolFalso(() => []);
  let r = respuesta(); await manejarObservacion(pedir(crear, "application/json", "GET"), r as never, deps(f.pool)); assert.equal(r.codigo, 405);
  r = respuesta(); await manejarObservacion(pedir(crear, "application/x-www-form-urlencoded"), r as never, deps(f.pool)); assert.equal(r.codigo, 415);
  r = respuesta(); await manejarObservacion(pedir(crear), r as never, { autorizar: async () => null, pool: f.pool }); assert.equal(r.codigo, 0);
  r = respuesta(); await manejarObservacion(pedir({ ...crear, texto: "" }), r as never, deps(f.pool)); assert.equal(r.codigo, 400);
  r = respuesta(); await manejarObservacion(pedir(crear), r as never, deps(f.pool, undefined, "")); assert.equal(r.codigo, 403);
  assert.equal(f.consultas.length, 0);
});

test("sin escritor configurado → 503 sin conectar", async () => {
  const f = poolFalso(() => [], false);
  const r = respuesta(); await manejarObservacion(pedir(crear), r as never, deps(f.pool));
  assert.equal(r.codigo, 503); assert.equal(f.consultas.length, 0);
});

test("crear: transacción con la empresa de la sesión, alta y auditoría, COMMIT", async () => {
  const f = poolFalso((sql) => {
    if (sql.includes("FROM optima_operativo.cc_cuentas")) return [{ rol: "cliente" }];
    if (sql.includes("SELECT 1 FROM optima_operativo.cc_documentos")) return [{ "?column?": 1 }];
    if (sql.includes("INSERT INTO optima_operativo.cc_observaciones")) return [{ id: ID, documento_id: ID2, pago_id: null, texto: "Se descontó mercadería",
      visible_cliente: true, version: 1, estado: "vigente", creado_por: "ANTO", creado_en: "2026-12-05T10:00:00Z", modificado_por: null, modificado_en: null }];
    return [];
  });
  const r = respuesta(); await manejarObservacion(pedir(crear), r as never, deps(f.pool));
  assert.equal(r.codigo, 201, JSON.stringify(r.cuerpo));
  assert.equal(f.consultas[0], "BEGIN");
  assert.match(f.consultas[1], /set_config\('optima\.empresa_id'/);
  assert.ok(f.consultas.some((q) => q.includes("INSERT INTO optima_operativo.cc_auditoria")));
  assert.equal(f.consultas.at(-1), "COMMIT");
  assert.equal(f.liberadas(), 1);
});

test("socio sin permiso o movimiento inexistente → 404 con ROLLBACK; error de base → 500 genérico", async () => {
  let f = poolFalso((sql) => sql.includes("cc_cuentas") ? [{ rol: "socio" }] : []);
  let r = respuesta(); await manejarObservacion(pedir(crear), r as never, deps(f.pool));
  assert.equal(r.codigo, 404); assert.ok(f.consultas.includes("ROLLBACK")); assert.ok(!f.consultas.some((q) => q.includes("INSERT")));
  f = poolFalso((sql) => { if (sql.includes("cc_cuentas")) throw Error("detalle interno"); return []; });
  const original = console.error; console.error = () => {};
  try { r = respuesta(); await manejarObservacion(pedir(crear), r as never, deps(f.pool)); } finally { console.error = original; }
  assert.equal(r.codigo, 500); assert.doesNotMatch(JSON.stringify(r.cuerpo), /detalle interno/);
  assert.ok(f.consultas.includes("ROLLBACK")); assert.equal(f.liberadas(), 1);
});

test("usuario de escritura: configuración y permisos exactos", () => {
  assert.equal(configuracionEscrituraCCValida({ dsn: "postgresql://optima_cc_writer:x@h/db?sslmode=require", rol: "optima_cc_writer" }), true);
  assert.equal(configuracionEscrituraCCValida({ dsn: "postgresql://neondb_owner:x@h/db", rol: "optima_cc_writer" }), false, "nunca el dueño");
  assert.equal(configuracionEscrituraCCValida({ dsn: "postgresql://optima_cc_writer:x@h/db?options=-c", rol: "optima_cc_writer" }), false);
  const fila: Record<string, unknown> = { usuario: "optima_cc_writer", usuario_sesion: "optima_cc_writer", superusuario: false, omite_rls: false,
    crea_bd: false, crea_rol: false, replica: false, hereda: false, crea_objetos_bd: false, uso_esquema: true, crea_esquema: false, rls_estricto: true };
  for (const [t, ps] of Object.entries(PERMISOS_ESCRITURA_CC))
    ["select", "insert", "update", "delete", "truncate"].forEach((p, i) => { fila[`${p}_${t}`] = ps[i]; });
  assert.equal(rolEscrituraCCValido([fila], "optima_cc_writer"), true);
  assert.equal(rolEscrituraCCValido([{ ...fila, delete_cc_observaciones: true }], "optima_cc_writer"), false, "sin DELETE");
  assert.equal(rolEscrituraCCValido([{ ...fila, update_cc_documento_impuestos: true }], "optima_cc_writer"), false, "el desglose no se modifica");
  assert.equal(rolEscrituraCCValido([{ ...fila, delete_cc_documentos: true }], "optima_cc_writer"), false, "los comprobantes no se borran");
  // UPDATE en documentos existe solo para anular o poner en espera: la regla de la base (0013) rechaza cualquier otro cambio.
  assert.equal(PERMISOS_ESCRITURA_CC.cc_documentos.join(), "true,true,true,false,false");
  assert.equal(rolEscrituraCCValido([{ ...fila, rls_estricto: false }], "optima_cc_writer"), false);
  assert.equal(rolEscrituraCCValido([{ ...fila, hereda: true }], "optima_cc_writer"), false);
  assert.equal(PERMISOS_ESCRITURA_CC.cc_observaciones.join(), "true,true,true,false,false");
});
