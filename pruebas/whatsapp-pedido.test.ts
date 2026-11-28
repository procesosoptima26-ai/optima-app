import assert from "node:assert/strict";
import test from "node:test";
import {
  agruparPedido, enlaceWhatsApp, mensajesPedidoWhatsApp, numeroWhatsApp,
  type ItemCompra,
} from "../src/modules/movimientos/compras.js";
import { telefonosDeProveedores } from "../lib/proveedores-por-completar.js";

function item(o: Partial<ItemCompra>): ItemCompra {
  return {
    productoId: "r", codigo: "1", nombre: "Prod", categoria: null, proveedores: ["Alfa"], stock: 0, ventaDiaria: 1,
    diasAlcanza: 0, diasSinVender: 0, grupo: "GENERAL", grupoNombre: "General", coberturaDias: 15, factorTemporada: 1,
    multiplo: 6, formatoCompra: "PACK", paso: 6, necesidadReal: 12, unidadesVendidas: 30, stockVendible: 0, vencidas: 0,
    porVencer: 0, primerVencimiento: null, ventaMuyLenta: false, pocasUnidades: false, objetivo: 15, sugerido: 12,
    avisos: [], ...o,
  };
}

test("numeroWhatsApp: teléfonos argentinos tal como están cargados hoy", () => {
  assert.equal(numeroWhatsApp("3777-592840"), "5493777592840");
  assert.equal(numeroWhatsApp("(379) 482-9140"), "5493794829140");
  assert.equal(numeroWhatsApp("03777-451185"), "5493777451185");
  assert.equal(numeroWhatsApp("3794-932698/3794-623232"), "5493794932698");
  assert.equal(numeroWhatsApp("(011)1562859809"), "5491162859809");
  assert.equal(numeroWhatsApp("11-34281238"), "5491134281238");
  assert.equal(numeroWhatsApp("+54 9 379 482-9140"), "5493794829140");
});

test("numeroWhatsApp: devuelve null si no se puede armar", () => {
  assert.equal(numeroWhatsApp(""), null);
  assert.equal(numeroWhatsApp(undefined), null);
  assert.equal(numeroWhatsApp("-"), null);
  assert.equal(numeroWhatsApp("123"), null);
});

test("mensajesPedidoWhatsApp: un solo mensaje con cajas y gracias", () => {
  const g = agruparPedido([
    item({ nombre: "Queso Cremón", sugerido: 12, multiplo: 6 }),
    item({ productoId: "b", nombre: "Yerba", sugerido: 5, multiplo: 1, formatoCompra: "UNIDAD" }),
  ])[0];
  const m = mensajesPedidoWhatsApp(g, "Bella Vista");
  assert.equal(m.length, 1);
  assert.match(m[0], /^Hola! Te paso el pedido para Bella Vista:/);
  assert.ok(m[0].includes("• Queso Cremón: 12 u. (2 cajas de 6)"));
  assert.ok(m[0].includes("• Yerba: 5 u."));
  assert.ok(m[0].endsWith("¡Gracias!"));
});

test("mensajesPedidoWhatsApp: una lista larga se parte en varios mensajes sin perder productos", () => {
  const items = Array.from({ length: 80 }, (_, k) => item({ productoId: `p${k}`, nombre: `Producto número ${k} con nombre largo`, sugerido: 6 }));
  const g = agruparPedido(items)[0];
  const m = mensajesPedidoWhatsApp(g, "Goya", 600);
  assert.ok(m.length > 1);
  assert.ok(m.every((t) => t.length < 800));
  assert.match(m[1], /parte 2 de /);
  assert.equal(m.join("\n").split("• ").length - 1, 80);
  assert.ok(!m[0].includes("¡Gracias!"));
  assert.ok(m[m.length - 1].endsWith("¡Gracias!"));
});

test("enlaceWhatsApp: con y sin número, y el texto va codificado", () => {
  assert.equal(enlaceWhatsApp("5493777592840", "Hola & chau\n1"), "https://wa.me/5493777592840?text=Hola%20%26%20chau%0A1");
  assert.equal(enlaceWhatsApp(null, "Hola"), "https://wa.me/?text=Hola");
});

test("telefonosDeProveedores: solo de la empresa, solo los pedidos y sin guiones", () => {
  const F = "recMCEWAk9ActnnPn", O = "recYAEJxxq1eBuVjo";
  const fichas = [
    { id: "r1", fields: { "NOMBRE FANTASÍA": "Alfa", "TELÉFONO": "3777-592840", EMPRESA: [F] } },
    { id: "r2", fields: { "NOMBRE FANTASÍA": "Beta", "TELÉFONO": "-", EMPRESA: [F] } },
    { id: "r3", fields: { "NOMBRE FANTASÍA": "Gamma", "TELÉFONO": "3777-111111", EMPRESA: [O] } },
    { id: "r4", fields: { "NOMBRE FANTASÍA": "Delta", "TELÉFONO": "3777-222222", EMPRESA: [F] } },
  ];
  assert.deepEqual(telefonosDeProveedores(fichas, F), { Alfa: "3777-592840", Delta: "3777-222222" });
  assert.deepEqual(telefonosDeProveedores(fichas, F, new Set(["Alfa", "Beta"])), { Alfa: "3777-592840" });
});
