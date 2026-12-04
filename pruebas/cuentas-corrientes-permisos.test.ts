/** Cuentas Corrientes (Mapa Maestro, Bloque 4): permisos propios y capacidad de lectura de la etapa 1. */
import test from "node:test";
import assert from "node:assert/strict";
import { autorizarCapacidadOperativa } from "../core/autorizacion-comercial-operativa-12c19.js";
import { CAPACIDADES_OPERATIVAS_12C19 } from "../core/capacidades-implementadas-12c19.js";
import { leerPermisosAsignados } from "../core/permisos-airtable.js";
import { MODULO_DEL_PERMISO, PERMISOS, type ContextoCore, type Permiso } from "../core/seguridad.js";

const E = "rec" + "E".repeat(14);
const U = "rec" + "U".repeat(14);
const S = "rec" + "S".repeat(14);
const EK = "emp_" + "e".repeat(12);
const AHORA = "2026-12-04T12:00:00.000Z";
const CAP = "cuentas_corrientes.cuentas.consultar";
const contratoCC = [{ modalidad: "MODULO_PRINCIPAL", modulo: "CUENTAS_CORRIENTES", nivel: "ESENCIAL" }] as const;
const ctx = (): ContextoCore => ({
  usuarioId: U, activo: true,
  empresa: { id: E, clave: "TEST", activa: true, idEstable: EK },
  sucursalesAutorizadas: [{ id: S, nombre: "PRUEBA", activa: true, empresaId: E }],
  modulosEmpresa: ["CUENTAS_CORRIENTES"], modulosUsuario: ["CUENTAS_CORRIENTES"],
  permisos: ["cuentasCorrientes.ver"] as Permiso[],
});
function deps(opts: { servicios?: unknown; permisos?: string[]; ciclo?: Record<string, unknown> } = {}) {
  return {
    async consultarContrato() { return { ok: true as const, contrato: { empresaId: EK, idContrato: "OPT-T", idVersion: "VER-T00001", numero: 1, servicios: opts.servicios ?? contratoCC } } as any; },
    async consultarAsignaciones() { return { ok: true as const, usuarioId: U, empresaId: E,
      permisosAsignadosUsuario: opts.permisos ?? ["cuentasCorrientes.ver"], submodulosHabilitadosUsuario: [] } as any; },
    async consultarCicloVida() { return { ok: true as const, hechos: { periodoHasta: "2027-01-01T00:00:00.000Z", suspendidoDesde: null, canceladoDesde: null, ...opts.ciclo }, revision: 1 }; },
    ahoraIso: () => AHORA,
  };
}
const pedir = (permiso: Permiso, modulo: "CUENTAS_CORRIENTES" | "ADMINISTRACION" = "CUENTAS_CORRIENTES") =>
  ({ contexto: ctx(), capacidad: CAP, modulo, permiso, recurso: { empresaId: E, sucursalId: S } });

test("CC: los 5 permisos existen y pertenecen al módulo CUENTAS_CORRIENTES", () => {
  for (const p of ["cuentasCorrientes.ver", "cuentasCorrientes.cargar", "cuentasCorrientes.anular",
    "cuentasCorrientes.verSocios", "cuentasCorrientes.exportar"] as const) {
    assert.ok(PERMISOS.includes(p), p);
    assert.equal(MODULO_DEL_PERMISO[p], "CUENTAS_CORRIENTES", p);
  }
});

test("CC: el campo de Airtable se traduce a permisos (con espacio o guion bajo)", () => {
  assert.deepEqual(leerPermisosAsignados({ PERMISOS_CUENTAS_CORRIENTES: ["VER", "VER SOCIOS"] })?.sort(),
    ["cuentasCorrientes.ver", "cuentasCorrientes.verSocios"]);
  assert.deepEqual(leerPermisosAsignados({ PERMISOS_CUENTAS_CORRIENTES: ["EXPORTAR", "VER_SOCIOS"] })?.sort(),
    ["cuentasCorrientes.exportar", "cuentasCorrientes.verSocios"]);
});

test("CC: campo vacío o ausente = sin permisos; opción desconocida = no se concede nada", () => {
  assert.deepEqual(leerPermisosAsignados({ PERMISOS_CUENTAS_CORRIENTES: [] }), []);
  assert.deepEqual(leerPermisosAsignados({}), []);
  assert.equal(leerPermisosAsignados({ PERMISOS_CUENTAS_CORRIENTES: ["VER", "TODO"] }), null);
  assert.equal(leerPermisosAsignados({ PERMISOS_CUENTAS_CORRIENTES: "VER" }), null);
});

test("CC: la capacidad de consulta está publicada a nivel módulo con el permiso ver", () => {
  const d = CAPACIDADES_OPERATIVAS_12C19.find((c) => c.id === CAP);
  assert.ok(d);
  assert.equal(d.modulo, "CUENTAS_CORRIENTES");
  assert.equal(d.permiso, "cuentasCorrientes.ver");
  assert.equal(d.submodulo, null);
});

test("CC: con módulo contratado, ciclo activo y permiso real, se permite consultar", async () => {
  assert.equal(await autorizarCapacidadOperativa(pedir("cuentasCorrientes.ver"), deps()), true);
});

test("CC: en suspensión (solo lectura) la consulta sigue permitida; empresa cerrada deniega", async () => {
  assert.equal(await autorizarCapacidadOperativa(pedir("cuentasCorrientes.ver"),
    deps({ ciclo: { suspendidoDesde: "2026-12-01T00:00:00.000Z" } })), true);
  assert.equal(await autorizarCapacidadOperativa(pedir("cuentasCorrientes.ver"),
    deps({ ciclo: { periodoHasta: "2026-01-01T00:00:00.000Z" } })), false);
});

test("CC: sin el módulo en el contrato o sin el permiso del usuario, deniega", async () => {
  const soloAdmin = [{ modalidad: "MODULO_PRINCIPAL", modulo: "ADMINISTRACION", nivel: "ESENCIAL" }];
  assert.equal(await autorizarCapacidadOperativa(pedir("cuentasCorrientes.ver"), deps({ servicios: soloAdmin })), false);
  assert.equal(await autorizarCapacidadOperativa(pedir("cuentasCorrientes.ver"), deps({ permisos: ["administracion.ver"] })), false);
});

test("CC: la capacidad de consulta no sirve para cargar ni para otro módulo", async () => {
  assert.equal(await autorizarCapacidadOperativa(pedir("cuentasCorrientes.cargar"), deps({ permisos: ["cuentasCorrientes.cargar"] })), false);
  assert.equal(await autorizarCapacidadOperativa(pedir("administracion.ver", "ADMINISTRACION"), deps({ permisos: ["administracion.ver"] })), false);
});
