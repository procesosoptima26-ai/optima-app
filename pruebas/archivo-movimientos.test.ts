import test from "node:test";
import assert from "node:assert/strict";
import {
  COLUMNAS_ARCHIVO, armarFilaArchivo, enTandas, sqlGuardarTanda, valoresDeFila,
} from "../scripts/archivo-movimientos-nucleo.mjs";

const EMPRESA = "emp_cirt89292731";
const P1 = `rec${"P".repeat(14)}`;
const U1 = `rec${"U".repeat(14)}`;
const U2 = `rec${"V".repeat(14)}`;
const M1 = `rec${"M".repeat(14)}`;
const referencias = {
  productos: new Map([[P1, { codigo: "7790070433329", nombre: "Pan rallado Favorita 900gr" }]]),
  ubicaciones: new Map([[U1, "BELLA VISTA | GÓNDOLA"], [U2, "BELLA VISTA | DEPÓSITO"]]),
};

const movimiento = (campos: Record<string, unknown> = {}, id = M1) => ({
  id,
  fields: {
    ID: 1234, PRODUCTO: [P1], TIPO_MOVIMIENTO: { id: "selA", name: "EGRESO", color: "red" },
    MOTIVO: { id: "selB", name: "VENTA" }, CANTIDAD: 2, "UBICACIÓN ORIGEN": [U1],
    FECHA_HORA: "2026-12-01T15:30:00.000Z", PROCESADO: true, OBSERVACIONES: "Ventas archivo: 01-12.xlsx",
    ...campos,
  },
});

test("arma la fila con código, nombre y ubicación", () => {
  const r = armarFilaArchivo(movimiento(), EMPRESA, referencias);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.fila.empresa_id, EMPRESA);
  assert.equal(r.fila.producto_codigo, "7790070433329");
  assert.equal(r.fila.producto_nombre, "Pan rallado Favorita 900gr");
  assert.equal(r.fila.ubicacion_origen, "BELLA VISTA | GÓNDOLA");
  assert.equal(r.fila.ubicacion_destino, null);
  assert.equal(r.fila.tipo, "EGRESO");
  assert.equal(r.fila.motivo, "VENTA");
  assert.equal(r.fila.cantidad, 2);
  assert.equal(r.fila.procesado, true);
  assert.equal(r.fila.fecha_hora, "2026-12-01T15:30:00.000Z");
});

test("transferencia: guarda origen y destino, y cantidades negativas o decimales", () => {
  const r = armarFilaArchivo(
    movimiento({ "UBICACIÓN DESTINO": [U2], CANTIDAD: -0.25, VENCIMIENTO: "2027-05-21" }), EMPRESA, referencias);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.fila.ubicacion_destino, "BELLA VISTA | DEPÓSITO");
  assert.equal(r.fila.cantidad, -0.25);
  assert.equal(r.fila.vencimiento, "2027-05-21");
});

test("no inventa datos: sin fecha, sin cantidad o con id inválido no se copia", () => {
  assert.deepEqual(armarFilaArchivo(movimiento({ FECHA_HORA: undefined }), EMPRESA, referencias), { ok: false, motivo: "SIN_FECHA" });
  assert.deepEqual(armarFilaArchivo(movimiento({ CANTIDAD: "2" }), EMPRESA, referencias), { ok: false, motivo: "CANTIDAD_INVALIDA" });
  assert.deepEqual(armarFilaArchivo(movimiento({}, "xyz"), EMPRESA, referencias), { ok: false, motivo: "ID_INVALIDO" });
  assert.deepEqual(armarFilaArchivo(movimiento(), "emp_malo", referencias), { ok: false, motivo: "EMPRESA_INVALIDA" });
});

test("producto desconocido: usa el nombre del movimiento y deja el código vacío", () => {
  const r = armarFilaArchivo(
    movimiento({ PRODUCTO: [`rec${"Z".repeat(14)}`], "NOMBRE_MÁSTER": ["Producto viejo"] }), EMPRESA, referencias);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.fila.producto_codigo, null);
  assert.equal(r.fila.producto_nombre, "Producto viejo");
});

test("la fecha de procesado y los errores del motor se conservan", () => {
  const r = armarFilaArchivo(
    movimiento({ PROCESADO: false, ERROR_MOTOR: "Stock insuficiente", FECHA_PROCESADO: "2026-12-01T15:31:00.000Z" }),
    EMPRESA, referencias);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.fila.procesado, false);
  assert.equal(r.fila.error_motor, "Stock insuficiente");
  assert.equal(r.fila.fecha_procesado, "2026-12-01T15:31:00.000Z");
});

test("tandas: reparte sin perder ni repetir", () => {
  const lista = Array.from({ length: 10 }, (_, i) => i);
  const t = enTandas(lista, 4);
  assert.deepEqual(t.map((x) => x.length), [4, 4, 2]);
  assert.deepEqual(t.flat(), lista);
  assert.deepEqual(enTandas([], 4), []);
  assert.throws(() => enTandas(lista, 0));
});

test("SQL: marcadores consecutivos, sin borrar, y una fila coincide con las columnas", () => {
  const sql = sqlGuardarTanda(2);
  const n = COLUMNAS_ARCHIVO.length;
  assert.ok(sql.includes(`$${2 * n}`) && !sql.includes(`$${2 * n + 1}`));
  assert.ok(sql.includes("ON CONFLICT (empresa_id, airtable_id) DO UPDATE"));
  assert.ok(!/delete|truncate|drop/i.test(sql));
  const r = armarFilaArchivo(movimiento(), EMPRESA, referencias);
  assert.equal(r.ok && valoresDeFila(r.fila).length, n);
  assert.throws(() => sqlGuardarTanda(0));
  assert.throws(() => sqlGuardarTanda(5000));
});
