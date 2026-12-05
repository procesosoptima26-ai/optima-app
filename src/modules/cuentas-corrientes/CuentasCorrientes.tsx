import { useEffect, useMemo, useState } from "react";
import {
  aCSV, crearObservacion, descargar, dinero, editarObservacion, eliminarObservacion, ErrorCC, fechaCorta,
  LARGO_MAXIMO_OBSERVACION, leyendaSaldo, obtenerCuentasCC, obtenerFichaCC,
  type MovimientoCC, type ObservacionCC, anularPago, numeroComprobante, obtenerPago, type ResultadoPago,
  ROLES_CC, TIPOS_CC, fechaHoraArgentina, obtenerFotoComprobante, antiguedad, crearLinkResumen, urlResumen, crearLinkFirma, urlFirma, anularCompensacion, numeroCompensacion, obtenerCompensacion, type AnuladoCC, type CuentaCC, type FichaCC, type ListaCC, type MotivoRevision,
} from "./cuentas-corrientes.api";
import { abrirCompensacion, abrirRecibo, abrirResumen, armarResumen, desdeMeses, desdePorDefecto, hoyISO } from "./resumen-cuenta";
import { FormularioAplicar, FormularioPago } from "./FormularioPago";
import { PadFirma } from "./PadFirma";
import { FormularioCompensacion } from "./FormularioCompensacion";
import { FormularioAltaCuenta, FormularioAplicarNC, FormularioDocumento, PanelAnularDocumento, PanelEspera } from "./FormularioDocumento";
import "../administracion/Administracion.css";
import "./CuentasCorrientes.css";

type Props = { usuario: { empresa: string } };
type Filtro = "todas" | "cliente" | "proveedor" | "socio" | "conSaldo" | "aRevisar" | "vencidas";

function claseSaldo(saldo: number, aRevisar: MotivoRevision = null) {
  if (aRevisar) return "cc-monto cc-monto-revisar";
  return saldo > 0 ? "cc-monto cc-monto-positivo" : saldo < 0 ? "cc-monto cc-monto-negativo" : "cc-monto";
}

function Aviso({ error }: { error: unknown }) {
  if (error instanceof ErrorCC && error.codigo === "CC_NO_CONFIGURADO") {
    return (
      <section className="adm-coming-card">
        <div className="adm-coming-icon">CC</div>
        <p className="adm-card-kicker">EN PREPARACIÓN</p>
        <h3>Cuentas corrientes</h3>
        <p>Este módulo todavía no está habilitado en este entorno.</p>
      </section>
    );
  }
  return <div className="message message-error">{error instanceof Error ? error.message : "No se pudo cargar la información."}</div>;
}

export default function CuentasCorrientes({ usuario }: Props) {
  const [lista, setLista] = useState<ListaCC | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [cargando, setCargando] = useState(true);
  const [filtro, setFiltro] = useState<Filtro>("conSaldo");
  const [busqueda, setBusqueda] = useState("");
  const [cuentaAbierta, setCuentaAbierta] = useState<string | null>(null);
  const [recargaLista, setRecargaLista] = useState(0);
  const [altaAbierta, setAltaAbierta] = useState(false);
  const [avisoAlta, setAvisoAlta] = useState<string | null>(null);

  useEffect(() => {
    let vigente = true;
    obtenerCuentasCC()
      .then((d) => { if (vigente) setLista(d); })
      .catch((e) => { if (vigente) setError(e); })
      .finally(() => { if (vigente) setCargando(false); });
    return () => { vigente = false; };
  }, [recargaLista]);

  const visibles = useMemo(() => {
    if (!lista) return [];
    const texto = busqueda.trim().toLowerCase();
    return lista.cuentas.filter((c) =>
      (filtro === "todas" || (filtro === "conSaldo" ? c.saldo !== 0 || c.pendientes > 0
        : filtro === "aRevisar" ? c.aRevisar !== null : filtro === "vencidas" ? (c.vencido ?? 0) !== 0 : c.rol === filtro)) &&
      (!texto || `${c.nombre} ${c.cuit ?? ""}`.toLowerCase().includes(texto)));
  }, [lista, filtro, busqueda]);

  const filtros: Array<{ id: Filtro; etiqueta: string }> = [
    { id: "conSaldo", etiqueta: "Con saldo" }, { id: "todas", etiqueta: "Todas" },
    { id: "cliente", etiqueta: "Clientes" }, { id: "proveedor", etiqueta: "Proveedores" },
    ...(lista?.permisos.verSocios ? [{ id: "socio" as Filtro, etiqueta: "Socios" }] : []),
    ...(lista?.totales.cuentasVencidas ? [{ id: "vencidas" as Filtro, etiqueta: `Con vencidas (${lista.totales.cuentasVencidas})` }] : []),
    ...(lista?.totales.cuentasARevisar ? [{ id: "aRevisar" as Filtro, etiqueta: `A revisar (${lista.totales.cuentasARevisar})` }] : []),
  ];

  function exportarLista() {
    descargar("cuentas-corrientes.csv", aCSV([
      ["Cuenta", "CUIT", "Tipo", "Saldo", "Situación", "Comprobantes pendientes", "Pendiente neto", "Más viejo", "Pagos sin aplicar"],
      ...visibles.map((c) => [c.nombre, c.cuit, ROLES_CC[c.rol] ?? c.rol, c.saldo, leyendaSaldo(c.saldo, c.aRevisar),
        String(c.pendientes), c.importePendiente, fechaCorta(c.masViejo), c.sinAplicar]),
    ]));
  }

  const encabezado = (
    <div className="adm-module-title-row">
      <div>
        <p className="module-label adm-module-label">MÓDULO</p>
        <h2>Cuentas corrientes</h2>
        <p className="adm-module-subtitle">Saldos y movimientos por cliente, proveedor y socio de {usuario.empresa || "la empresa"}.</p>
      </div>
      {lista && !lista.permisos.puedeCargar && <span className="adm-version-chip">SOLO LECTURA</span>}
    </div>
  );

  if (cuentaAbierta) {
    return (
      <section className="adm-module">
        {encabezado}
        {avisoAlta && <div className="cc-guardado"><span>{avisoAlta}</span></div>}
        <FichaCuenta id={cuentaAbierta} empresa={usuario.empresa}
          onVolver={() => { setCuentaAbierta(null); setAvisoAlta(null); setRecargaLista((n) => n + 1); }} />
      </section>
    );
  }

  return (
    <section className="adm-module">
      {encabezado}
      {cargando ? <div className="adm-empty-card">Cargando cuentas…</div> : error ? <Aviso error={error} /> : lista && (
        <div className="adm-stack">
          <section className="adm-summary-grid cc-resumen">
            <article className="adm-summary-card"><span>Te deben</span><strong className="cc-monto-positivo">{dinero(lista.totales.teDeben)}</strong><p>Suma de cuentas a tu favor (sin socios).</p></article>
            <article className="adm-summary-card"><span>Debés</span><strong className="cc-monto-negativo">{dinero(lista.totales.debes)}</strong><p>Suma de cuentas en contra (sin socios).</p></article>
            {(lista.totales.vencidoACobrar ?? 0) > 0 && (
              <article className="adm-summary-card"><span>Vencido a cobrar</span><strong className="cc-monto-negativo">{dinero(lista.totales.vencidoACobrar ?? 0)}</strong>
                <p>Facturas con vencimiento ya pasado que todavía no se cobraron.</p></article>
            )}
            <article className="adm-summary-card"><span>A revisar</span><strong className="cc-monto-revisar">{dinero(lista.totales.aRevisar)}</strong><p>{lista.totales.cuentasARevisar} cuenta{lista.totales.cuentasARevisar === 1 ? "" : "s"} con pagos o cobros sin factura vinculada.</p></article>
            <article className="adm-summary-card"><span>Cuentas con saldo</span><strong>{lista.cuentas.filter((c) => c.saldo !== 0).length}</strong><p>De {lista.cuentas.length} cuentas activas.</p></article>
          </section>

          <section className="adm-card">
            <div className="adm-section-heading">
              <div>
                <p className="adm-card-kicker">CUENTAS</p>
                <h3>Saldos por cuenta</h3>
                <p>Tocá una cuenta para ver todos sus movimientos.</p>
              </div>
              <span className="cc-barra-acciones">
                {lista.permisos.puedeCargar && <button className="adm-soft-button" type="button" onClick={() => setAltaAbierta((v) => !v)}>+ Nueva cuenta</button>}
                {lista.permisos.puedeExportar && <button className="adm-soft-button" type="button" onClick={exportarLista} disabled={!visibles.length}>Descargar CSV</button>}
              </span>
            </div>
            <div className="adm-filter-grid">
              {filtros.map((f) => (
                <button key={f.id} type="button" className={filtro === f.id ? "adm-filter-button adm-filter-button-active" : "adm-filter-button"} onClick={() => setFiltro(f.id)}>{f.etiqueta}</button>
              ))}
            </div>
            <input className="adm-search-input" value={busqueda} onChange={(e) => setBusqueda(e.target.value)} placeholder="Buscar por nombre o CUIT…" />
          </section>

          {altaAbierta && (
            <FormularioAltaCuenta verSocios={lista.permisos.verSocios} onCancelar={() => setAltaAbierta(false)}
              onListo={(id, texto) => { setAltaAbierta(false); setAvisoAlta(texto); setCuentaAbierta(id); }} />
          )}
          {visibles.length === 0 ? <div className="adm-empty-card">No hay cuentas para mostrar con este filtro.</div> : (
            <section className="cc-lista">
              {visibles.map((c) => <FilaCuenta key={c.id} cuenta={c} onAbrir={() => setCuentaAbierta(c.id)} />)}
            </section>
          )}
        </div>
      )}
    </section>
  );
}

function FilaCuenta({ cuenta: c, onAbrir }: { cuenta: CuentaCC; onAbrir: () => void }) {
  return (
    <button type="button" className="cc-fila" onClick={onAbrir}>
      <div className="cc-fila-nombre">
        <strong>{c.nombre}</strong>
        <span>{ROLES_CC[c.rol] ?? c.rol}{c.cuit ? ` · ${c.cuit}` : ""}{c.compensable ? " · compensable" : ""}</span>
      </div>
      <div className="cc-fila-datos">
        {c.pendientes > 0 && <span>{c.pendientes} pendiente{c.pendientes === 1 ? "" : "s"} · desde {fechaCorta(c.masViejo)}</span>}
        {c.sinAplicar > 0 && <span>{dinero(c.sinAplicar)} sin aplicar</span>}
        {(c.vencido ?? 0) !== 0 && <span className="cc-vencida">{dinero(Math.abs(c.vencido ?? 0))} vencido</span>}
      </div>
      <div className="cc-fila-saldo">
        <small>{leyendaSaldo(c.saldo, c.aRevisar)}</small>
        <strong className={claseSaldo(c.saldo, c.aRevisar)}>{dinero(Math.abs(c.saldo))}</strong>
      </div>
    </button>
  );
}

function FichaCuenta({ id, empresa, onVolver }: { id: string; empresa: string; onVolver: () => void }) {
  const [ficha, setFicha] = useState<FichaCC | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [soloPendientes, setSoloPendientes] = useState(false);
  const [verAnulados, setVerAnulados] = useState(true);
  const [recarga, setRecarga] = useState(0);
  const [resumenAbierto, setResumenAbierto] = useState(false);
  const [desde, setDesde] = useState(desdePorDefecto());
  const [hasta, setHasta] = useState(hoyISO());
  const [avisoResumen, setAvisoResumen] = useState<string | null>(null);
  const [resumenLink, setResumenLink] = useState<{ url: string; venceEn: string; copiado: boolean } | null>(null);
  const [formulario, setFormulario] = useState<
    | { tipo: "nuevo"; sentido: "cobro" | "pago" } | { tipo: "aplicar"; mov: MovimientoCC } | { tipo: "documento" }
    | { tipo: "aplicarNC"; mov: MovimientoCC } | { tipo: "compensar" } | { tipo: "espera"; mov: MovimientoCC } | { tipo: "anularDoc"; mov: MovimientoCC }
    | null>(null);
  const [avisoDoc, setAvisoDoc] = useState<string | null>(null);
  const [compGuardada, setCompGuardada] = useState<{ id: string; numero: number } | null>(null);
  const [guardado, setGuardado] = useState<ResultadoPago | null>(null);
  const [avisoPago, setAvisoPago] = useState<string | null>(null);
  const [firmando, setFirmando] = useState<{ pagoId: string; etiqueta: string } | null>(null);
  const [linkFirma, setLinkFirma] = useState<{ etiqueta: string; url: string; venceEn: string; copiado: boolean } | null>(null);

  function listo(r: ResultadoPago) {
    setFormulario(null); setGuardado(r); setAvisoDoc(null); setRecarga((n) => n + 1);
  }
  function listoDoc(texto: string) {
    setFormulario(null); setGuardado(null); setCompGuardada(null); setAvisoDoc(texto); setRecarga((n) => n + 1);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
  function abrir(f: NonNullable<typeof formulario>) {
    setGuardado(null); setAvisoDoc(null); setCompGuardada(null); setFormulario(f);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
  async function imprimirRecibo(pagoId: string) {
    const ventana = window.open("", "_blank");   // se abre en el clic: el navegador no la bloquea
    if (!ventana) { setAvisoPago("El navegador bloqueó la ventana del recibo. Permití ventanas emergentes para este sitio."); return; }
    try {
      const { pago } = await obtenerPago(pagoId);
      abrirRecibo(pago, empresa || "", ventana);
    } catch (e) {
      ventana.close();
      setAvisoPago(e instanceof Error ? e.message : "No se pudo armar el recibo.");
    }
  }
  async function verFoto(m: MovimientoCC) {
    const ventana = window.open("", "_blank");   // se abre en el clic: el navegador no la bloquea
    if (!ventana) { setAvisoPago("El navegador bloqueó la ventana. Permití ventanas emergentes para este sitio."); return; }
    try {
      const f = await obtenerFotoComprobante(m.id);
      if (!/^image\/(jpeg|png|webp)$/.test(f.mime) || !/^[A-Za-z0-9+/]+=*$/.test(f.imagen)) throw new Error("La foto no es válida.");
      ventana.document.title = etiquetaDe.get(m.id) ?? "Comprobante";
      ventana.document.body.style.margin = "0";
      const img = ventana.document.createElement("img");
      img.src = `data:${f.mime};base64,${f.imagen}`; img.alt = "Foto del comprobante"; img.style.maxWidth = "100%";
      ventana.document.body.appendChild(img);
    } catch (e) {
      ventana.close();
      setAvisoPago(e instanceof Error ? e.message : "No se pudo abrir la foto.");
    }
  }
  async function generarLink(pagoId: string, etiqueta: string) {
    setAvisoPago(null);
    try {
      const r = await crearLinkFirma(pagoId, empresa || "OPTIMA");
      setLinkFirma({ etiqueta, url: urlFirma(window.location.origin, r.token), venceEn: r.venceEn, copiado: false });
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (e) { setAvisoPago(e instanceof Error ? e.message : "No se pudo generar el link."); }
  }
  async function copiarLink() {
    if (!linkFirma) return;
    try { await navigator.clipboard.writeText(linkFirma.url); setLinkFirma({ ...linkFirma, copiado: true }); }
    catch { setAvisoPago("No se pudo copiar solo: seleccioná el link y copialo a mano."); }
  }
  async function imprimirCompensacion(id: string) {
    const ventana = window.open("", "_blank");   // se abre en el clic: el navegador no la bloquea
    if (!ventana) { setAvisoPago("El navegador bloqueó la ventana del comprobante. Permití ventanas emergentes para este sitio."); return; }
    try {
      const { compensacion } = await obtenerCompensacion(id);
      abrirCompensacion(compensacion, empresa || "", ventana);
    } catch (e) {
      ventana.close();
      setAvisoPago(e instanceof Error ? e.message : "No se pudo armar el comprobante.");
    }
  }
  async function anularComp(k: { id: string; numero: number }) {
    const motivo = window.prompt(`Motivo para anular la compensación ${numeroCompensacion(k.numero)} (obligatorio). Se anulan sus dos lados y las facturas vuelven a quedar pendientes:`);
    if (motivo === null) return;
    if (motivo.trim().length < 5) { setAvisoPago("El motivo tiene que tener al menos 5 caracteres."); return; }
    try {
      await anularCompensacion(k.id, motivo.trim());
      setAvisoPago(null); listoDoc(`Compensación ${numeroCompensacion(k.numero)} anulada.`);
    } catch (e) { setAvisoPago(e instanceof Error ? e.message : "No se pudo anular."); }
  }
  async function anular(m: MovimientoCC) {
    const motivo = window.prompt("Motivo de la anulación (obligatorio). Las facturas que cancelaba vuelven a quedar pendientes:");
    if (motivo === null) return;
    if (motivo.trim().length < 5) { setAvisoPago("El motivo tiene que tener al menos 5 caracteres."); return; }
    try {
      await anularPago(m.id, motivo.trim());
      setAvisoPago(null); setGuardado(null); setRecarga((n) => n + 1);
    } catch (e) { setAvisoPago(e instanceof Error ? e.message : "No se pudo anular."); }
  }

  useEffect(() => {
    let vigente = true;
    obtenerFichaCC(id).then((d) => { if (vigente) setFicha(d); }).catch((e) => { if (vigente) setError(e); });
    return () => { vigente = false; };
  }, [id, recarga]);

  const volver = <button className="adm-soft-button" type="button" onClick={onVolver}>← Volver a cuentas</button>;
  if (error) return <div className="adm-stack">{volver}<Aviso error={error} /></div>;
  if (!ficha) return <div className="adm-stack">{volver}<div className="adm-empty-card">Cargando movimientos…</div></div>;

  const etiquetaDe = new Map(ficha.movimientos.map((m) => [m.id, m.compensacion ? `Compensación ${numeroCompensacion(m.compensacion.numero)} (${fechaCorta(m.fecha)})` : `${TIPOS_CC[m.tipo] ?? m.tipo}${m.numero
    ? ` ${m.clase === "pago" && !m.importado ? numeroComprobante(m.tipo, m.numero) : m.numero}` : ""} (${fechaCorta(m.fecha)})`]));
  const movimientos = [...ficha.movimientos].reverse().filter((m) => !soloPendientes || m.pendiente > 0);
  // Anulados intercalados por fecha (del más nuevo al más viejo). No suman al saldo.
  const anulados = verAnulados && !soloPendientes ? ficha.anulados ?? [] : [];
  const filas: Array<{ m: MovimientoCC; a?: undefined } | { a: AnuladoCC; m?: undefined }> = [];
  {
    const pendientesA = [...anulados].reverse();
    for (const m of movimientos) {
      while (pendientesA.length && pendientesA[0].fecha > m.fecha) filas.push({ a: pendientesA.shift()! });
      filas.push({ m });
    }
    for (const a of pendientesA) filas.push({ a });
  }
  const pendientes = ficha.movimientos.filter((m) => m.clase === "documento" && m.tipo !== "nota_credito" && m.pendiente > 0);

  async function linkResumen() {
    if (!ficha) return;
    if (!desde || !hasta || desde > hasta) { setAvisoResumen("Revisá las fechas: \"desde\" tiene que ser anterior o igual a \"hasta\"."); return; }
    try {
      const r = await crearLinkResumen(ficha.cuenta.id, desde, hasta, empresa || "OPTIMA");
      setResumenLink({ url: urlResumen(window.location.origin, r.token), venceEn: r.venceEn, copiado: false });
      setAvisoResumen(null);
    } catch (e) { setAvisoResumen(e instanceof Error ? e.message : "No se pudo generar el link."); }
  }
  function generarResumen() {
    if (!ficha) return;
    if (!desde || !hasta || desde > hasta) { setAvisoResumen("Revisá las fechas: \"desde\" tiene que ser anterior o igual a \"hasta\"."); return; }
    const ok = abrirResumen(armarResumen(ficha, empresa || "", desde, hasta));
    setAvisoResumen(ok ? null : "El navegador bloqueó la ventana del resumen. Permití ventanas emergentes para este sitio y volvé a intentar.");
  }

  function exportar() {
    if (!ficha) return;
    descargar(`cuenta-${ficha.cuenta.nombre.replace(/[^\w-]+/g, "_")}.csv`, aCSV([
      ["Fecha", "Tipo", "Número", "Debe", "Haber", "Saldo", "Pendiente", "Medios", "Sucursal", "Observación"],
      ...ficha.movimientos.map((m) => [fechaCorta(m.fecha), TIPOS_CC[m.tipo] ?? m.tipo, m.numero, m.debe, m.haber, m.saldo,
        m.pendiente, m.medios, m.sucursal, m.observacion]),
    ]));
  }

  return (
    <div className="adm-stack">
      <div className="cc-barra">
        {volver}
        {(ficha.permisos.puedeExportar || ficha.permisos.puedeCargar) && (
          <span className="cc-barra-acciones">
            {ficha.permisos.puedeCargar && ficha.cuenta.rol !== "proveedor" && (
              <button className="adm-soft-button" type="button" onClick={() => { setGuardado(null); setFormulario({ tipo: "nuevo", sentido: "cobro" }); }}>
                {ficha.cuenta.rol === "cliente" ? "Registrar cobro" : "Registrar cobro o pago"}
              </button>
            )}
            {ficha.permisos.puedeCargar && ficha.cuenta.rol === "proveedor" && (
              <button className="adm-soft-button" type="button" onClick={() => { setGuardado(null); setFormulario({ tipo: "nuevo", sentido: "pago" }); }}>Registrar pago</button>
            )}
            {ficha.permisos.puedeCargar && (
              <button className="adm-soft-button" type="button" onClick={() => abrir({ tipo: "documento" })}>Cargar comprobante</button>
            )}
            {ficha.permisos.puedeCargar && ficha.contraparte && (
              <button className="adm-soft-button" type="button" onClick={() => abrir({ tipo: "compensar" })}>Compensar</button>
            )}
            {ficha.permisos.puedeExportar && ficha.cuenta.rol !== "socio" && (
              <button className="adm-soft-button" type="button" onClick={() => setResumenAbierto((v) => !v)}>Resumen PDF</button>
            )}
            {ficha.permisos.puedeExportar && <button className="adm-soft-button" type="button" onClick={exportar}>Descargar CSV</button>}
          </span>
        )}
      </div>

      {resumenAbierto && ficha.cuenta.rol !== "socio" && (
        <section className="adm-card cc-resumen-pdf">
          <p className="adm-card-kicker">RESUMEN DE CUENTA PARA ENVIAR</p>
          <p>Incluye el saldo, los comprobantes pendientes y los movimientos del período. Solo salen las observaciones marcadas "Para el cliente".</p>
          <div className="cc-obs-botones">
            {[1, 3, 6].map((n) => (
              <button key={n} type="button" className="cc-link" onClick={() => { setHasta(hoyISO()); setDesde(desdeMeses(n, hoyISO())); }}>
                Últimos {n} {n === 1 ? "mes" : "meses"}
              </button>
            ))}
          </div>
          <div className="cc-resumen-fechas">
            <label>Desde <input type="date" value={desde} max={hasta} onChange={(e) => setDesde(e.target.value)} /></label>
            <label>Hasta <input type="date" value={hasta} min={desde} onChange={(e) => setHasta(e.target.value)} /></label>
            <button className="adm-soft-button" type="button" onClick={generarResumen}>Generar PDF</button>
            <button className="adm-soft-button" type="button" onClick={() => void linkResumen()}>Link para WhatsApp</button>
          </div>
          {resumenLink && (
            <div className="cc-form-pago">
              <input className="cc-link-firma" readOnly value={resumenLink.url} onFocus={(e) => e.target.select()} />
              <p className="cc-ayuda">El cliente lo abre en el celular y puede guardarlo en PDF. Vale hasta el {fechaHoraArgentina(resumenLink.venceEn)} y se puede abrir varias veces.</p>
              <div className="cc-obs-botones">
                <button type="button" className="adm-soft-button" onClick={() => {
                  navigator.clipboard.writeText(resumenLink.url).then(() => setResumenLink({ ...resumenLink, copiado: true }),
                    () => setAvisoResumen("No se pudo copiar solo: seleccioná el link y copialo a mano."));
                }}>{resumenLink.copiado ? "¡Copiado!" : "Copiar link"}</button>
                <a className="adm-soft-button" target="_blank" rel="noopener noreferrer"
                  href={`https://wa.me/?text=${encodeURIComponent(`Hola, te paso el resumen de tu cuenta con ${empresa || "nosotros"}: ${resumenLink.url}`)}`}>
                  Abrir WhatsApp
                </a>
              </div>
            </div>
          )}
          <small>Se abre la ventana de impresión: elegí "Guardar como PDF" como destino.</small>
          {avisoResumen && <div className="cc-obs-error">{avisoResumen}</div>}
        </section>
      )}

      {formulario?.tipo === "nuevo" && (
        <FormularioPago ficha={ficha} sentidoInicial={formulario.sentido} onListo={listo} onCancelar={() => setFormulario(null)} />
      )}
      {formulario?.tipo === "aplicar" && (
        <FormularioAplicar ficha={ficha} pago={{ id: formulario.mov.id, tipo: formulario.mov.tipo, numero: formulario.mov.numero,
          pendiente: formulario.mov.pendiente, importado: formulario.mov.importado }} onListo={listo} onCancelar={() => setFormulario(null)} />
      )}
      {formulario?.tipo === "documento" && <FormularioDocumento ficha={ficha} onListo={listoDoc} onCancelar={() => setFormulario(null)} />}
      {formulario?.tipo === "aplicarNC" && <FormularioAplicarNC ficha={ficha} nc={formulario.mov} onListo={listoDoc} onCancelar={() => setFormulario(null)} />}
      {formulario?.tipo === "espera" && (
        <PanelEspera mov={formulario.mov} etiqueta={etiquetaDe.get(formulario.mov.id) ?? "El comprobante"} onListo={listoDoc} onCancelar={() => setFormulario(null)} />
      )}
      {formulario?.tipo === "anularDoc" && (
        <PanelAnularDocumento mov={formulario.mov} etiqueta={etiquetaDe.get(formulario.mov.id) ?? "El comprobante"} etiquetaDe={etiquetaDe}
          onListo={listoDoc} onCancelar={() => setFormulario(null)} />
      )}
      {formulario?.tipo === "compensar" && (
        <FormularioCompensacion ficha={ficha} onCancelar={() => setFormulario(null)}
          onListo={(r) => { listoDoc(`Guardada: Compensación ${numeroCompensacion(r.numero)} por ${dinero(r.total)}.`); setCompGuardada({ id: r.compensacion, numero: r.numero }); }} />
      )}
      {avisoDoc && (
        <div className="cc-guardado"><span>{avisoDoc}</span>
          {compGuardada && <button type="button" className="adm-soft-button" onClick={() => void imprimirCompensacion(compGuardada.id)}>PDF compensación</button>}
        </div>
      )}
      {guardado && (
        <div className="cc-guardado">
          <span>Guardado: <strong>{guardado.sentido === "pago" ? "Orden de pago" : "Recibo"} {numeroComprobante(guardado.sentido, guardado.numero)}</strong>
            {" · "}total {dinero(guardado.total)}{guardado.aFavor > 0 ? ` · queda a favor ${dinero(guardado.aFavor)}` : ""}</span>
          <span className="cc-barra-acciones">
            {!firmando && (
              <button type="button" className="adm-soft-button" onClick={() => setFirmando({ pagoId: guardado.pago,
                etiqueta: `${guardado.sentido === "pago" ? "la orden de pago" : "el recibo"} ${numeroComprobante(guardado.sentido, guardado.numero)}` })}>
                Firmar ahora
              </button>
            )}
            {!firmando && (
              <button type="button" className="adm-soft-button" onClick={() => void generarLink(guardado.pago,
                `${guardado.sentido === "pago" ? "la orden de pago" : "el recibo"} ${numeroComprobante(guardado.sentido, guardado.numero)}`)}>
                Link para firmar
              </button>
            )}
            <button type="button" className="adm-soft-button" onClick={() => void imprimirRecibo(guardado.pago)}>
              PDF {guardado.sentido === "pago" ? "orden de pago" : "recibo"}
            </button>
          </span>
        </div>
      )}
      {avisoPago && <div className="cc-obs-error">{avisoPago}</div>}
      {linkFirma && (
        <section className="adm-card cc-form-pago">
          <p className="adm-card-kicker">LINK PARA FIRMAR A DISTANCIA</p>
          <p>Mandale este link a quien tiene que firmar {linkFirma.etiqueta} (por WhatsApp, por ejemplo). Lo abre en el celular, ve el comprobante y firma con el dedo.</p>
          <input className="cc-link-firma" readOnly value={linkFirma.url} onFocus={(e) => e.target.select()} />
          <p className="cc-ayuda">Sirve una sola vez y vence el {fechaHoraArgentina(linkFirma.venceEn)}. Si generás otro, este deja de funcionar.</p>
          <div className="cc-obs-botones">
            <button type="button" className="adm-soft-button" onClick={() => void copiarLink()}>{linkFirma.copiado ? "¡Copiado!" : "Copiar link"}</button>
            <button type="button" className="cc-link" onClick={() => setLinkFirma(null)}>Cerrar</button>
          </div>
        </section>
      )}
      {firmando && (
        <PadFirma pagoId={firmando.pagoId} etiqueta={firmando.etiqueta}
          onListo={() => { setFirmando(null); setRecarga((n) => n + 1); setAvisoPago(null); }}
          onCancelar={() => setFirmando(null)} />
      )}

      <section className="adm-card cc-ficha-cabecera">
        <div>
          <p className="adm-card-kicker">{ROLES_CC[ficha.cuenta.rol] ?? ficha.cuenta.rol}{ficha.cuenta.compensable ? " · compensable" : ""}</p>
          <h3>{ficha.cuenta.nombre}</h3>
          <p>{ficha.cuenta.cuit ? `CUIT ${ficha.cuenta.cuit}` : "Sin CUIT cargado"}</p>
        </div>
        <div className="cc-fila-saldo">
          <small>{leyendaSaldo(ficha.saldo, ficha.aRevisar)}</small>
          <strong className={claseSaldo(ficha.saldo, ficha.aRevisar)}>{dinero(Math.abs(ficha.saldo))}</strong>
        </div>
      </section>

      {ficha.aRevisar && (
        <div className="cc-aviso-revisar">
          {ficha.aRevisar === "pago_sin_factura"
            ? "Hay pagos a este proveedor sin factura vinculada. Revisá si falta cargar o vincular la factura: no es una deuda del proveedor."
            : "Hay cobros de este cliente sin factura vinculada. Revisá si falta cargar o vincular la factura: no es una deuda con el cliente."}
        </div>
      )}

      {pendientes.length > 0 && (
        <section className="adm-card">
          <p className="adm-card-kicker">PENDIENTES DE CANCELAR</p>
          <div className="cc-antiguedad">
            {antiguedad(pendientes.filter((m) => m.efecto === pendientes[0].efecto), hoyISO()).map((t) => (
              <div key={t.etiqueta}><small>{t.etiqueta}</small><strong>{dinero(t.total)}</strong></div>
            ))}
          </div>
          <ul className="cc-pendientes">
            {pendientes.map((m) => {
              const vencida = !!m.vencimiento && m.vencimiento < hoyISO();
              return (
                <li key={m.id} className={vencida ? "cc-vencida" : undefined}>
                  <span>{etiquetaDe.get(m.id)}{m.enEspera ? " · en espera" : ""}
                    {m.vencimiento ? (vencida ? ` · vencida el ${fechaCorta(m.vencimiento)}` : ` · vence el ${fechaCorta(m.vencimiento)}`) : ""}</span>
                  <strong>{dinero(m.pendiente)}</strong>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <section className="adm-card">
        <div className="adm-section-heading">
          <div><p className="adm-card-kicker">MOVIMIENTOS</p><h3>Detalle de la cuenta</h3><p>Del más nuevo al más viejo. El saldo es el acumulado a esa fecha.</p></div>
          <span className="cc-barra-acciones">
            {(ficha.anulados?.length ?? 0) > 0 && (
              <label className="cc-check"><input type="checkbox" checked={verAnulados} onChange={(e) => setVerAnulados(e.target.checked)} /> Ver anulados ({ficha.anulados!.length})</label>
            )}
            <label className="cc-check"><input type="checkbox" checked={soloPendientes} onChange={(e) => setSoloPendientes(e.target.checked)} /> Solo con pendiente</label>
          </span>
        </div>
        {filas.length === 0 ? <div className="adm-empty-card">Sin movimientos para mostrar.</div> : (
          <div className="cc-tabla-contenedor">
            <table className="cc-tabla">
              <thead><tr><th>Fecha</th><th>Movimiento</th><th className="cc-num">Debe</th><th className="cc-num">Haber</th><th className="cc-num">Saldo</th></tr></thead>
              <tbody>
                {filas.map(({ m, a }) => a ? (
                  <tr key={a.id} className="cc-anulado">
                    <td>{fechaCorta(a.fecha)}</td>
                    <td>
                      <strong className="cc-tachado">{a.compensacion ? `Compensación ${numeroCompensacion(a.compensacion.numero)}` : <>{TIPOS_CC[a.tipo] ?? a.tipo}{a.numero ? ` ${a.clase === "pago" && !a.importado ? numeroComprobante(a.tipo, a.numero) : a.numero}` : ""}</>}</strong>
                      <div className="cc-detalle">
                        <span className="cc-etiqueta cc-etiqueta-anulado">Anulado</span>
                        {a.medios && <span className="cc-tachado">{a.medios}</span>}
                        <span>{a.anuladoPor ? `Por ${a.anuladoPor}` : ""}{a.anuladoEn ? ` el ${fechaHoraArgentina(a.anuladoEn)}` : ""}{a.motivo ? ` · ${a.motivo}` : ""}</span>
                      </div>
                      {a.observaciones.length > 0 && (
                        <div className="cc-detalle">{a.observaciones.map((o) => <span key={o.id}>📝 {o.texto}</span>)}</div>
                      )}
                      {a.clase === "pago" && (
                        <div className="cc-obs-acciones cc-acciones-pago">
                          {a.compensacion
                            ? <button type="button" className="cc-link" onClick={() => void imprimirCompensacion(a.compensacion!.id)}>PDF compensación</button>
                            : <button type="button" className="cc-link" onClick={() => void imprimirRecibo(a.id)}>{a.tipo === "pago" ? "Orden de pago" : "Recibo"}</button>}
                        </div>
                      )}
                    </td>
                    <td className="cc-num cc-tachado">{a.efecto > 0 ? dinero(a.importe) : ""}</td>
                    <td className="cc-num cc-tachado">{a.efecto < 0 ? dinero(a.importe) : ""}</td>
                    <td className="cc-num">—</td>
                  </tr>
                ) : m && (
                  <tr key={m.id} className={m.enEspera ? "cc-en-espera" : undefined}>
                    <td>{fechaCorta(m.fecha)}</td>
                    <td>
                      <strong>{m.compensacion ? `Compensación ${numeroCompensacion(m.compensacion.numero)}`
                        : <>{TIPOS_CC[m.tipo] ?? m.tipo}{m.numero ? ` ${m.clase === "pago" && !m.importado ? numeroComprobante(m.tipo, m.numero) : m.numero}` : ""}</>}</strong>
                      <div className="cc-detalle">
                        {m.medios && <span>{m.medios}</span>}
                        {m.sucursal && <span>{m.sucursal}</span>}
                        {m.vencimiento && m.pendiente > 0 && m.clase === "documento" && (
                          <span className={m.vencimiento < hoyISO() ? "cc-etiqueta cc-etiqueta-anulado" : "cc-etiqueta"}>
                            {m.vencimiento < hoyISO() ? "Vencida" : "Vence"} {fechaCorta(m.vencimiento)}</span>
                        )}
                        {m.enEspera && <span className="cc-etiqueta">En espera{m.motivoEspera ? `: ${m.motivoEspera}` : ""}</span>}
                        {m.pendiente > 0 && <span className="cc-etiqueta">{m.clase === "pago" || m.tipo === "nota_credito" ? "Sin aplicar" : "Pendiente"} {dinero(m.pendiente)}</span>}
                        {m.observacion && <span>{m.observacion}</span>}
                      </div>
                      {m.aplicaciones.length > 0 && (
                        <div className="cc-detalle cc-aplicaciones">
                          {m.aplicaciones.map((a) => <span key={a.id}>↳ {etiquetaDe.get(a.id) ?? "otro movimiento"}: {dinero(a.importe)}</span>)}
                        </div>
                      )}
                      {m.compensacion && (
                        <div className="cc-obs-acciones cc-acciones-pago">
                          <button type="button" className="cc-link" onClick={() => void imprimirCompensacion(m.compensacion!.id)}>PDF compensación</button>
                          {ficha.permisos.puedeAnular && (
                            <button type="button" className="cc-link cc-link-peligro" onClick={() => void anularComp(m.compensacion!)}>Anular compensación</button>
                          )}
                        </div>
                      )}
                      {m.clase === "pago" && !m.compensacion && (
                        <div className="cc-obs-acciones cc-acciones-pago">
                          <button type="button" className="cc-link" onClick={() => void imprimirRecibo(m.id)}>{m.tipo === "pago" ? "Orden de pago" : "Recibo"}</button>
                          {m.firmado ? <span className="cc-obs-tipo cc-obs-cliente">Firmado</span>
                            : ficha.permisos.puedeCargar && (<>
                              <button type="button" className="cc-link" onClick={() => setFirmando({ pagoId: m.id,
                                etiqueta: `${m.tipo === "pago" ? "la orden de pago" : "el recibo"}${m.numero ? ` ${m.importado ? m.numero : numeroComprobante(m.tipo, m.numero)}` : ""}` })}>
                                Firmar
                              </button>
                              <button type="button" className="cc-link" onClick={() => void generarLink(m.id,
                                `${m.tipo === "pago" ? "la orden de pago" : "el recibo"}${m.numero ? ` ${m.importado ? m.numero : numeroComprobante(m.tipo, m.numero)}` : ""}`)}>
                                Link para firmar
                              </button>
                            </>)}
                          {ficha.permisos.puedeCargar && m.pendiente > 0 && ficha.cuenta.rol !== "socio" && (
                            <button type="button" className="cc-link" onClick={() => abrir({ tipo: "aplicar", mov: m })}>Aplicar saldo</button>
                          )}
                          {ficha.permisos.puedeAnular && (
                            <button type="button" className="cc-link cc-link-peligro" onClick={() => void anular(m)}>Anular</button>
                          )}
                        </div>
                      )}
                      {m.clase === "documento" && m.conFoto && (
                        <div className="cc-obs-acciones cc-acciones-pago">
                          <button type="button" className="cc-link" onClick={() => void verFoto(m)}>📷 Ver foto</button>
                        </div>
                      )}
                      {m.clase === "documento" && (ficha.permisos.puedeCargar || ficha.permisos.puedeAnular) && m.tipo !== "saldo_inicial" && (
                        <div className="cc-obs-acciones cc-acciones-pago">
                          {ficha.permisos.puedeCargar && m.tipo === "nota_credito" && m.pendiente > 0 && (
                            <button type="button" className="cc-link" onClick={() => abrir({ tipo: "aplicarNC", mov: m })}>Aplicar</button>
                          )}
                          {ficha.permisos.puedeCargar && m.tipo !== "nota_credito" && (m.pendiente > 0 || m.enEspera) && (
                            <button type="button" className="cc-link" onClick={() => abrir({ tipo: "espera", mov: m })}>{m.enEspera ? "Quitar espera" : "Poner en espera"}</button>
                          )}
                          {ficha.permisos.puedeAnular && (
                            <button type="button" className="cc-link cc-link-peligro" onClick={() => abrir({ tipo: "anularDoc", mov: m })}>Anular</button>
                          )}
                        </div>
                      )}
                      <Observaciones cuentaId={ficha.cuenta.id} movimiento={m}
                        puedeCargar={ficha.permisos.puedeCargar === true} onCambio={() => setRecarga((n) => n + 1)} />
                    </td>
                    <td className="cc-num">{m.debe ? dinero(m.debe) : ""}</td>
                    <td className="cc-num">{m.haber ? dinero(m.haber) : ""}</td>
                    <td className={`cc-num ${claseSaldo(m.saldo)}`}>{dinero(m.saldo)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

/** Observaciones de un movimiento: se ven siempre; se agregan/editan/eliminan con el permiso CARGAR. */
function Observaciones({ cuentaId, movimiento, puedeCargar, onCambio }: {
  cuentaId: string; movimiento: MovimientoCC; puedeCargar: boolean; onCambio: () => void;
}) {
  const [editando, setEditando] = useState<ObservacionCC | "nueva" | null>(null);
  const [texto, setTexto] = useState("");
  const [visibleCliente, setVisibleCliente] = useState(true);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function abrir(o: ObservacionCC | "nueva") {
    setEditando(o); setError(null);
    setTexto(o === "nueva" ? "" : o.texto);
    setVisibleCliente(o === "nueva" ? true : o.visibleCliente);
  }
  async function ejecutar(accion: () => Promise<unknown>) {
    setGuardando(true); setError(null);
    try { await accion(); setEditando(null); onCambio(); }
    catch (e) { setError(e instanceof Error ? e.message : "No se pudo guardar."); }
    finally { setGuardando(false); }
  }
  function guardar() {
    const limpio = texto.trim();
    if (!limpio) { setError("Escribí la observación."); return; }
    void ejecutar(() => editando === "nueva"
      ? crearObservacion(cuentaId, movimiento.clase, movimiento.id, limpio, visibleCliente)
      : editarObservacion(editando as ObservacionCC, limpio, visibleCliente));
  }
  function eliminar(o: ObservacionCC) {
    if (!window.confirm("¿Eliminar esta observación? Queda registrada en el historial.")) return;
    void ejecutar(() => eliminarObservacion(o));
  }

  if (!movimiento.observaciones.length && !puedeCargar) return null;
  return (
    <div className="cc-observaciones">
      {movimiento.observaciones.map((o) => (
        <div key={o.id} className="cc-observacion">
          <span className={o.visibleCliente ? "cc-obs-tipo cc-obs-cliente" : "cc-obs-tipo cc-obs-interna"}>
            {o.visibleCliente ? "Para el cliente" : "Interna"}
          </span>
          <span className="cc-obs-texto">{o.texto}</span>
          <small className="cc-obs-autor">
            {o.modificadoPor ? `editada por ${o.modificadoPor}` : o.creadoPor} · {fechaCorta((o.modificadoEn ?? o.creadoEn).slice(0, 10))}
          </small>
          {puedeCargar && editando === null && (
            <span className="cc-obs-acciones">
              <button type="button" className="cc-link" onClick={() => abrir(o)}>Editar</button>
              <button type="button" className="cc-link" onClick={() => eliminar(o)} disabled={guardando}>Eliminar</button>
            </span>
          )}
        </div>
      ))}
      {puedeCargar && editando === null && (
        <button type="button" className="cc-link" onClick={() => abrir("nueva")}>+ Agregar observación</button>
      )}
      {editando !== null && (
        <div className="cc-obs-form">
          <textarea value={texto} maxLength={LARGO_MAXIMO_OBSERVACION} rows={3} disabled={guardando}
            onChange={(e) => setTexto(e.target.value)} placeholder="Ej.: se descontó mercadería cobrada y no retirada" />
          <label className="cc-check">
            <input type="checkbox" checked={visibleCliente} disabled={guardando}
              onChange={(e) => setVisibleCliente(e.target.checked)} /> La puede ver el cliente (sale en el resumen)
          </label>
          <div className="cc-obs-botones">
            <button type="button" className="adm-soft-button" onClick={guardar} disabled={guardando}>{guardando ? "Guardando…" : "Guardar"}</button>
            <button type="button" className="cc-link" onClick={() => setEditando(null)} disabled={guardando}>Cancelar</button>
            <small>{texto.length}/{LARGO_MAXIMO_OBSERVACION}</small>
          </div>
        </div>
      )}
      {error && <div className="cc-obs-error">{error}</div>}
    </div>
  );
}
