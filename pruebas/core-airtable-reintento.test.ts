import { test } from "node:test";
import assert from "node:assert/strict";
import { pedirConReintento } from "../core/airtable.js";

const URL_PRUEBA = new URL("https://api.airtable.com/v0/appX/tblY/recZ");

function conFetch(respuestas: Array<Response | Error>) {
  const anterior = globalThis.fetch;
  let llamadas = 0;
  globalThis.fetch = async () => {
    const r = respuestas[Math.min(llamadas, respuestas.length - 1)];
    llamadas += 1;
    if (r instanceof Error) throw r;
    return r;
  };
  return { llamadas: () => llamadas, restaurar: () => { globalThis.fetch = anterior; } };
}

test("reintenta una vez si Airtable responde 500 y devuelve la segunda respuesta", async () => {
  const f = conFetch([new Response("{}", { status: 500 }), new Response("{}", { status: 200 })]);
  try {
    const r = await pedirConReintento(URL_PRUEBA, {}, 1);
    assert.equal(r.status, 200);
    assert.equal(f.llamadas(), 2);
  } finally { f.restaurar(); }
});

test("reintenta una vez si se corta la red", async () => {
  const f = conFetch([new Error("ECONNRESET"), new Response("{}", { status: 200 })]);
  try {
    const r = await pedirConReintento(URL_PRUEBA, {}, 1);
    assert.equal(r.status, 200);
    assert.equal(f.llamadas(), 2);
  } finally { f.restaurar(); }
});

test("si falla las dos veces, devuelve el error de la segunda sin insistir más", async () => {
  const f = conFetch([new Response("{}", { status: 503 }), new Response("{}", { status: 502 })]);
  try {
    const r = await pedirConReintento(URL_PRUEBA, {}, 1);
    assert.equal(r.status, 502);
    assert.equal(f.llamadas(), 2);
  } finally { f.restaurar(); }
});

test("no reintenta si la respuesta es correcta o es un 404/403 (no son errores momentáneos)", async () => {
  for (const status of [200, 403, 404]) {
    const f = conFetch([new Response("{}", { status })]);
    try {
      const r = await pedirConReintento(URL_PRUEBA, {}, 1);
      assert.equal(r.status, status);
      assert.equal(f.llamadas(), 1);
    } finally { f.restaurar(); }
  }
});
