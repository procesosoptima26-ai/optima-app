import assert from "node:assert/strict";
import { test } from "node:test";
import { armarListaPorCompletar, datosFaltantes } from "../lib/proveedores-por-completar.js";

const FRIOTEKA = "recMCEWAk9ActnnPn";
const OTRA = "recYAEJxxq1eBuVjo";

const completo = {
  "NOMBRE FANTASÍA": "ARCOR", "RAZÓN SOCIAL": "Distarc S.R.L.", CUIT: "30-66984784-6",
  "CONDICIÓN I.V.A.": "Responsable Inscripto", "TELÉFONO": "3777-592840", EMPRESA: [FRIOTEKA],
};

test("un proveedor con los 4 datos esenciales no figura en la lista", () => {
  assert.deepEqual(datosFaltantes(completo), []);
  assert.deepEqual(armarListaPorCompletar([{ id: "rec00000000000001", fields: completo }], FRIOTEKA), []);
});

test("detecta qué datos faltan, también si vienen vacíos o con solo espacios", () => {
  const parcial = { ...completo, CUIT: "   ", "TELÉFONO": undefined };
  assert.deepEqual(datosFaltantes(parcial), ["CUIT", "Teléfono"]);
});

test("el que solo tiene el nombre queda marcado y va primero", () => {
  const fichas = [
    { id: "rec00000000000001", fields: { ...completo, "NOMBRE FANTASÍA": "Falta CUIT", CUIT: "" } },
    { id: "rec00000000000002", fields: { "NOMBRE FANTASÍA": "Solo nombre", EMPRESA: [FRIOTEKA] } },
    { id: "rec00000000000003", fields: { ...completo, "NOMBRE FANTASÍA": "Falta 2", CUIT: "", "TELÉFONO": "" } },
  ];
  const lista = armarListaPorCompletar(fichas, FRIOTEKA, (id) => `https://enlace/${id}`);
  assert.deepEqual(lista.map((p) => p.nombre), ["Solo nombre", "Falta 2", "Falta CUIT"]);
  assert.equal(lista[0].soloNombre, true);
  assert.equal(lista[1].soloNombre, false);
  assert.equal(lista[0].enlace, "https://enlace/rec00000000000002");
  assert.equal(lista[0].faltantes.length, 4);
});

test("nunca muestra proveedores de otra empresa ni sin empresa", () => {
  const fichas = [
    { id: "rec00000000000001", fields: { "NOMBRE FANTASÍA": "De otra empresa", EMPRESA: [OTRA] } },
    { id: "rec00000000000002", fields: { "NOMBRE FANTASÍA": "Sin empresa" } },
    { id: "rec00000000000003", fields: { "NOMBRE FANTASÍA": "De Frioteka", EMPRESA: [FRIOTEKA] } },
  ];
  assert.deepEqual(armarListaPorCompletar(fichas, FRIOTEKA).map((p) => p.nombre), ["De Frioteka"]);
});

test("ignora fichas sin nombre y tolera valores de selección con formato de Airtable", () => {
  const fichas = [
    { id: "rec00000000000001", fields: { EMPRESA: [FRIOTEKA] } },
    { id: "rec00000000000002", fields: { ...completo, "CONDICIÓN I.V.A.": { name: "Monotributista" } } },
  ];
  assert.deepEqual(armarListaPorCompletar(fichas, FRIOTEKA), []);
});
