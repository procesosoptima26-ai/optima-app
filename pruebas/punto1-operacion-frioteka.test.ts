/**
 * OPTIMA · Core / Punto 1 · Regresión operativa de Frioteka.
 * Sólo datos ficticios y funciones puras. Sin fetch, sin red, sin escrituras.
 * Se ejecuta además de las pruebas integradas existentes del repositorio.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  productoDeEmpresa,
  sucursalSolicitada,
  ubicacionPermitida,
  lotePermitido,
  movimientoPermitido,
  sucursalRealDeUbicacion,
  type RegistroOperativo,
} from "../lib/alcance-operativo.js";
import type { ContextoCore } from "../core/seguridad.js";

const empresaFrioteka = "recAAAAAAAAAAAAAA";
const empresaAjena = "recBBBBBBBBBBBBBB";
const goya = "recCCCCCCCCCCCCCC";
const bella = "recDDDDDDDDDDDDDD";
const ubicacionGoya = "recEEEEEEEEEEEEEE";
const ubicacionBella = "recFFFFFFFFFFFFFF";
const productoFrioteka = "recGGGGGGGGGGGGGG";
const productoAjeno = "recHHHHHHHHHHHHHH";

function contexto(sucursal: "GOYA" | "BELLA VISTA"): ContextoCore {
  const id = sucursal === "GOYA" ? goya : bella;
  return {
    usuarioId: "recJJJJJJJJJJJJJJ",
    activo: true,
    empresa: { id: empresaFrioteka, clave: "FRIOTEKA_FICTICIA", activa: true },
    sucursalesAutorizadas: [{ id, nombre: sucursal, empresaId: empresaFrioteka, activa: true }],
    modulosEmpresa: ["INVENTARIO", "MOVIMIENTOS"],
    modulosUsuario: ["INVENTARIO", "MOVIMIENTOS"],
    permisos: ["inventario.ver", "movimientos.ver"],
  };
}

const productos = new Map<string, RegistroOperativo>([
  [productoFrioteka, { id: productoFrioteka, fields: { EMPRESA: [empresaFrioteka] } }],
  [productoAjeno, { id: productoAjeno, fields: { EMPRESA: [empresaAjena] } }],
]);
const ubicaciones = new Map<string, RegistroOperativo>([
  [ubicacionGoya, { id: ubicacionGoya, fields: {
    NOMBRE: "GONDOLA", SUCURSAL: "GOYA", SUCURSAL_CORE: [goya],
  } }],
  [ubicacionBella, { id: ubicacionBella, fields: {
    NOMBRE: "GONDOLA", SUCURSAL: "BELLA VISTA", SUCURSAL_CORE: [bella],
  } }],
]);

function lote(productoId: string, ubicacionId: string) {
  return { PRODUCTOS: [productoId], "UBICACIÓN": [ubicacionId], CANTIDAD: 3 };
}

function movimiento(origen?: string, destino?: string) {
  return {
    ...(origen ? { "UBICACIÓN ORIGEN": [origen] } : {}),
    ...(destino ? { "UBICACIÓN DESTINO": [destino] } : {}),
    TIPO_MOVIMIENTO: "EGRESO", MOTIVO: "VENTA", CANTIDAD: 1,
  };
}

test("P1 / sucursales: cada empleado accede a su sucursal autorizada", () => {
  assert.equal(sucursalSolicitada(contexto("GOYA"), "goya")?.id, goya);
  assert.equal(sucursalSolicitada(contexto("BELLA VISTA"), "BELLA VISTA")?.id, bella);
  assert.equal(sucursalSolicitada(contexto("GOYA"), bella), null);
  assert.equal(sucursalSolicitada(contexto("BELLA VISTA"), goya), null);
  assert.equal(sucursalSolicitada(contexto("GOYA"), "OTRA"), null);
});

test("P1 / ubicaciones: GOYA y BELLA VISTA no comparten acceso por tener el mismo nombre", () => {
  assert.equal(ubicacionPermitida(ubicaciones.get(ubicacionGoya)!.fields, contexto("GOYA")), true);
  assert.equal(ubicacionPermitida(ubicaciones.get(ubicacionBella)!.fields, contexto("GOYA")), false);
  assert.equal(ubicacionPermitida(ubicaciones.get(ubicacionBella)!.fields, contexto("BELLA VISTA")), true);
  assert.equal(ubicacionPermitida(ubicaciones.get(ubicacionGoya)!.fields, contexto("BELLA VISTA")), false);
  assert.equal(ubicacionPermitida({ SUCURSAL: "GOYA" }, contexto("GOYA")), false);
});

test("P1 / productos: un lote sólo se consulta si producto y ubicación pertenecen a Frioteka", () => {
  assert.equal(productoDeEmpresa(productos.get(productoFrioteka)!.fields, empresaFrioteka), true);
  assert.equal(productoDeEmpresa(productos.get(productoAjeno)!.fields, empresaFrioteka), false);
  assert.equal(productoDeEmpresa({}, empresaFrioteka), false);
  assert.equal(lotePermitido(lote(productoFrioteka, ubicacionGoya), productos, ubicaciones, contexto("GOYA")), true);
  assert.equal(lotePermitido(lote(productoFrioteka, ubicacionBella), productos, ubicaciones, contexto("GOYA")), false);
  assert.equal(lotePermitido(lote(productoAjeno, ubicacionGoya), productos, ubicaciones, contexto("GOYA")), false);
});

test("P1 / movimientos: lectura propia admitida; operaciones mezcladas entre sucursales rechazadas", () => {
  assert.equal(movimientoPermitido(movimiento(ubicacionGoya), ubicaciones, contexto("GOYA")), true);
  assert.equal(movimientoPermitido(movimiento(undefined, ubicacionBella), ubicaciones, contexto("BELLA VISTA")), true);
  assert.equal(movimientoPermitido(movimiento(ubicacionGoya, ubicacionBella), ubicaciones, contexto("GOYA")), false);
  assert.equal(movimientoPermitido(movimiento(ubicacionBella), ubicaciones, contexto("GOYA")), false);
  assert.equal(movimientoPermitido(movimiento(), ubicaciones, contexto("GOYA")), false);
});

test("P1 / vínculos ambiguos: no se elige arbitrariamente una de varias ubicaciones", () => {
  assert.equal(sucursalRealDeUbicacion({ SUCURSAL_CORE: [goya, bella] }), null);
  assert.equal(movimientoPermitido({ "UBICACIÓN ORIGEN": [ubicacionGoya, ubicacionBella] }, ubicaciones, contexto("GOYA")), false);
  assert.equal(lotePermitido({ PRODUCTOS: [productoFrioteka], "UBICACIÓN": [ubicacionGoya, ubicacionBella] }, productos, ubicaciones, contexto("GOYA")), false);
  assert.equal(lotePermitido({ PRODUCTOS: [productoFrioteka, productoAjeno], "UBICACIÓN": [ubicacionGoya] }, productos, ubicaciones, contexto("GOYA")), false);
});

test("P1 / permisos: no consulta sucursales con usuario o empresa inactivos", () => {
  const usuarioInactivo: ContextoCore = { ...contexto("GOYA"), activo: false };
  assert.equal(sucursalSolicitada(usuarioInactivo, "GOYA"), null);
  assert.equal(ubicacionPermitida(ubicaciones.get(ubicacionGoya)!.fields, usuarioInactivo), false);
  const empresaInactiva: ContextoCore = {
    ...contexto("GOYA"), empresa: { ...contexto("GOYA").empresa, activa: false },
  };
  assert.equal(sucursalSolicitada(empresaInactiva, "GOYA"), null);
  assert.equal(ubicacionPermitida(ubicaciones.get(ubicacionGoya)!.fields, empresaInactiva), false);
});
