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
import {
  dinero, fechaCorta, fechaHoraArgentina, numeroComprobante, numeroCompensacion, TIPOS_CC,
  type CompensacionDetalle, type FichaCC, type MovimientoCC, type PagoDetalle,
} from "./cuentas-corrientes.api.js";

export type DatosResumen = {
  empresa: string; cuenta: string; cuit: string | null; desde: string; hasta: string; emitido: string;
  saldoAnterior: number; saldoFinal: number;
  movimientos: Array<{ fecha: string; detalle: string; debe: number; haber: number; saldo: number; notas: string[] }>;
  pendientes: Array<{ fecha: string; detalle: string; importe: number; pendiente: number; dias: number;
    vencimiento?: string | null; vencida?: boolean }>;
};

/** Días entre dos fechas AAAA-MM-DD (antigüedad de un pendiente a la fecha de corte). */
export function diasEntre(desde: string, hasta: string): number {
  return Math.max(0, Math.round((Date.parse(`${hasta}T00:00:00Z`) - Date.parse(`${desde}T00:00:00Z`)) / 86_400_000));
}
/** Desde para "últimos N meses" hasta la fecha dada (el mismo día, N meses antes). */
export function desdeMeses(meses: number, hasta: string): string {
  const [a, m, d] = hasta.split("-").map(Number);
  const f = new Date(Date.UTC(a, m - 1 - meses, 1));
  const ultimo = new Date(Date.UTC(f.getUTCFullYear(), f.getUTCMonth() + 1, 0)).getUTCDate();
  f.setUTCDate(Math.min(d, ultimo));
  return f.toISOString().slice(0, 10);
}

const etiqueta = (m: MovimientoCC) => {
  if (m.compensacion) return `Compensación ${numeroCompensacion(m.compensacion.numero)}`;
  const numero = m.clase === "pago" && !m.importado ? numeroComprobante(m.tipo, m.numero) : m.numero;
  return `${TIPOS_CC[m.tipo] ?? m.tipo}${numero ? ` ${numero}` : ""}`;
};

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
      .map((m) => ({ fecha: m.fecha, detalle: etiqueta(m), importe: m.importe, pendiente: m.pendiente, dias: diasEntre(m.fecha, hasta),
        vencimiento: m.vencimiento ?? null, vencida: !!m.vencimiento && m.vencimiento < hasta })),
  };
}

const ESTILOS = `
  tr.vencida td { color: #b91c1c; }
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
`;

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
  const conVto = d.pendientes.some((p) => p.vencimiento);
  const pend = d.pendientes.map((p) => `
      <tr${p.vencida ? ' class="vencida"' : ""}><td class="fecha">${e(fechaCorta(p.fecha))}</td><td>${e(p.detalle)}</td>
        ${conVto ? `<td class="fecha">${p.vencimiento ? e(fechaCorta(p.vencimiento)) + (p.vencida ? " (vencida)" : "") : ""}</td>` : ""}
        <td class="num">${e(dinero(p.importe))}</td><td class="num">${e(dinero(p.pendiente))}</td><td class="num">${p.dias}</td></tr>`).join("");
  return `<!DOCTYPE html>
<html lang="es"><head><meta charset="utf-8">
<title>Resumen de cuenta - ${e(d.cuenta)} - ${e(fechaCorta(d.hasta))}</title>
<style>${ESTILOS}</style></head>
<body>
  <header>
    <div><h1>Resumen de cuenta</h1><div class="empresa">${e(d.empresa)}</div></div>
    <div class="meta">Período: ${e(fechaCorta(d.desde))} al ${e(fechaCorta(d.hasta))}<br>Emitido: ${e(fechaCorta(d.emitido))}</div>
  </header>
  <div class="cuenta"><strong>${e(d.cuenta)}</strong>${d.cuit ? ` &nbsp;·&nbsp; CUIT ${e(d.cuit)}` : ""}</div>
  <div class="saldo"><span>${leyenda(d.saldoFinal)} al ${e(fechaCorta(d.hasta))}</span><strong>${e(dinero(Math.abs(d.saldoFinal)))}</strong></div>
  <h2>Comprobantes pendientes</h2>
  ${d.pendientes.length ? `<table><thead><tr><th>Fecha</th><th>Comprobante</th>${conVto ? "<th>Vence</th>" : ""}<th class="num">Importe</th><th class="num">Pendiente</th><th class="num">Días</th></tr></thead><tbody>${pend}</tbody></table>`
    : `<p class="vacio">No hay comprobantes pendientes.</p>`}
  <h2>Movimientos del período</h2>
  <table><thead><tr><th>Fecha</th><th>Detalle</th><th class="num">Debe</th><th class="num">Haber</th><th class="num">Saldo</th></tr></thead>
    <tbody>
      <tr class="anterior"><td class="fecha">${e(fechaCorta(d.desde))}</td><td>Saldo anterior</td><td></td><td></td><td class="num">${e(dinero(d.saldoAnterior))}</td></tr>
      ${filas || `<tr><td></td><td class="vacio">Sin movimientos en el período.</td><td></td><td></td><td></td></tr>`}
    </tbody></table>
  <footer>Debe: importes a su cargo (facturas, notas de débito). Haber: pagos y créditos a su favor.
    Saldo positivo: a su cargo; negativo: a su favor. Ante cualquier diferencia, comuníquese con nosotros.<br>Emitido por OPTIMA.</footer>
</body></html>`;
}

/** Abre el resumen en una ventana nueva y muestra el diálogo de impresión ("Guardar como PDF"). */
export function abrirResumen(d: DatosResumen): boolean {
  return abrirParaImprimir(htmlResumen(d));
}

const MEDIOS: Record<string, string> = { efectivo: "Efectivo", transferencia: "Transferencia", cheque: "Cheque", echeq: "Echeq",
  tarjeta: "Tarjeta", especie: "En especie", compensacion: "Compensación", no_registrado: "Medio no registrado" };

/** Recibo (cobro) u orden de pago (pago) en HTML imprimible. */
export function htmlRecibo(p: PagoDetalle, empresa: string, emitido = new Date().toISOString().slice(0, 10)): string {
  const e = escapar;
  const titulo = p.sentido === "pago" ? "Orden de pago" : "Recibo";
  const numero = p.importado ? (p.numero ? String(p.numero) : "") : numeroComprobante(p.sentido, p.numero);
  const medios = p.medios.map((m) => {
    const datos = [m.sucursal, m.referencia ? (m.medio === "transferencia" ? `Op. ${m.referencia}` : `Nº ${m.referencia}`) : null,
      m.detalle, m.fechaPago ? `Fecha de pago ${fechaCorta(m.fechaPago)}` : null].filter(Boolean).join(" · ");
    return `<tr><td>${e(MEDIOS[m.medio] ?? m.medio)}</td><td>${e(datos)}</td><td class="num">${e(dinero(m.importe))}</td></tr>`;
  }).join("");
  const vigentes = p.aplicaciones.filter((a) => a.vigente);
  const apls = vigentes.map((a) => `<tr><td class="fecha">${e(fechaCorta(a.fecha))}</td><td>${e(`${TIPOS_CC[a.tipo] ?? a.tipo}${a.numero ? ` ${a.numero}` : ""}`)}</td>
      <td class="num">${e(dinero(a.importe))}</td></tr>`).join("");
  const aplicado = vigentes.reduce((s, a) => s + a.importe, 0);
  const texto = p.sentido === "pago" ? "Entregamos a" : "Recibimos de";
  return `<!DOCTYPE html>
<html lang="es"><head><meta charset="utf-8">
<title>${e(titulo)} ${e(numero)} - ${e(p.cuenta)}</title>
<style>${ESTILOS}
  .anulado { position: fixed; top: 38%; left: 0; right: 0; text-align: center; font-size: 72pt; font-weight: bold; color: rgba(185, 28, 28, .18); transform: rotate(-20deg); }
  .motivo { margin: 10px 0; padding: 8px 10px; border: 1.5px solid #b91c1c; color: #b91c1c; border-radius: 8px; }
  .firma { margin-top: 48px; display: flex; justify-content: flex-end; }
  .firma div { width: 220px; border-top: 1px solid #0f172a; text-align: center; padding-top: 4px; font-size: 10pt; }
  .firmado { margin-top: 18px; display: flex; justify-content: flex-end; }
  .firmado > div { width: 300px; text-align: center; font-size: 9.5pt; }
  .firmado img { width: 300px; height: 100px; object-fit: contain; border-bottom: 1px solid #0f172a; }
  .firmado .datos { margin-top: 4px; line-height: 1.45; }
  .firmado .control { margin-top: 3px; font-family: "Courier New", monospace; font-size: 9pt; color: #334155; }
  .alerta { margin-top: 6px; color: #b91c1c; font-weight: bold; }
</style></head>
<body>
  ${p.estado === "anulado" ? `<div class="anulado">ANULADO</div>` : ""}
  <header>
    <div><h1>${e(titulo)}${numero ? ` ${e(numero)}` : ""}</h1><div class="empresa">${e(empresa)}</div></div>
    <div class="meta">Fecha: ${e(fechaCorta(p.fecha))}<br>Emitido: ${e(fechaCorta(emitido))}</div>
  </header>
  ${p.anulado ? `<div class="motivo">ANULADO el ${e(fechaCorta((p.anulado.en ?? "").slice(0, 10)))} por ${e(p.anulado.por ?? "")}. Motivo: ${e(p.anulado.motivo ?? "")}</div>` : ""}
  <div class="cuenta">${texto}: <strong>${e(p.cuenta)}</strong>${p.cuit ? ` &nbsp;·&nbsp; CUIT ${e(p.cuit)}` : ""}</div>
  <div class="saldo"><span>Total</span><strong>${e(dinero(p.total))}</strong></div>
  <h2>Medios</h2>
  <table><thead><tr><th>Medio</th><th>Datos</th><th class="num">Importe</th></tr></thead><tbody>${medios}</tbody></table>
  <h2>Comprobantes que cancela</h2>
  ${vigentes.length ? `<table><thead><tr><th>Fecha</th><th>Comprobante</th><th class="num">Importe aplicado</th></tr></thead><tbody>${apls}</tbody></table>`
    : `<p class="vacio">No se aplicó a comprobantes: queda como saldo a favor.</p>`}
  ${p.total - aplicado > 0 && vigentes.length ? `<p>Saldo a favor sin aplicar: <strong>${e(dinero(p.total - aplicado))}</strong></p>` : ""}
  <p>Saldo de la cuenta después de este ${p.sentido === "pago" ? "pago" : "cobro"}:
    <strong>${e(dinero(Math.abs(p.saldoResultante)))}</strong> ${p.saldoResultante > 0 ? "(a su cargo)" : p.saldoResultante < 0 ? "(a su favor)" : ""}</p>
  ${p.firma ? `<div class="firmado"><div>
      <img src="data:image/png;base64,${/^[A-Za-z0-9+/=]+$/.test(p.firma.imagen) ? p.firma.imagen : ""}" alt="Firma">
      <div class="datos"><strong>${e(p.firma.nombre)}</strong>${p.firma.dni ? ` · DNI ${e(p.firma.dni)}` : ""}<br>
        ${/^A distancia \(link de (.+)\)$/.test(p.firma.tomadaPor)
          ? `Firmado electrónicamente a distancia el ${e(fechaHoraArgentina(p.firma.tomadaEn))} (hora de Argentina), con link enviado por ${e(p.firma.tomadaPor.replace(/^A distancia \(link de (.+)\)$/, "$1"))}`
          : `Firmado electrónicamente el ${e(fechaHoraArgentina(p.firma.tomadaEn))} (hora de Argentina) ante ${e(p.firma.tomadaPor)}`}</div>
      <div class="control">Código de control ${e(p.firma.codigo)}</div>
      ${p.firma.verificada ? "" : `<div class="alerta">ATENCIÓN: la verificación falló. El recibo cambió después de firmado.</div>`}
    </div></div>` : `<div class="firma"><div>Firma y aclaración</div></div>`}
  <footer>Emitido por OPTIMA.</footer>
</body></html>`;
}

/** Imprime el recibo en una ventana ya abierta en el clic (evita el bloqueo de ventanas emergentes). */
export function abrirRecibo(p: PagoDetalle, empresa: string, ventana: Window | null = null): boolean {
  return abrirParaImprimir(htmlRecibo(p, empresa), ventana);
}

/** Comprobante de compensación: facturas de venta contra facturas de compra del mismo tercero. */
export function htmlCompensacion(k: CompensacionDetalle, empresa: string, emitido = new Date().toISOString().slice(0, 10)): string {
  const e = escapar;
  const numero = numeroCompensacion(k.numero);
  const filas = (l: CompensacionDetalle["ventas"]) => l.map((a) => `<tr><td class="fecha">${e(fechaCorta(a.fecha))}</td>
      <td>${e(`${TIPOS_CC[a.tipo] ?? a.tipo}${a.numero ? ` ${a.numero}` : ""}`)}</td><td class="num">${e(dinero(a.importe))}</td></tr>`).join("");
  const tabla = (l: CompensacionDetalle["ventas"]) => `<table><thead><tr><th>Fecha</th><th>Comprobante</th><th class="num">Importe compensado</th></tr></thead>
      <tbody>${filas(l)}</tbody><tfoot><tr><td></td><td><strong>Total</strong></td><td class="num"><strong>${e(dinero(l.reduce((s, a) => s + a.importe, 0)))}</strong></td></tr></tfoot></table>`;
  return `<!DOCTYPE html>
<html lang="es"><head><meta charset="utf-8">
<title>Compensación ${e(numero)} - ${e(k.nombre)}</title>
<style>${ESTILOS}
  .anulado { position: fixed; top: 38%; left: 0; right: 0; text-align: center; font-size: 72pt; font-weight: bold; color: rgba(185, 28, 28, .18); transform: rotate(-20deg); }
  .motivo { margin: 10px 0; padding: 8px 10px; border: 1.5px solid #b91c1c; color: #b91c1c; border-radius: 8px; }
  .firmas { margin-top: 56px; display: flex; justify-content: space-between; }
  .firmas div { width: 220px; border-top: 1px solid #0f172a; text-align: center; padding-top: 4px; font-size: 10pt; }
</style></head>
<body>
  ${k.anulada ? `<div class="anulado">ANULADO</div>` : ""}
  <header>
    <div><h1>Compensación ${e(numero)}</h1><div class="empresa">${e(empresa)}</div></div>
    <div class="meta">Fecha: ${e(fechaCorta(k.fecha))}<br>Emitido: ${e(fechaCorta(emitido))}</div>
  </header>
  ${k.anulado ? `<div class="motivo">ANULADA el ${e(fechaCorta((k.anulado.en ?? "").slice(0, 10)))} por ${e(k.anulado.por ?? "")}. Motivo: ${e(k.anulado.motivo ?? "")}</div>` : ""}
  <div class="cuenta">Con: <strong>${e(k.nombre)}</strong>${k.cuit ? ` &nbsp;·&nbsp; CUIT ${e(k.cuit)}` : ""}</div>
  <p>Se cancelan entre sí, por el mismo importe, comprobantes que ${e(k.nombre)} nos debía y comprobantes que le debíamos.</p>
  <div class="saldo"><span>Importe compensado</span><strong>${e(dinero(k.total))}</strong></div>
  <h2>Lo que nos debía (ventas)</h2>
  ${tabla(k.ventas)}
  <h2>Lo que le debíamos (compras)</h2>
  ${tabla(k.compras)}
  ${k.observacion ? `<p>Observación: ${e(k.observacion)}</p>` : ""}
  <div class="firmas"><div>Por ${e(empresa)}</div><div>Por ${e(k.nombre)}</div></div>
  <footer>Emitido por OPTIMA.</footer>
</body></html>`;
}

export function abrirCompensacion(k: CompensacionDetalle, empresa: string, ventana: Window | null = null): boolean {
  return abrirParaImprimir(htmlCompensacion(k, empresa), ventana);
}

function abrirParaImprimir(html: string, ventanaAbierta: Window | null = null): boolean {
  const ventana = ventanaAbierta ?? window.open("", "_blank");
  if (!ventana) return false;
  ventana.document.open();
  ventana.document.write(html);
  ventana.document.close();
  ventana.focus();
  setTimeout(() => ventana.print(), 300);
  return true;
}
