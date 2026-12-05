/** Cuentas Corrientes — "Resumen de cuenta" para enviar al cliente o proveedor.
 * Se arma en el navegador con los datos de la ficha y se abre la ventana de impresión
 * ("Guardar como PDF"). No usa librerías externas.
 * Reglas:
 *  - Solo se incluyen observaciones marcadas "visible para el cliente".
 *    Las internas y las notas importadas NUNCA salen en el resumen.
 *  - El saldo se escribe desde el lado de quien lo recibe:
 *    positivo = "Saldo a su cargo"; negativo = "Saldo a su favor".
 *  - Todo texto se escapa (nombres y observaciones no pueden inyectar HTML).
 */
import { dinero, fechaCorta, TIPOS_CC, type FichaCC, type MovimientoCC } from "./cuentas-corrientes.api.js";

export type DatosResumen = {
  empresa: string; cuenta: string; cuit: string | null; desde: string; hasta: string; emitido: string;
  saldoAnterior: number; saldoFinal: number;
  movimientos: Array<{ fecha: string; detalle: string; debe: number; haber: number; saldo: number; notas: string[] }>;
  pendientes: Array<{ fecha: string; detalle: string; importe: number; pendiente: number }>;
};

const etiqueta = (m: MovimientoCC) => `${TIPOS_CC[m.tipo] ?? m.tipo}${m.numero ? ` ${m.numero}` : ""}`;

/** Fecha local de hoy en formato AAAA-MM-DD. */
export function hoyISO(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
/** Primer día del mes, tres meses atrás (período por defecto). */
export function desdePorDefecto(d = new Date()): string {
  return hoyISO(new Date(d.getFullYear(), d.getMonth() - 2, 1));
}

/** Arma los datos del resumen para el período [desde, hasta] (fechas AAAA-MM-DD, inclusive). */
export function armarResumen(ficha: FichaCC, empresa: string, desde: string, hasta: string, emitido = hoyISO()): DatosResumen {
  // La ficha viene ordenada por fecha con el saldo acumulado ya calculado.
  const anteriores = ficha.movimientos.filter((m) => m.fecha < desde);
  const delPeriodo = ficha.movimientos.filter((m) => m.fecha >= desde && m.fecha <= hasta);
  const hastaFin = ficha.movimientos.filter((m) => m.fecha <= hasta);
  const saldoAnterior = anteriores.length ? anteriores[anteriores.length - 1].saldo : 0;
  const saldoFinal = hastaFin.length ? hastaFin[hastaFin.length - 1].saldo : 0;
  return {
    empresa, cuenta: ficha.cuenta.nombre, cuit: ficha.cuenta.cuit, desde, hasta, emitido,
    saldoAnterior, saldoFinal,
    movimientos: delPeriodo.map((m) => ({
      fecha: m.fecha, detalle: etiqueta(m) + (m.medios ? ` (${m.medios})` : ""), debe: m.debe, haber: m.haber, saldo: m.saldo,
      notas: (m.observaciones ?? []).filter((o) => o.visibleCliente === true).map((o) => o.texto),
    })),
    // Pendientes a la fecha "hasta": deudas del período o anteriores que siguen abiertas.
    pendientes: hastaFin
      .filter((m) => m.clase === "documento" && m.tipo !== "nota_credito" && m.pendiente > 0)
      .map((m) => ({ fecha: m.fecha, detalle: etiqueta(m), importe: m.importe, pendiente: m.pendiente })),
  };
}

export function escapar(t: string): string {
  return t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
const leyenda = (s: number) => (s > 0 ? "Saldo a su cargo" : s < 0 ? "Saldo a su favor" : "Saldo");

/** Documento HTML completo, listo para imprimir o guardar como PDF (A4). */
export function htmlResumen(d: DatosResumen): string {
  const e = escapar;
  const filas = d.movimientos.map((m) => `
      <tr>
        <td class="fecha">${e(fechaCorta(m.fecha))}</td>
        <td>${e(m.detalle)}${m.notas.map((n) => `<div class="nota">${e(n)}</div>`).join("")}</td>
        <td class="num">${m.debe ? e(dinero(m.debe)) : ""}</td>
        <td class="num">${m.haber ? e(dinero(m.haber)) : ""}</td>
        <td class="num">${e(dinero(m.saldo))}</td>
      </tr>`).join("");
  const pend = d.pendientes.map((p) => `
      <tr><td class="fecha">${e(fechaCorta(p.fecha))}</td><td>${e(p.detalle)}</td>
        <td class="num">${e(dinero(p.importe))}</td><td class="num">${e(dinero(p.pendiente))}</td></tr>`).join("");
  return `<!DOCTYPE html>
<html lang="es"><head><meta charset="utf-8">
<title>Resumen de cuenta - ${e(d.cuenta)} - ${e(fechaCorta(d.hasta))}</title>
<style>
  @page { size: A4; margin: 16mm 14mm; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: Arial, Helvetica, sans-serif; font-size: 11.5pt; color: #0f172a; }
  header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #083f88; padding-bottom: 10px; }
  h1 { margin: 0; font-size: 18pt; color: #083f88; }
  .empresa { font-size: 13pt; font-weight: bold; }
  .meta { text-align: right; font-size: 10pt; color: #475569; line-height: 1.5; }
  .cuenta { margin: 14px 0 10px; font-size: 12pt; }
  .cuenta strong { font-size: 14pt; }
  .saldo { display: flex; justify-content: space-between; align-items: center; padding: 12px 14px; border: 1.5px solid #083f88; border-radius: 8px; margin: 10px 0 16px; }
  .saldo span { font-size: 11pt; font-weight: bold; text-transform: uppercase; color: #083f88; }
  .saldo strong { font-size: 17pt; }
  h2 { font-size: 12pt; color: #083f88; margin: 18px 0 6px; }
  table { width: 100%; border-collapse: collapse; }
  th { text-align: left; font-size: 9.5pt; text-transform: uppercase; color: #475569; border-bottom: 1.5px solid #94a3b8; padding: 5px 6px; }
  td { padding: 5px 6px; border-bottom: 1px solid #e2e8f0; vertical-align: top; font-size: 10.5pt; }
  tr { page-break-inside: avoid; }
  .num { text-align: right; white-space: nowrap; }
  th.num { text-align: right; }
  .fecha { white-space: nowrap; width: 1%; }
  .nota { margin-top: 3px; padding: 3px 6px; background: #f1f5f9; border-left: 3px solid #083f88; font-size: 9.5pt; white-space: pre-wrap; }
  .anterior td { font-style: italic; color: #475569; }
  .vacio { color: #64748b; font-style: italic; }
  footer { margin-top: 18px; font-size: 9pt; color: #64748b; }
</style></head>
<body>
  <header>
    <div><h1>Resumen de cuenta</h1><div class="empresa">${e(d.empresa)}</div></div>
    <div class="meta">Período: ${e(fechaCorta(d.desde))} al ${e(fechaCorta(d.hasta))}<br>Emitido: ${e(fechaCorta(d.emitido))}</div>
  </header>
  <div class="cuenta"><strong>${e(d.cuenta)}</strong>${d.cuit ? ` &nbsp;·&nbsp; CUIT ${e(d.cuit)}` : ""}</div>
  <div class="saldo"><span>${leyenda(d.saldoFinal)} al ${e(fechaCorta(d.hasta))}</span><strong>${e(dinero(Math.abs(d.saldoFinal)))}</strong></div>
  <h2>Comprobantes pendientes</h2>
  ${d.pendientes.length ? `<table><thead><tr><th>Fecha</th><th>Comprobante</th><th class="num">Importe</th><th class="num">Pendiente</th></tr></thead><tbody>${pend}</tbody></table>`
    : `<p class="vacio">No hay comprobantes pendientes.</p>`}
  <h2>Movimientos del período</h2>
  <table><thead><tr><th>Fecha</th><th>Detalle</th><th class="num">Debe</th><th class="num">Haber</th><th class="num">Saldo</th></tr></thead>
    <tbody>
      <tr class="anterior"><td class="fecha">${e(fechaCorta(d.desde))}</td><td>Saldo anterior</td><td></td><td></td><td class="num">${e(dinero(d.saldoAnterior))}</td></tr>
      ${filas || `<tr><td></td><td class="vacio">Sin movimientos en el período.</td><td></td><td></td><td></td></tr>`}
    </tbody></table>
  <footer>Debe: importes a su cargo (facturas, notas de débito). Haber: pagos y créditos a su favor.
    Saldo positivo: a su cargo; negativo: a su favor. Ante cualquier diferencia, comuníquese con nosotros.</footer>
</body></html>`;
}

/** Abre el resumen en una ventana nueva y muestra el diálogo de impresión ("Guardar como PDF"). */
export function abrirResumen(d: DatosResumen): boolean {
  const ventana = window.open("", "_blank");
  if (!ventana) return false;
  ventana.document.open();
  ventana.document.write(htmlResumen(d));
  ventana.document.close();
  ventana.focus();
  setTimeout(() => ventana.print(), 300);
  return true;
}
