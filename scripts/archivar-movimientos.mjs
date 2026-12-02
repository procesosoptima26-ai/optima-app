#!/usr/bin/env node
/**
 * OPTIMA - archivar movimientos de Airtable en Neon (copia de seguridad).
 *
 * Para qué sirve: guardar la historia de movimientos ANTES de borrarlos de Airtable (tope de registros).
 * Qué hace: lee los movimientos de Airtable (solo lectura) y los agrega a Neon. Nunca borra nada,
 * ni en Airtable ni en Neon. Se puede correr las veces que haga falta: no duplica (actualiza).
 *
 * Uso (desde la carpeta del proyecto, en Ubuntu):
 *   node scripts/archivar-movimientos.mjs                  -> SIMULA: cuenta y muestra un resumen, no guarda nada
 *   node scripts/archivar-movimientos.mjs --confirmar      -> guarda en Neon y verifica
 *   Opcional: --desde=2026-12-01 (solo movimientos creados desde esa fecha, hora de Argentina)
 *
 * Variables (se leen de .env.local y del entorno; nunca se imprimen):
 *   AIRTABLE_TOKEN, AIRTABLE_MOVIMIENTOS_BASE_ID, AIRTABLE_MOVIMIENTOS_TABLE_NAME,
 *   AIRTABLE_MOVIMIENTOS_PRODUCTOS_TABLE_NAME, AIRTABLE_UBICACIONES_TABLE_NAME
 *   OPTIMA_ARCHIVO_PG_URL        (dirección de Neon del rol optima_prod_archivo; solo para --confirmar)
 *   OPTIMA_ARCHIVO_EMPRESA_ID    (ID estable de la empresa, p. ej. emp_xxxxxxxxxxxx)
 */
import dotenv from "dotenv";
import { createRequire } from "node:module";
import {
  armarFilaArchivo, enTandas, sqlGuardarTanda, valoresDeFila,
} from "./archivo-movimientos-nucleo.mjs";

dotenv.config({ path: ".env.local", quiet: true });

const args = process.argv.slice(2);
const CONFIRMAR = args.includes("--confirmar");
const desdeArg = args.find((a) => a.startsWith("--desde="))?.slice(8);
if (desdeArg && !/^\d{4}-\d{2}-\d{2}$/.test(desdeArg)) fallar("--desde debe ser AAAA-MM-DD");

function fallar(mensaje) {
  console.error(`ERROR: ${mensaje}`);
  process.exit(1);
}
function variable(nombre) {
  const v = process.env[nombre];
  if (!v || !v.trim()) fallar(`Falta la variable ${nombre}`);
  return v.trim();
}

const token = variable("AIRTABLE_TOKEN");
const baseId = variable("AIRTABLE_MOVIMIENTOS_BASE_ID");
const tablaMovs = variable("AIRTABLE_MOVIMIENTOS_TABLE_NAME");
const tablaProds = variable("AIRTABLE_MOVIMIENTOS_PRODUCTOS_TABLE_NAME");
const tablaUbic = variable("AIRTABLE_UBICACIONES_TABLE_NAME");
const empresaId = variable("OPTIMA_ARCHIVO_EMPRESA_ID");
if (!/^emp_[a-z0-9]{12}$/.test(empresaId)) fallar("OPTIMA_ARCHIVO_EMPRESA_ID no tiene el formato emp_ + 12 letras/números");

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

/** Lee una tabla completa de Airtable por páginas (solo lectura), respetando el límite de pedidos. */
async function leerTabla(tabla, campos, formula) {
  const registros = [];
  let offset;
  do {
    const url = new URL(`https://api.airtable.com/v0/${baseId}/${encodeURIComponent(tabla)}`);
    url.searchParams.set("pageSize", "100");
    for (const c of campos) url.searchParams.append("fields[]", c);
    if (formula) url.searchParams.set("filterByFormula", formula);
    if (offset) url.searchParams.set("offset", offset);
    let respuesta;
    for (let intento = 1; intento <= 4; intento += 1) {
      respuesta = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      if (respuesta.status !== 429 && respuesta.status < 500) break;
      await esperar(1000 * intento);
    }
    if (!respuesta.ok) fallar(`Airtable respondió ${respuesta.status} al leer ${tabla}`);
    const datos = await respuesta.json();
    registros.push(...(datos.records ?? []));
    offset = datos.offset;
    await esperar(220); // máx. ~4 pedidos por segundo (el límite de Airtable es 5)
  } while (offset);
  return registros;
}

console.log("1/4 Leyendo productos y ubicaciones de Airtable (solo lectura)...");
const productosAT = await leerTabla(tablaProds, ["CÓDIGO", "NOMBRE MASTER"]);
const ubicacionesAT = await leerTabla(tablaUbic, ["NOMBRE"]);
const productos = new Map(productosAT.map((r) => [r.id, {
  codigo: r.fields["CÓDIGO"] !== undefined ? String(r.fields["CÓDIGO"]) : "",
  nombre: typeof r.fields["NOMBRE MASTER"] === "string" ? r.fields["NOMBRE MASTER"] : "",
}]));
const ubicaciones = new Map(ubicacionesAT.map((r) => [r.id, typeof r.fields.NOMBRE === "string" ? r.fields.NOMBRE : ""]));
console.log(`   productos: ${productos.size} · ubicaciones: ${ubicaciones.size}`);

console.log("2/4 Leyendo movimientos de Airtable (solo lectura)...");
const CAMPOS = ["ID", "PRODUCTO", "NOMBRE_MÁSTER", "TIPO_MOVIMIENTO", "MOTIVO", "CANTIDAD", "UBICACIÓN ORIGEN",
  "UBICACIÓN DESTINO", "RESPONSABLE", "ERROR_MOTOR", "FECHA_HORA", "VENCIMIENTO", "OBSERVACIONES", "PROCESADO", "FECHA_PROCESADO"];
// La fecha se compara en hora de Argentina (UTC-3): el día empieza a las 03:00 UTC.
const formula = desdeArg ? `IS_AFTER({FECHA_HORA},"${new Date(Date.parse(`${desdeArg}T03:00:00Z`) - 1000).toISOString()}")` : undefined;
const movimientos = await leerTabla(tablaMovs, CAMPOS, formula);
console.log(`   movimientos leídos: ${movimientos.length}${desdeArg ? ` (desde ${desdeArg})` : ""}`);

console.log("3/4 Preparando filas...");
const filas = [];
const rechazados = new Map();
for (const r of movimientos) {
  const res = armarFilaArchivo(r, empresaId, { productos, ubicaciones });
  if (res.ok) filas.push(res.fila);
  else rechazados.set(res.motivo, (rechazados.get(res.motivo) ?? 0) + 1);
}
const fechas = filas.map((f) => f.fecha_hora).sort();
console.log(`   filas listas: ${filas.length} · rechazadas: ${movimientos.length - filas.length}`);
for (const [motivo, n] of rechazados) console.log(`     - ${motivo}: ${n}`);
if (filas.length) console.log(`   desde ${fechas[0]} hasta ${fechas.at(-1)}`);
const porMotivo = new Map();
for (const f of filas) porMotivo.set(f.motivo ?? "(sin motivo)", (porMotivo.get(f.motivo ?? "(sin motivo)") ?? 0) + 1);
console.log("   por motivo:", [...porMotivo].map(([m, n]) => `${m} ${n}`).join(" · "));
const sinProducto = filas.filter((f) => !f.producto_codigo).length;
if (sinProducto) console.log(`   AVISO: ${sinProducto} movimientos sin código de producto (se copian igual, con el nombre si lo tienen)`);

if (!CONFIRMAR) {
  console.log("\nSIMULACIÓN: no se guardó nada. Para guardar en Neon, repetí con --confirmar.");
  process.exit(0);
}

console.log("4/4 Guardando en Neon...");
const dsn = variable("OPTIMA_ARCHIVO_PG_URL");
const { Client } = createRequire(import.meta.url)("pg");
const cliente = new Client({ connectionString: dsn, application_name: "optima_archivo_movimientos", statement_timeout: 60000 });
await cliente.connect();
try {
  const control = await cliente.query(
    `SELECT current_user AS u, r.rolsuper, r.rolbypassrls,
            has_table_privilege(current_user,'optima_operativo.movimientos_archivo','DELETE') AS borra
       FROM pg_roles r WHERE r.rolname = current_user`);
  const c = control.rows[0];
  if (!c || c.u !== "optima_prod_archivo" || c.rolsuper || c.rolbypassrls || c.borra) {
    fallar("La conexión no es del rol optima_prod_archivo con permisos mínimos. No se guardó nada.");
  }
  await cliente.query("BEGIN");
  await cliente.query("SELECT set_config('optima.empresa_id', $1, true)", [empresaId]);
  let guardadas = 0;
  for (const tanda of enTandas(filas, 400)) {
    await cliente.query(sqlGuardarTanda(tanda.length), tanda.flatMap(valoresDeFila));
    guardadas += tanda.length;
    process.stdout.write(`\r   guardadas: ${guardadas}/${filas.length}`);
  }
  await cliente.query("COMMIT");
  console.log("");
  // Verificación: cuántas de las filas del rango están ahora en Neon.
  const desde = fechas[0];
  const hasta = fechas.at(-1);
  await cliente.query("BEGIN");
  await cliente.query("SELECT set_config('optima.empresa_id', $1, true)", [empresaId]);
  const total = await cliente.query(
    "SELECT count(*)::int AS n FROM optima_operativo.movimientos_archivo WHERE empresa_id=$1 AND fecha_hora BETWEEN $2 AND $3",
    [empresaId, desde, hasta]);
  await cliente.query("COMMIT");
  const enNeon = total.rows[0].n;
  console.log(`   VERIFICACIÓN: en Neon hay ${enNeon} filas en ese rango; desde Airtable se prepararon ${filas.length}.`);
  if (enNeon < filas.length) fallar("Neon tiene menos filas que las preparadas: NO borres nada de Airtable.");
  console.log("\nLISTO: la copia está guardada. Recién ahora se puede limpiar Airtable (solo lo que ya figura acá).");
} catch (error) {
  try { await cliente.query("ROLLBACK"); } catch { /* sin transacción abierta */ }
  console.error("ERROR al guardar en Neon:", error instanceof Error ? error.message : "desconocido");
  process.exitCode = 1;
} finally {
  await cliente.end();
}
