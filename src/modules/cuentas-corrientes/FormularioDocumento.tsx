import { useMemo, useState, type ChangeEvent } from "react";
import {
  aCentavos, altaCuenta, leerFotoComprobante, type PropuestaFoto, anularDocumento, aplicarNotaCredito, aTextoPesos, cambiarEspera, cargarDocumento, dinero, fechaCorta,
  ROLES_CC, TIPOS_CC, type FichaCC, type MovimientoCC,
} from "./cuentas-corrientes.api";
import { hoyISO } from "./resumen-cuenta";
import { leerQrDeFoto, prepararFoto } from "./foto-comprobante";
import { armarAplicaciones, documentosAplicables, proponer } from "./pagos-logica";
import { EditorAplicaciones } from "./FormularioPago";
import {
  armarDesglose, CAMPOS_DESGLOSE, CATEGORIAS, completarIva21, efectoDe, ES_FACTURA, ES_NOTA, ladoPorRol, LLEVA_NUMERO_FISCAL,
  normalizarNumero, problemaCuit, TIPOS_POR_ROL, type CampoDesglose, type Rol,
} from "./documentos-logica";

const mensaje = (e: unknown, porDefecto: string) => (e instanceof Error ? e.message : porDefecto);
const RECIBIDOS = ["factura_recibida", "remito_recibido", "comprobante_recibido"];

/** Las notas de crédito cancelan comprobantes del lado contrario, igual que un cobro (emitida) o un pago (recibida). */
const sentidoDeNC = (efecto: number) => (efecto === -1 ? "cobro" : "pago");

/** Cargar un comprobante: factura, remito, nota de crédito/débito, préstamo o gasto por cuenta. */
export function FormularioDocumento({ ficha, onListo, onCancelar }: {
  ficha: FichaCC; onListo: (texto: string) => void; onCancelar: () => void;
}) {
  const rol = ficha.cuenta.rol as Rol;
  const tipos = TIPOS_POR_ROL[rol] ?? [];
  const sucursales = ficha.sucursales ?? [];
  const [tipo, setTipo] = useState(tipos[0] ?? "");
  const [ladoElegido, setLadoElegido] = useState<"emitida" | "recibida" | "">("");
  const [numero, setNumero] = useState("");
  const [fecha, setFecha] = useState(hoyISO());
  const [sucursal, setSucursal] = useState("");
  const [importeTexto, setImporteTexto] = useState("");
  const [desglose, setDesglose] = useState<Partial<Record<CampoDesglose, string>>>({});
  const [categoria, setCategoria] = useState("");
  const [vencimiento, setVencimiento] = useState("");
  const [foto, setFoto] = useState<string | null>(null);
  const [lectura, setLectura] = useState<Record<string, unknown> | null>(null);
  const [leyendo, setLeyendo] = useState(false);
  const [avisosFoto, setAvisosFoto] = useState<string[]>([]);
  const [observacion, setObservacion] = useState("");
  const [aplicaciones, setAplicaciones] = useState<Record<string, string>>({});
  const [revisando, setRevisando] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const nota = ES_NOTA(tipo);
  const lado = nota ? (ladoPorRol(rol) ?? (ladoElegido || null)) : null;
  const efecto = efectoDe(tipo, lado);
  const importe = aCentavos(importeTexto) ?? 0;
  const conDesglose = LLEVA_NUMERO_FISCAL(tipo);
  const docsNC = useMemo(() => (tipo === "nota_credito" && efecto ? documentosAplicables(ficha, sentidoDeNC(efecto)) : []),
    [ficha, tipo, efecto]);

  function cambiarTipo(t: string) {
    setTipo(t); setAplicaciones({}); setError(null);
    if (!LLEVA_NUMERO_FISCAL(t)) setDesglose({});
    if (!RECIBIDOS.includes(t)) setCategoria("");
  }

  /** Pone en el formulario lo que propuso la lectura (QR + IA). La persona revisa todo antes de guardar. */
  function aplicarPropuesta(p: PropuestaFoto) {
    if (p.tipo && tipos.includes(p.tipo)) { setTipo(p.tipo); setAplicaciones({}); }
    if (p.lado && !ladoPorRol(rol)) setLadoElegido(p.lado);
    if (p.numero) setNumero(p.numero);
    if (p.fecha && p.fecha <= hoyISO()) setFecha(p.fecha);
    if (p.vencimiento) setVencimiento(p.vencimiento);
    if (p.importe) setImporteTexto(aTextoPesos(p.importe));
    const d: Partial<Record<CampoDesglose, string>> = {};
    for (const [k, v] of Object.entries(p.desglose)) if (v) d[k as CampoDesglose] = aTextoPesos(v);
    setDesglose(d);
    if (p.categoria) setCategoria(p.categoria);
  }
  async function elegirFoto(e: ChangeEvent<HTMLInputElement>) {
    const archivo = e.target.files?.[0];
    e.target.value = "";
    if (!archivo) return;
    setLeyendo(true); setError(null); setAvisosFoto([]);
    let b64: string;
    try { b64 = await prepararFoto(archivo); }
    catch (err) { setLeyendo(false); setError(mensaje(err, "No se pudo abrir la foto.")); return; }
    setFoto(b64); setLectura(null);
    try {
      const qr = await leerQrDeFoto(archivo);
      const r = await leerFotoComprobante(ficha.cuenta.id, b64, qr);
      aplicarPropuesta(r.propuesta);
      setLectura(r.lectura);
      setAvisosFoto(r.avisos);
    } catch (err) {
      setAvisosFoto([`${mensaje(err, "No se pudo leer la foto.")} Completá los datos a mano; la foto se guarda igual con el comprobante.`]);
    } finally { setLeyendo(false); }
  }

  /** Arma el pedido; devuelve un mensaje si falta algo. */
  function armar() {
    if (!tipo) return "Elegí el tipo de comprobante.";
    if (nota && !lado) return "Indicá si la nota la emitimos nosotros o la recibimos.";
    if (!fecha || fecha > hoyISO()) return "La fecha no puede ser posterior a hoy.";
    if (!importe) return "Escribí el importe total.";
    if (vencimiento && tipo !== "nota_credito" && vencimiento < fecha) return "El vencimiento no puede ser anterior a la fecha del comprobante.";
    let num: string | null = numero.trim() || null;
    if (LLEVA_NUMERO_FISCAL(tipo)) {
      num = normalizarNumero(numero);
      if (!num) return "El número tiene que tener la forma punto de venta-número, por ejemplo 0003-00040227.";
    }
    const d = conDesglose ? armarDesglose(desglose, importe) : null;
    if (typeof d === "string") return d;
    if (ES_FACTURA(tipo) && !d) return "Las facturas necesitan el desglose de impuestos (podés usar \"Completar con IVA 21%\").";
    const apls = tipo === "nota_credito" ? armarAplicaciones(aplicaciones, docsNC, importe) : [];
    if (typeof apls === "string") return apls;
    return { cuenta: ficha.cuenta.id, tipo, lado, numero: num, fecha, sucursal: sucursal || null, importe,
      desglose: d as Record<string, number> | null, categoria: categoria || null, observacion: observacion.trim() || null, aplicaciones: apls,
      vencimiento: tipo !== "nota_credito" && vencimiento ? vencimiento : null, foto, lecturaIa: foto ? lectura : null };
  }
  const pedido = armar();

  function revisar() {
    setError(null);
    if (typeof pedido === "string") { setError(pedido); return; }
    setRevisando(true);
  }
  async function confirmar() {
    if (typeof pedido === "string") { setRevisando(false); setError(pedido); return; }
    setGuardando(true); setError(null);
    try {
      const r = await cargarDocumento(pedido);
      onListo(`Guardado: ${TIPOS_CC[tipo] ?? tipo}${pedido.numero ? ` ${pedido.numero}` : ""} por ${dinero(importe)}` +
        (r.aplicado ? ` · aplicado ${dinero(r.aplicado)}` : ""));
    } catch (e) {
      setError(mensaje(e, "No se pudo guardar.")); setRevisando(false);
    } finally { setGuardando(false); }
  }

  const ok = typeof pedido === "string" ? null : pedido;
  const aplicadoNC = ok ? ok.aplicaciones.reduce((s, a) => s + a.importe, 0) : 0;
  const leyendaEfecto = efecto === 1 ? `${ficha.cuenta.nombre} nos debe ${dinero(importe)} más`
    : efecto === -1 ? `le debemos ${dinero(importe)} más a ${ficha.cuenta.nombre}` : "";

  return (
    <section className="adm-card cc-form-pago">
      <p className="adm-card-kicker">CARGAR COMPROBANTE</p>
      {!revisando ? (
        <>
          <div className="cc-foto-carga">
            <label className={leyendo ? "adm-soft-button cc-deshabilitado" : "adm-soft-button"}>
              {leyendo ? "Leyendo la foto…" : foto ? "Cambiar foto" : "📷 Cargar con foto"}
              <input type="file" accept="image/*" capture="environment" hidden disabled={leyendo} onChange={(e) => void elegirFoto(e)} />
            </label>
            {foto && <img className="cc-foto-miniatura" src={`data:image/jpeg;base64,${foto}`} alt="Foto del comprobante" />}
            {foto && !leyendo && <button type="button" className="cc-link" onClick={() => { setFoto(null); setLectura(null); setAvisosFoto([]); }}>Quitar foto</button>}
            {!foto && !leyendo && <span className="cc-ayuda">Sacale una foto a la factura: OPTIMA lee el QR y la IA completa el formulario. Vos revisás antes de guardar.</span>}
          </div>
          {avisosFoto.length > 0 && (
            <div className="cc-aviso-revisar"><strong>Revisá antes de guardar:</strong>
              <ul>{avisosFoto.map((a, i) => <li key={i}>{a}</li>)}</ul>
            </div>
          )}
          {foto && !leyendo && avisosFoto.length === 0 && <p className="cc-ayuda">Datos completados desde la foto. Revisalos antes de guardar.</p>}
          <div className="cc-form-fila">
            <label>Tipo
              <select value={tipo} onChange={(e) => cambiarTipo(e.target.value)}>
                {tipos.map((t) => <option key={t} value={t}>{TIPOS_CC[t] ?? t}</option>)}
              </select>
            </label>
            {nota && !ladoPorRol(rol) && (
              <label>¿Quién la hizo?
                <select value={ladoElegido} onChange={(e) => { setLadoElegido(e.target.value as "emitida" | "recibida" | ""); setAplicaciones({}); }}>
                  <option value="">Elegí…</option>
                  <option value="emitida">La emitimos nosotros</option>
                  <option value="recibida">La recibimos de {ficha.cuenta.nombre}</option>
                </select>
              </label>
            )}
            <label>Número {LLEVA_NUMERO_FISCAL(tipo) ? "" : "(opcional)"}
              <input value={numero} placeholder={LLEVA_NUMERO_FISCAL(tipo) ? "0003-00040227" : ""} maxLength={40}
                onChange={(e) => setNumero(e.target.value)} onBlur={() => { const n = normalizarNumero(numero); if (n && LLEVA_NUMERO_FISCAL(tipo)) setNumero(n); }} />
            </label>
            <label>Fecha <input type="date" value={fecha} max={hoyISO()} onChange={(e) => setFecha(e.target.value)} /></label>
            {tipo !== "nota_credito" && (
              <label>Vencimiento (opcional) <input type="date" value={vencimiento} min={fecha} onChange={(e) => setVencimiento(e.target.value)} /></label>
            )}
            <label>Importe total <input inputMode="decimal" placeholder="0,00" value={importeTexto} onChange={(e) => setImporteTexto(e.target.value)} /></label>
            {sucursales.length > 0 && (
              <label>Sucursal (opcional)
                <select value={sucursal} onChange={(e) => setSucursal(e.target.value)}>
                  <option value="">—</option>{sucursales.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </label>
            )}
            {RECIBIDOS.includes(tipo) && (
              <label>Categoría (opcional)
                <select value={categoria} onChange={(e) => setCategoria(e.target.value)}>
                  <option value="">—</option>{Object.entries(CATEGORIAS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </label>
            )}
          </div>

          {conDesglose && (
            <div className="cc-desglose">
              <div className="cc-aplicar-encabezado">
                <strong>Desglose de impuestos {ES_FACTURA(tipo) ? "(obligatorio)" : "(opcional)"}</strong>
                <button type="button" className="cc-link" disabled={!importe}
                  onClick={() => { const d = completarIva21(importe); setDesglose({ subtotal: aTextoPesos(d.subtotal), iva_21: aTextoPesos(d.iva_21) }); }}>
                  Completar con IVA 21%
                </button>
                <button type="button" className="cc-link" onClick={() => setDesglose({})}>Limpiar</button>
              </div>
              <div className="cc-desglose-campos">
                {CAMPOS_DESGLOSE.map(([k, nombre]) => (
                  <label key={k} className="cc-mini">{nombre}
                    <input inputMode="decimal" placeholder="0,00" value={desglose[k] ?? ""} onChange={(e) => setDesglose({ ...desglose, [k]: e.target.value })} />
                  </label>
                ))}
              </div>
              <p className="cc-ayuda">Tiene que sumar exacto el total. Sirve después para el libro de IVA.</p>
            </div>
          )}

          {tipo === "nota_credito" && efecto && (
            <EditorAplicaciones docs={docsNC} monto={importe} valores={aplicaciones} onCambio={setAplicaciones} />
          )}

          <label className="cc-mini">Observación (opcional)
            <input maxLength={500} value={observacion} onChange={(e) => setObservacion(e.target.value)}
              placeholder={tipo === "nota_credito" ? "Ej.: mercadería cobrada y no retirada" : ""} />
          </label>
          <div className="cc-obs-botones">
            <button type="button" className="adm-soft-button" onClick={revisar} disabled={!importe}>Revisar</button>
            <button type="button" className="cc-link" onClick={onCancelar}>Cancelar</button>
          </div>
        </>
      ) : ok && (
        <div className="cc-revisar">
          <p><strong>{TIPOS_CC[tipo] ?? tipo}{ok.numero ? ` ${ok.numero}` : ""}</strong>{lado ? ` (${lado === "emitida" ? "emitida por nosotros" : "recibida"})` : ""} · {fechaCorta(fecha)}</p>
          <p>Total <strong>{dinero(importe)}</strong>{ok.vencimiento ? ` · vence el ${fechaCorta(ok.vencimiento)}` : ""}{ok.sucursal ? ` · ${ok.sucursal}` : ""}{ok.categoria ? ` · ${CATEGORIAS[ok.categoria]}` : ""}</p>
          {ok.desglose && (
            <ul>{CAMPOS_DESGLOSE.filter(([k]) => ok.desglose?.[k]).map(([k, n]) => <li key={k}>{n}: {dinero(ok.desglose![k])}</li>)}</ul>
          )}
          {tipo === "nota_credito" && <p>Aplicado a comprobantes {dinero(aplicadoNC)} · queda disponible {dinero(importe - aplicadoNC)}</p>}
          <p>Después de guardarlo, {leyendaEfecto}.</p>
          {foto && <p className="cc-ayuda">La foto se guarda junto con el comprobante.</p>}
          <p className="cc-ayuda">Al confirmar ya no se puede modificar: solo anular con motivo.</p>
          <div className="cc-obs-botones">
            <button type="button" className="adm-soft-button" onClick={confirmar} disabled={guardando}>{guardando ? "Guardando…" : "Confirmar y guardar"}</button>
            <button type="button" className="cc-link" onClick={() => setRevisando(false)} disabled={guardando}>Volver a editar</button>
          </div>
        </div>
      )}
      {error && <div className="cc-obs-error">{error}</div>}
    </section>
  );
}

/** Aplicar lo que le queda disponible a una nota de crédito ya cargada. */
export function FormularioAplicarNC({ ficha, nc, onListo, onCancelar }: {
  ficha: FichaCC; nc: MovimientoCC; onListo: (texto: string) => void; onCancelar: () => void;
}) {
  const docs = useMemo(() => documentosAplicables(ficha, sentidoDeNC(nc.efecto)), [ficha, nc.efecto]);
  const [valores, setValores] = useState<Record<string, string>>(() =>
    Object.fromEntries(Object.entries(proponer(nc.pendiente, docs)).map(([k, v]) => [k, aTextoPesos(v)])));
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function guardar() {
    const apls = armarAplicaciones(valores, docs, nc.pendiente);
    if (typeof apls === "string") { setError(apls); return; }
    if (!apls.length) { setError("Indicá al menos un comprobante."); return; }
    setGuardando(true); setError(null);
    try {
      const r = await aplicarNotaCredito(nc.id, apls);
      onListo(`Nota de crédito${nc.numero ? ` ${nc.numero}` : ""} aplicada · le queda disponible ${dinero(r.disponible)}`);
    } catch (e) { setError(mensaje(e, "No se pudo guardar.")); }
    finally { setGuardando(false); }
  }
  return (
    <section className="adm-card cc-form-pago">
      <p className="adm-card-kicker">APLICAR NOTA DE CRÉDITO</p>
      <p>Nota de crédito{nc.numero ? ` ${nc.numero}` : ""}: disponible <strong>{dinero(nc.pendiente)}</strong></p>
      <EditorAplicaciones docs={docs} monto={nc.pendiente} valores={valores} onCambio={setValores} />
      <div className="cc-obs-botones">
        <button type="button" className="adm-soft-button" onClick={guardar} disabled={guardando}>{guardando ? "Guardando…" : "Aplicar"}</button>
        <button type="button" className="cc-link" onClick={onCancelar} disabled={guardando}>Cancelar</button>
      </div>
      {error && <div className="cc-obs-error">{error}</div>}
    </section>
  );
}

/** Poner un comprobante en espera (con motivo) o sacarlo de la espera. */
export function PanelEspera({ mov, etiqueta, onListo, onCancelar }: {
  mov: MovimientoCC; etiqueta: string; onListo: (texto: string) => void; onCancelar: () => void;
}) {
  const [motivo, setMotivo] = useState("");
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const poner = !mov.enEspera;
  async function guardar() {
    if (poner && motivo.trim().length < 5) { setError("Indicá el motivo (al menos 5 caracteres)."); return; }
    setGuardando(true); setError(null);
    try {
      await cambiarEspera(mov.id, poner, poner ? motivo.trim() : null);
      onListo(poner ? `${etiqueta} quedó en espera.` : `${etiqueta} salió de la espera.`);
    } catch (e) { setError(mensaje(e, "No se pudo guardar.")); }
    finally { setGuardando(false); }
  }
  return (
    <section className="adm-card cc-form-pago">
      <p className="adm-card-kicker">{poner ? "PONER EN ESPERA" : "QUITAR DE LA ESPERA"}</p>
      <p><strong>{etiqueta}</strong>{poner ? " — sigue sumando en el saldo, pero queda marcado para no reclamarlo mientras tanto." : mov.motivoEspera ? ` — motivo: ${mov.motivoEspera}` : ""}</p>
      {poner && (
        <label className="cc-mini">Motivo
          <input maxLength={300} value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Ej.: falta la nota de crédito del proveedor" />
        </label>
      )}
      <div className="cc-obs-botones">
        <button type="button" className="adm-soft-button" onClick={guardar} disabled={guardando}>{guardando ? "Guardando…" : poner ? "Poner en espera" : "Quitar de la espera"}</button>
        <button type="button" className="cc-link" onClick={onCancelar} disabled={guardando}>Cancelar</button>
      </div>
      {error && <div className="cc-obs-error">{error}</div>}
    </section>
  );
}

/** Anulación guiada: muestra qué se desaplica antes de pedir el motivo. */
export function PanelAnularDocumento({ mov, etiqueta, etiquetaDe, onListo, onCancelar }: {
  mov: MovimientoCC; etiqueta: string; etiquetaDe: Map<string, string>; onListo: (texto: string) => void; onCancelar: () => void;
}) {
  const [motivo, setMotivo] = useState("");
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const esNC = mov.tipo === "nota_credito";
  async function anular() {
    if (motivo.trim().length < 5) { setError("El motivo tiene que tener al menos 5 caracteres."); return; }
    setGuardando(true); setError(null);
    try {
      const r = await anularDocumento(mov.id, motivo.trim());
      onListo(`${etiqueta} anulado.` + (r.desaplicadas ? ` Se desaplicaron ${r.desaplicadas} imputación${r.desaplicadas === 1 ? "" : "es"} por ${dinero(r.importeDesaplicado)}.` : ""));
    } catch (e) { setError(mensaje(e, "No se pudo anular.")); }
    finally { setGuardando(false); }
  }
  return (
    <section className="adm-card cc-form-pago cc-panel-peligro">
      <p className="adm-card-kicker">ANULAR COMPROBANTE</p>
      <p><strong>{etiqueta}</strong> por {dinero(mov.importe)}. Deja de sumar en el saldo y no se puede deshacer.</p>
      {mov.aplicaciones.length > 0 ? (
        <>
          <p>{esNC ? "Esta nota de crédito está aplicada a estos comprobantes, que vuelven a quedar pendientes:"
            : "Este comprobante está cancelado (total o parcialmente) con lo siguiente, que vuelve a quedar como saldo a favor para aplicar a otro:"}</p>
          <ul>{mov.aplicaciones.map((a) => <li key={a.id}>{etiquetaDe.get(a.id) ?? "otro movimiento"}: {dinero(a.importe)}</li>)}</ul>
        </>
      ) : <p className="cc-ayuda">No tiene cobros, pagos ni notas de crédito aplicados.</p>}
      <label className="cc-mini">Motivo (queda registrado, también en cada desaplicación)
        <input maxLength={300} value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Ej.: factura cargada dos veces" />
      </label>
      <div className="cc-obs-botones">
        <button type="button" className="adm-soft-button cc-boton-peligro" onClick={anular} disabled={guardando}>{guardando ? "Anulando…" : "Anular definitivamente"}</button>
        <button type="button" className="cc-link" onClick={onCancelar} disabled={guardando}>Cancelar</button>
      </div>
      {error && <div className="cc-obs-error">{error}</div>}
    </section>
  );
}

/** Alta de una cuenta nueva. Si el CUIT ya existe, se usa ese mismo tercero con el rol nuevo. */
export function FormularioAltaCuenta({ verSocios, onListo, onCancelar }: {
  verSocios: boolean; onListo: (cuentaId: string, texto: string) => void; onCancelar: () => void;
}) {
  const [nombre, setNombre] = useState("");
  const [cuit, setCuit] = useState("");
  const [rol, setRol] = useState("cliente");
  const [condicionIva, setCondicionIva] = useState("");
  const [telefono, setTelefono] = useState("");
  const [email, setEmail] = useState("");
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const problema = problemaCuit(cuit);
  const roles = Object.keys(ROLES_CC).filter((r) => r !== "socio" || verSocios);
  async function guardar() {
    if (nombre.trim().length < 2) { setError("Escribí el nombre o razón social."); return; }
    if (problema) { setError(problema); return; }
    setGuardando(true); setError(null);
    try {
      const r = await altaCuenta({ nombre: nombre.trim(), cuit: cuit.replace(/[\s.-]/g, "") || null, rol,
        condicionIva: condicionIva || null, telefono: telefono.trim() || null, email: email.trim() || null });
      onListo(r.cuenta, r.terceroExistente
        ? `Ese CUIT ya estaba cargado como "${r.nombre}": se le agregó la cuenta de ${ROLES_CC[rol]?.toLowerCase() ?? rol}.`
        : `Cuenta creada: ${r.nombre} (${ROLES_CC[rol] ?? rol}).`);
    } catch (e) { setError(mensaje(e, "No se pudo crear la cuenta.")); }
    finally { setGuardando(false); }
  }
  return (
    <section className="adm-card cc-form-pago">
      <p className="adm-card-kicker">NUEVA CUENTA</p>
      <div className="cc-form-fila">
        <label>Nombre o razón social <input maxLength={120} value={nombre} onChange={(e) => setNombre(e.target.value)} /></label>
        <label>CUIT <input inputMode="numeric" maxLength={13} value={cuit} placeholder="30-12345678-9" onChange={(e) => setCuit(e.target.value)} /></label>
        <label>Tipo de cuenta
          <select value={rol} onChange={(e) => setRol(e.target.value)}>
            {roles.map((r) => <option key={r} value={r}>{ROLES_CC[r]}</option>)}
          </select>
        </label>
        <label>Condición frente al IVA (opcional)
          <select value={condicionIva} onChange={(e) => setCondicionIva(e.target.value)}>
            <option value="">—</option>
            {["Responsable inscripto", "Monotributo", "Exento", "Consumidor final"].map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>
        <label>Teléfono (opcional) <input maxLength={40} value={telefono} onChange={(e) => setTelefono(e.target.value)} /></label>
        <label>Correo (opcional) <input type="email" maxLength={120} value={email} onChange={(e) => setEmail(e.target.value)} /></label>
      </div>
      {cuit && problema && <p className="cc-obs-error">{problema}</p>}
      <p className="cc-ayuda">Si el CUIT ya está cargado (por ejemplo, un proveedor que también es cliente), se usa ese mismo tercero y se le agrega esta cuenta.</p>
      <div className="cc-obs-botones">
        <button type="button" className="adm-soft-button" onClick={guardar} disabled={guardando}>{guardando ? "Guardando…" : "Crear cuenta"}</button>
        <button type="button" className="cc-link" onClick={onCancelar} disabled={guardando}>Cancelar</button>
      </div>
      {error && <div className="cc-obs-error">{error}</div>}
    </section>
  );
}
