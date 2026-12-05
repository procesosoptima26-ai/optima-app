import test from "node:test";
import assert from "node:assert/strict";
import {
  armarCuentas, armarMovimientos, totalizar, manejarCuentasCorrientes, type DependenciasCC,
} from "../handlers/cuentas-corrientes/consulta.js";
import { configuracionLecturaCCValida, rolLecturaCCValido, TABLAS_CC } from "../lib/pool-lectura-cuentas-corrientes.js";

const EMPRESA = "emp_cirt89292731";
const CUENTA = "11111111-2222-4333-8444-555555555555";

function respuesta() {
  const r = { codigo: 0, cuerpo: undefined as unknown, headers: {} as Record<string, string>,
    status(c: number) { r.codigo = c; return r; }, json(b: unknown) { r.cuerpo = b; return r; },
    setHeader(k: string, v: string) { r.headers[k] = v; } };
  return r;
}

type Consulta = { sql: string; params?: unknown[] };
function poolFalso(responder: (sql: string, params?: unknown[]) => Record<string, unknown>[], configurado = true) {
  const consultas: Consulta[] = [];
  let liberadas = 0;
  const pool = {
    configurado: () => configurado,
    connect: async () => ({
      query: async (sql: string, params?: unknown[]) => { consultas.push({ sql, params }); const rows = responder(sql, params); return { rows, rowCount: rows.length }; },
      release: () => { liberadas++; },
    }),
  };
  return { pool, consultas, liberadas: () => liberadas };
}

function deps(permisos: string[], pool: DependenciasCC["pool"], idEstable: string | undefined = EMPRESA): DependenciasCC {
  return { autorizar: async () => ({ contexto: { permisos, empresa: idEstable ? { idEstable } : {} } }), pool };
}
const pedir = (query: Record<string, string>, method = "GET") => ({ method, query }) as never;

test("lista: fija la empresa de la sesión dentro de una transacción de solo lectura", async () => {
  const f = poolFalso((sql) => sql.includes("FROM optima_operativo.cc_cuentas c") ? [
    { id: CUENTA, nombre: "La Calandria", cuit: "20123", rol: "proveedor", compensable: false, tercero_id: "t1",
      saldo: "-150000", pendientes: "2", importe_pendiente: "150000", mas_viejo: "2026-01-05", sin_aplicar: "0" },
  ] : []);
  const res = respuesta();
  await manejarCuentasCorrientes(pedir({ vista: "cc-cuentas" }), res as never, deps(["cuentasCorrientes.ver"], f.pool));
  assert.equal(res.codigo, 200);
  assert.equal(f.consultas[0].sql, "BEGIN READ ONLY");
  assert.match(f.consultas[1].sql, /set_config\('optima\.empresa_id', \$1, true\)/);
  assert.deepEqual(f.consultas[1].params, [EMPRESA]);
  assert.equal(f.consultas.at(-1)!.sql, "COMMIT");
  assert.equal(f.liberadas(), 1);
  const cuerpo = res.cuerpo as { cuentas: unknown[]; totales: { teDeben: number; debes: number }; permisos: { verSocios: boolean } };
  assert.equal(cuerpo.cuentas.length, 1);
  assert.deepEqual(cuerpo.totales, { teDeben: 0, debes: 150000, aRevisar: 0, cuentasARevisar: 0, vencidoACobrar: 0, vencidoAPagar: 0, cuentasVencidas: 0 });
  assert.equal(cuerpo.permisos.verSocios, false);
  assert.equal(f.consultas[2].params![0], false, "sin verSocios la consulta excluye socios");
});

test("lista: con verSocios pide también las cuentas de socio", async () => {
  const f = poolFalso(() => []);
  const res = respuesta();
  await manejarCuentasCorrientes(pedir({ vista: "cc-cuentas" }), res as never,
    deps(["cuentasCorrientes.ver", "cuentasCorrientes.verSocios"], f.pool));
  assert.equal(f.consultas[2].params![0], true);
});

test("no configurado → 503 sin tocar la base", async () => {
  const f = poolFalso(() => [], false);
  const res = respuesta();
  await manejarCuentasCorrientes(pedir({ vista: "cc-cuentas" }), res as never, deps(["cuentasCorrientes.ver"], f.pool));
  assert.equal(res.codigo, 503);
  assert.equal(f.consultas.length, 0);
});

test("sin autorización responde el guard y no se consulta", async () => {
  const f = poolFalso(() => []);
  const res = respuesta();
  await manejarCuentasCorrientes(pedir({ vista: "cc-cuentas" }), res as never, { autorizar: async () => null, pool: f.pool });
  assert.equal(f.consultas.length, 0);
});

test("empresa sin id estable → 403", async () => {
  const f = poolFalso(() => []);
  const res = respuesta();
  await manejarCuentasCorrientes(pedir({ vista: "cc-cuentas" }), res as never, deps(["cuentasCorrientes.ver"], f.pool, ""));
  assert.equal(res.codigo, 403);
  assert.equal(f.consultas.length, 0);
});

test("solo GET; vista desconocida 400; cuenta inválida 400", async () => {
  const f = poolFalso(() => []);
  let res = respuesta();
  await manejarCuentasCorrientes(pedir({ vista: "cc-cuentas" }, "POST"), res as never, deps(["cuentasCorrientes.ver"], f.pool));
  assert.equal(res.codigo, 405);
  res = respuesta();
  await manejarCuentasCorrientes(pedir({ vista: "cc-otra" }), res as never, deps(["cuentasCorrientes.ver"], f.pool));
  assert.equal(res.codigo, 400);
  res = respuesta();
  await manejarCuentasCorrientes(pedir({ vista: "cc-ficha", cuenta: "1; DROP TABLE x" }), res as never, deps(["cuentasCorrientes.ver"], f.pool));
  assert.equal(res.codigo, 400);
  assert.equal(f.consultas.length, 0);
});

test("ficha inexistente o de socio sin permiso → 404", async () => {
  const f = poolFalso(() => []);
  const res = respuesta();
  await manejarCuentasCorrientes(pedir({ vista: "cc-ficha", cuenta: CUENTA }), res as never, deps(["cuentasCorrientes.ver"], f.pool));
  assert.equal(res.codigo, 404);
  assert.equal(f.consultas[2].params![1], false);
});

test("ficha: saldo acumulado y aplicaciones", async () => {
  const f = poolFalso((sql) => {
    if (sql.includes("WHERE c.id = $1")) return [{ id: CUENTA, nombre: "José Viola", cuit: null, rol: "proveedor", compensable: false }];
    if (sql.includes("UNION ALL")) return [
      { clase: "documento", id: "d1", tipo: "factura_recibida", numero: "A-1", fecha: "2026-01-02", efecto: -1, importe: "100000", aplicado: "60000", origen: "importado" },
      { clase: "pago", id: "p1", tipo: "pago", numero: "7", fecha: "2026-01-10", efecto: 1, importe: "60000", aplicado: "60000", medios: "efectivo", origen: "importado" },
    ];
    if (sql.includes("FROM optima_operativo.cc_aplicaciones a WHERE")) return [{ documento_id: "d1", origen_id: "p1", importe: "60000" }];
    return [];
  });
  const res = respuesta();
  await manejarCuentasCorrientes(pedir({ vista: "cc-ficha", cuenta: CUENTA }), res as never, deps(["cuentasCorrientes.ver"], f.pool));
  assert.equal(res.codigo, 200);
  const c = res.cuerpo as { saldo: number; movimientos: Array<{ saldo: number; pendiente: number; aplicaciones: unknown[]; haber: number; debe: number }> };
  assert.equal(c.saldo, -40000);
  assert.deepEqual(c.movimientos.map((m) => m.saldo), [-100000, -40000]);
  assert.equal(c.movimientos[0].pendiente, 40000);
  assert.equal(c.movimientos[0].haber, 100000);
  assert.equal(c.movimientos[1].debe, 60000);
  assert.deepEqual(c.movimientos[0].aplicaciones, [{ id: "p1", importe: 60000 }]);
  assert.deepEqual(c.movimientos[1].aplicaciones, [{ id: "d1", importe: 60000 }]);
});

test("error de base → 500 genérico, ROLLBACK y conexión liberada", async () => {
  const f = poolFalso((sql) => { if (sql.includes("cc_cuentas")) throw Error("detalle interno"); return []; });
  const res = respuesta();
  const errorOriginal = console.error; console.error = () => {};
  try {
    await manejarCuentasCorrientes(pedir({ vista: "cc-cuentas" }), res as never, deps(["cuentasCorrientes.ver"], f.pool));
  } finally { console.error = errorOriginal; }
  assert.equal(res.codigo, 500);
  assert.doesNotMatch(JSON.stringify(res.cuerpo), /detalle interno/);
  assert.ok(f.consultas.some((q) => q.sql === "ROLLBACK"));
  assert.equal(f.liberadas(), 1);
});

test("armado: totales no mezclan socios; importes fuera de rango fallan", () => {
  const base = { cuit: null, compensable: true, tercero_id: "t", pendientes: 0, importe_pendiente: 0, mas_viejo: null, sin_aplicar: 0 };
  const cuentas = armarCuentas([
    { ...base, id: "a", nombre: "A", rol: "cliente", saldo: "500" },
    { ...base, id: "b", nombre: "B", rol: "socio", saldo: "-9999" },
    { ...base, id: "c", nombre: "C", rol: "proveedor", saldo: "-200" },
  ]);
  assert.deepEqual(totalizar(cuentas), { teDeben: 500, debes: 200, aRevisar: 0, cuentasARevisar: 0, vencidoACobrar: 0, vencidoAPagar: 0, cuentasVencidas: 0 });
  assert.throws(() => armarCuentas([{ ...base, id: "x", nombre: "X", rol: "cliente", saldo: "1e30" }]));
  assert.equal(armarMovimientos([], []).length, 0);
});

test("fecha DATE de pg no se corre de día", () => {
  const [m] = armarMovimientos([{ clase: "documento", id: "d", tipo: "saldo_inicial", fecha: new Date(2026, 0, 1), efecto: 1, importe: 1, aplicado: 0 }], []);
  assert.equal(m.fecha, "2026-01-01");
});

test("pool: valida configuración y rol de solo lectura", () => {
  assert.equal(configuracionLecturaCCValida({ dsn: "", rol: "" }), false);
  assert.equal(configuracionLecturaCCValida({ dsn: "postgresql://optima_prod_reader:x@h/db?sslmode=require", rol: "optima_prod_reader" }), true);
  assert.equal(configuracionLecturaCCValida({ dsn: "postgresql://neondb_owner:x@h/db?sslmode=require", rol: "optima_prod_reader" }), false);
  const fila: Record<string, unknown> = { usuario: "optima_prod_reader", superusuario: false, omite_rls: false, uso_esquema: true };
  for (const t of TABLAS_CC) Object.assign(fila, { [`select_${t}`]: true, [`insert_${t}`]: false, [`update_${t}`]: false, [`delete_${t}`]: false });
  assert.equal(rolLecturaCCValido([fila], "optima_prod_reader"), true);
  assert.equal(rolLecturaCCValido([{ ...fila, omite_rls: true }], "optima_prod_reader"), false, "no puede saltear RLS");
  assert.equal(rolLecturaCCValido([{ ...fila, superusuario: true }], "optima_prod_reader"), false);
  assert.equal(rolLecturaCCValido([{ ...fila, insert_cc_pagos: true }], "optima_prod_reader"), false, "no puede escribir");
  assert.equal(rolLecturaCCValido([{ ...fila, select_cc_echeqs: false }], "optima_prod_reader"), false, "tiene que leer todo");
  assert.equal(rolLecturaCCValido([fila], "otro_rol"), false);
});

test("préstamos cuentan como pendientes; en cuentas de socio no se marca nada pendiente", () => {
  const filas = [
    { clase: "documento", id: "p1", tipo: "prestamo_recibido", fecha: "2026-01-01", efecto: -1, importe: "500000", aplicado: "100000" },
    { clase: "documento", id: "f1", tipo: "factura_recibida", fecha: "2026-01-02", efecto: -1, importe: "20000", aplicado: "0" },
  ];
  const normal = armarMovimientos(filas, []);
  assert.deepEqual(normal.map((m) => m.pendiente), [400000, 20000]);
  const socio = armarMovimientos(filas, [], true);
  assert.deepEqual(socio.map((m) => m.pendiente), [0, 0]);
  assert.equal(socio.at(-1)!.saldo, -520000, "el saldo del socio no cambia");
});

test("pago a proveedor o cobro de cliente sin factura: va a revisar, no a los totales", () => {
  const base = { cuit: null, compensable: false, tercero_id: "t", pendientes: 0, importe_pendiente: 0, mas_viejo: null, sin_aplicar: 0 };
  const cuentas = armarCuentas([
    { ...base, id: "a", nombre: "Aguas", rol: "proveedor", saldo: "9955773" },
    { ...base, id: "b", nombre: "Cliente anticipo", rol: "cliente", saldo: "-5000" },
    { ...base, id: "c", nombre: "Viola", rol: "proveedor", saldo: "-134681699" },
    { ...base, id: "d", nombre: "Calandria", rol: "cliente", saldo: "603275885" },
    { ...base, id: "e", nombre: "Aliprem", rol: "vinculada", saldo: "386350700" },
  ]);
  assert.deepEqual(cuentas.map((c) => c.aRevisar), ["pago_sin_factura", "cobro_sin_factura", null, null, null]);
  assert.deepEqual(totalizar(cuentas), { teDeben: 603275885 + 386350700, debes: 134681699, aRevisar: 9955773 + 5000, cuentasARevisar: 2, vencidoACobrar: 0, vencidoAPagar: 0, cuentasVencidas: 0 });
});
