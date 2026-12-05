import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import {
  altaCuenta, cargarDocumento, dinero, ErrorCC, fechaCorta, leerComprobante, obtenerCuentasCC, obtenerFichaCC, ROLES_CC, TIPOS_CC,
  type FichaCC, type ListaCC,
} from "../cuentas-corrientes/cuentas-corrientes.api";
import { FormularioAltaCuenta, FormularioDocumento } from "../cuentas-corrientes/FormularioDocumento";
import { leerQrDeFoto, prepararArchivo } from "../cuentas-corrientes/foto-comprobante";
import {
  conCuentaNueva, ETIQUETA_ESTADO, listasParaConfirmar, MAX_POR_TANDA, pedidoDesdeLectura, resumenBandeja, type ItemBandeja,
} from "./documentos-carga-logica";
import "../cuentas-corrientes/CuentasCorrientes.css";

const mensaje = (e: unknown, porDefecto: string) => (e instanceof Error ? e.message : porDefecto);
const LECTURAS_A_LA_VEZ = 2;
let siguienteId = 0;

type Panel =
  | { tipo: "revisar"; itemId: string; ficha: FichaCC }
  | { tipo: "alta"; itemId: string }
  | { tipo: "manual"; ficha: FichaCC | null }
  | { tipo: "altaManual" }
  | null;

/** Administración → Documentos: única puerta de entrada de facturas, remitos y notas (por foto, PDF o a mano). */
export default function DocumentosCarga() {
  const [lista, setLista] = useState<ListaCC | null>(null);
  const [errorLista, setErrorLista] = useState<unknown>(null);
  const [items, setItems] = useState<ItemBandeja[]>([]);
  const [panel, setPanel] = useState<Panel>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [confirmando, setConfirmando] = useState(false);
  const [busqueda, setBusqueda] = useState("");
  const archivos = useRef(new Map<string, File>());
  const cola = useRef<string[]>([]);
  const activas = useRef(0);
  const zonaPanel = useRef<HTMLDivElement | null>(null);
  // Al abrir un formulario, la pantalla baja hasta él (la bandeja puede ser larga).
  useEffect(() => { if (panel) zonaPanel.current?.scrollIntoView({ behavior: "smooth", block: "start" }); }, [panel]);

  useEffect(() => {
    let vigente = true;
    obtenerCuentasCC().then((d) => { if (vigente) setLista(d); }).catch((e) => { if (vigente) setErrorLista(e); });
    return () => { vigente = false; };
  }, []);

  const cambiar = (id: string, cambio: Partial<ItemBandeja> | ((i: ItemBandeja) => ItemBandeja)) =>
    setItems((xs) => xs.map((i) => (i.id === id ? (typeof cambio === "function" ? cambio(i) : { ...i, ...cambio }) : i)));

  async function leerUno(id: string) {
    const f = archivos.current.get(id);
    if (!f) return;
    // Si mientras tanto se descartó, no se vuelve a mostrar.
    const sigue = (cambio: Partial<ItemBandeja>) => { if (archivos.current.has(id)) cambiar(id, cambio); };
    try {
      sigue({ estado: "preparando", error: undefined });
      const archivo = await prepararArchivo(f);
      sigue({ estado: "leyendo", archivo });
      const qr = await leerQrDeFoto(f);
      const lectura = await leerComprobante(archivo.b64, qr);
      sigue({ estado: lectura.estado, lectura });
    } catch (e) {
      sigue({ estado: "error", error: mensaje(e, "No se pudo leer el archivo.") });
    }
  }
  /** Lee de a dos archivos por vez: más rápido que de a uno, sin saturar la IA. */
  function avanzarCola() {
    while (activas.current < LECTURAS_A_LA_VEZ && cola.current.length) {
      const id = cola.current.shift()!;
      activas.current++;
      void leerUno(id).finally(() => { activas.current--; avanzarCola(); });
    }
  }
  function agregar(e: ChangeEvent<HTMLInputElement>) {
    const elegidos = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (!elegidos.length) return;
    const lugar = MAX_POR_TANDA - items.filter((i) => !["guardada", "descartada"].includes(i.estado)).length;
    if (elegidos.length > lugar) setAviso(`Se pueden leer hasta ${MAX_POR_TANDA} a la vez: se tomaron los primeros ${Math.max(lugar, 0)}.`);
    else setAviso(null);
    const nuevos: ItemBandeja[] = elegidos.slice(0, Math.max(lugar, 0)).map((f) => {
      const id = `doc-${++siguienteId}`;
      archivos.current.set(id, f);
      cola.current.push(id);
      return { id, nombre: f.name || "comprobante", estado: "preparando" };
    });
    setItems((xs) => [...xs, ...nuevos]);
    avanzarCola();
  }
  function reintentar(id: string) { cola.current.push(id); cambiar(id, { estado: "preparando", error: undefined }); avanzarCola(); }
  function descartar(id: string) { archivos.current.delete(id); cambiar(id, { estado: "descartada" }); if (panel && "itemId" in panel && panel.itemId === id) setPanel(null); }

  async function abrirRevision(item: ItemBandeja) {
    const cuenta = item.lectura?.tercero.cuenta;
    if (!cuenta) return;
    setAviso(null);
    try { setPanel({ tipo: "revisar", itemId: item.id, ficha: await obtenerFichaCC(cuenta.id) }); }
    catch (e) { setAviso(mensaje(e, "No se pudo abrir la cuenta.")); }
  }
  async function confirmarListas() {
    const listas = listasParaConfirmar(items);
    if (!listas.length) return;
    if (!window.confirm(`Se van a guardar ${listas.length} comprobante${listas.length === 1 ? "" : "s"} en sus cuentas corrientes. Ya no se pueden modificar, solo anular. ¿Confirmás?`)) return;
    setConfirmando(true); setAviso(null);
    let ok = 0;
    for (const item of listas) {
      const pedido = pedidoDesdeLectura(item);
      if (!pedido) continue;
      cambiar(item.id, { estado: "guardando" });
      try {
        await cargarDocumento(pedido);
        ok++;
        cambiar(item.id, { estado: "guardada", guardadoComo: `${TIPOS_CC[pedido.tipo] ?? pedido.tipo} ${pedido.numero ?? ""} · ${item.lectura?.tercero.cuenta?.nombre ?? ""}` });
      } catch (e) {
        const texto = mensaje(e, "No se pudo guardar.");
        cambiar(item.id, (i) => ({ ...i, estado: "revisar", lectura: i.lectura && { ...i.lectura, avisos: [texto, ...i.lectura.avisos] } }));
      }
    }
    setConfirmando(false);
    setAviso(`Se guardaron ${ok} de ${listas.length}.${ok < listas.length ? " Las que no se pudieron guardar quedaron para revisar, con el motivo." : ""}`);
  }

  const cuentasFiltradas = useMemo(() => {
    const q = busqueda.trim().toLowerCase().replace(/[\s.-]/g, "");
    if (!lista || q.length < 2) return [];
    return lista.cuentas.filter((c) => c.rol !== "socio" &&
      (c.nombre.toLowerCase().replace(/[\s.-]/g, "").includes(q) || (c.cuit ?? "").includes(q))).slice(0, 12);
  }, [lista, busqueda]);

  if (errorLista) {
    return <div className="message message-error">{errorLista instanceof ErrorCC && errorLista.estado === 403
      ? "Para cargar comprobantes necesitás el permiso de Cuentas Corrientes."
      : errorLista instanceof ErrorCC && errorLista.codigo === "CC_NO_CONFIGURADO" ? "Cuentas Corrientes todavía no está habilitado en este entorno."
      : mensaje(errorLista, "No se pudo cargar.")}</div>;
  }
  if (!lista) return <div className="adm-empty-card">Cargando…</div>;
  if (!lista.permisos.puedeCargar) return <div className="adm-empty-card">Para cargar comprobantes necesitás el permiso CARGAR de Cuentas Corrientes.</div>;

  const visibles = items.filter((i) => i.estado !== "descartada");
  const r = resumenBandeja(visibles);
  const itemPanel = panel && "itemId" in panel ? items.find((i) => i.id === panel.itemId) : undefined;

  return (
    <div className="adm-stack">
      <section className="adm-card">
        <div className="adm-section-heading">
          <div>
            <p className="adm-card-kicker">DOCUMENTOS</p>
            <h3>Cargar facturas, remitos y notas</h3>
            <p>Subí todas las fotos o PDF juntos. OPTIMA lee el QR de ARCA y la IA completa el resto; reconoce al proveedor o cliente por su CUIT
              y lo deja listo en su cuenta corriente. Vos revisás y confirmás.</p>
          </div>
        </div>
        <div className="cc-obs-botones">
          <label className={confirmando ? "adm-soft-button cc-deshabilitado" : "adm-soft-button"}>
            📷 Subir fotos o PDF
            <input type="file" accept="image/*,application/pdf" multiple hidden disabled={confirmando} onChange={agregar} />
          </label>
          <button type="button" className="adm-soft-button" onClick={() => { setAviso(null); setPanel({ tipo: "manual", ficha: null }); }}>✍️ Carga manual</button>
        </div>
        {aviso && <div className="cc-guardado"><span>{aviso}</span></div>}
      </section>

      {visibles.length > 0 && (
        <section className="adm-card">
          <div className="adm-section-heading">
            <div>
              <p className="adm-card-kicker">BANDEJA</p>
              <p>{r.enCurso ? `Leyendo ${r.enCurso}… ` : ""}{r.listas} lista{r.listas === 1 ? "" : "s"} · {r.revisar} para revisar · {r.nuevas} con proveedor nuevo
                {r.repetidas ? ` · ${r.repetidas} ya cargada${r.repetidas === 1 ? "" : "s"}` : ""}{r.guardadas ? ` · ${r.guardadas} guardada${r.guardadas === 1 ? "" : "s"}` : ""}</p>
            </div>
            <button type="button" className="adm-soft-button" disabled={!r.listas || confirmando || r.enCurso > 0} onClick={() => void confirmarListas()}>
              {confirmando ? "Guardando…" : `Confirmar todas las listas (${r.listas})`}
            </button>
          </div>
          <div className="cc-tabla-contenedor">
            <table className="cc-tabla">
              <thead><tr><th>Estado</th><th>Proveedor / cliente</th><th>Comprobante</th><th>Fecha</th><th>Importe</th><th></th></tr></thead>
              <tbody>
                {visibles.map((i) => {
                  const l = i.lectura, p = l?.propuesta;
                  return (
                    <tr key={i.id} className={`cc-bandeja-${i.estado}`}>
                      <td><span className="cc-etiqueta">{ETIQUETA_ESTADO[i.estado]}</span><br /><small>{i.nombre}</small></td>
                      <td>{l ? <>{l.tercero.cuenta?.nombre ?? l.tercero.nombre ?? "Sin nombre"}<br /><small>{l.tercero.cuit ? `CUIT ${l.tercero.cuit}` : "CUIT no leído"}
                        {l.tercero.cuenta ? ` · ${ROLES_CC[l.tercero.cuenta.rol] ?? l.tercero.cuenta.rol}` : ""}</small></> : "—"}</td>
                      <td>{p?.tipo ? `${TIPOS_CC[p.tipo] ?? p.tipo} ` : ""}{p?.numero ?? (l ? "sin número" : "")}</td>
                      <td>{p?.fecha ? fechaCorta(p.fecha) : ""}{p?.vencimiento ? <><br /><small>vence {fechaCorta(p.vencimiento)}</small></> : null}</td>
                      <td>{p?.importe ? dinero(p.importe) : ""}</td>
                      <td>
                        <span className="cc-obs-acciones">
                          {(i.estado === "lista" || i.estado === "revisar") && <button type="button" className="cc-link" onClick={() => void abrirRevision(i)}>Revisar y guardar</button>}
                          {i.estado === "nueva" && <button type="button" className="cc-link" onClick={() => setPanel({ tipo: "alta", itemId: i.id })}>Dar de alta</button>}
                          {i.estado === "error" && <button type="button" className="cc-link" onClick={() => reintentar(i.id)}>Reintentar</button>}
                          {["lista", "revisar", "nueva", "repetida", "error"].includes(i.estado) && <button type="button" className="cc-link" onClick={() => descartar(i.id)}>Descartar</button>}
                        </span>
                        {i.error && <small className="cc-monto-negativo">{i.error}</small>}
                        {l && l.avisos.length > 0 && ["revisar", "nueva", "repetida"].includes(i.estado) && (
                          <ul className="cc-bandeja-avisos">{l.avisos.map((a, k) => <li key={k}>{a}</li>)}</ul>
                        )}
                        {(l?.notas?.length ?? 0) > 0 && i.estado === "lista" ? <><br /><small className="cc-ayuda">{l?.notas?.join(" ")}</small></> : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <div ref={zonaPanel} />
      {panel?.tipo === "revisar" && itemPanel?.lectura && itemPanel.archivo && (
        <FormularioDocumento key={itemPanel.id} ficha={panel.ficha}
          leido={{ archivo: itemPanel.archivo.b64, mime: itemPanel.archivo.mime, lectura: itemPanel.lectura.lectura,
            avisos: itemPanel.lectura.avisos, propuesta: itemPanel.lectura.propuesta }}
          onListo={(texto) => { cambiar(itemPanel.id, { estado: "guardada", guardadoComo: `${texto} · ${panel.ficha.cuenta.nombre}` }); setPanel(null); setAviso(texto); }}
          onCancelar={() => setPanel(null)} />
      )}

      {panel?.tipo === "alta" && itemPanel?.lectura && (
        <AltaDesdeLectura key={itemPanel.id} item={itemPanel} onCancelar={() => setPanel(null)}
          onListo={(cuenta, texto) => { cambiar(itemPanel.id, (i) => conCuentaNueva(i, cuenta)); setPanel(null); setAviso(`${texto} Ahora revisá la factura y guardala.`); }} />
      )}

      {panel?.tipo === "manual" && (
        panel.ficha ? (
          <FormularioDocumento key={panel.ficha.cuenta.id} ficha={panel.ficha} onCancelar={() => setPanel(null)}
            onListo={(texto) => { setPanel(null); setAviso(`${texto} · ${panel.ficha?.cuenta.nombre ?? ""}`); }} />
        ) : (
          <section className="adm-card cc-form-pago">
            <p className="adm-card-kicker">CARGA MANUAL</p>
            <label className="cc-mini">¿De quién es el comprobante? (nombre o CUIT)
              <input autoFocus value={busqueda} onChange={(e) => setBusqueda(e.target.value)} placeholder="Ej.: Viola o 20-12345678-6" />
            </label>
            {cuentasFiltradas.length > 0 && (
              <ul className="cc-pendientes">
                {cuentasFiltradas.map((c) => (
                  <li key={c.id}>
                    <span><strong>{c.nombre}</strong><br /><small>{ROLES_CC[c.rol] ?? c.rol}{c.cuit ? ` · CUIT ${c.cuit}` : ""}</small></span>
                    <button type="button" className="cc-link" onClick={() => void obtenerFichaCC(c.id)
                      .then((f) => setPanel({ tipo: "manual", ficha: f })).catch((e) => setAviso(mensaje(e, "No se pudo abrir la cuenta.")))}>Elegir</button>
                  </li>
                ))}
              </ul>
            )}
            {busqueda.trim().length >= 2 && cuentasFiltradas.length === 0 && <p className="cc-ayuda">No hay ninguna cuenta con ese nombre o CUIT.</p>}
            <div className="cc-obs-botones">
              <button type="button" className="cc-link" onClick={() => setPanel({ tipo: "altaManual" })}>+ Es nuevo: dar de alta</button>
              <button type="button" className="cc-link" onClick={() => setPanel(null)}>Cancelar</button>
            </div>
          </section>
        )
      )}
      {panel?.tipo === "altaManual" && (
        <FormularioAltaCuenta verSocios={false} onCancelar={() => setPanel({ tipo: "manual", ficha: null })}
          onListo={(cuentaId, texto) => { setAviso(texto); void obtenerFichaCC(cuentaId).then((f) => setPanel({ tipo: "manual", ficha: f }))
            .catch((e) => setAviso(mensaje(e, "No se pudo abrir la cuenta."))); }} />
      )}
    </div>
  );
}

/** Alta del proveedor (o cliente) con los datos leídos de la factura: CUIT y razón social. */
function AltaDesdeLectura({ item, onListo, onCancelar }: {
  item: ItemBandeja; onListo: (cuenta: { id: string; nombre: string; rol: string }, texto: string) => void; onCancelar: () => void;
}) {
  const t = item.lectura!.tercero;
  const [nombre, setNombre] = useState(t.nombre ?? "");
  const [rol, setRol] = useState(t.lado === "emitida" ? "cliente" : "proveedor");
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function guardar() {
    if (nombre.trim().length < 2) { setError("Escribí el nombre o razón social."); return; }
    setGuardando(true); setError(null);
    try {
      const r = await altaCuenta({ nombre: nombre.trim(), cuit: t.cuit, rol, condicionIva: null, telefono: null, email: null });
      onListo({ id: r.cuenta, nombre: r.nombre, rol }, r.terceroExistente
        ? `Ese CUIT ya estaba cargado como "${r.nombre}": se le agregó la cuenta de ${ROLES_CC[rol]?.toLowerCase() ?? rol}.`
        : `Cuenta creada: ${r.nombre} (${ROLES_CC[rol] ?? rol}).`);
    } catch (e) { setError(mensaje(e, "No se pudo crear la cuenta.")); }
    finally { setGuardando(false); }
  }
  return (
    <section className="adm-card cc-form-pago">
      <p className="adm-card-kicker">{rol === "cliente" ? "CLIENTE NUEVO" : "PROVEEDOR NUEVO"}</p>
      <p>El CUIT <strong>{t.cuit ?? "—"}</strong> no tiene cuenta todavía. Revisá los datos que se leyeron de la factura:</p>
      <div className="cc-form-fila">
        <label>Nombre o razón social <input maxLength={120} value={nombre} onChange={(e) => setNombre(e.target.value)} /></label>
        <label>Tipo de cuenta
          <select value={rol} onChange={(e) => setRol(e.target.value)}>
            {["proveedor", "cliente", "vinculada"].map((r) => <option key={r} value={r}>{ROLES_CC[r]}</option>)}
          </select>
        </label>
      </div>
      {!t.cuit && <p className="cc-obs-error">No se leyó un CUIT válido: conviene darlo de alta desde la carga manual, escribiendo el CUIT.</p>}
      <p className="cc-ayuda">Después podés completar teléfono, correo y condición de IVA.</p>
      <div className="cc-obs-botones">
        <button type="button" className="adm-soft-button" onClick={guardar} disabled={guardando || !t.cuit}>{guardando ? "Guardando…" : "Crear cuenta"}</button>
        <button type="button" className="cc-link" onClick={onCancelar} disabled={guardando}>Cancelar</button>
      </div>
      {error && <div className="cc-obs-error">{error}</div>}
    </section>
  );
}
