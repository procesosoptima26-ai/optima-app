import { useEffect, useMemo, useState } from "react";
import {
  aCentavos, aplicarSaldo, aTextoPesos, dinero, fechaCorta, numeroComprobante, obtenerCheques, registrarPago, TIPOS_CC,
  type ChequeRecibido,
  type FichaCC, type MedioCarga, type ResultadoPago,
} from "./cuentas-corrientes.api";
import { hoyISO } from "./resumen-cuenta";
import {
  armarAplicaciones, armarMedios, documentosAplicables, filaVacia, NOMBRE_MEDIO, proponer, type FilaMedio, type TipoMedio,
} from "./pagos-logica";

/** Editor de aplicaciones: lista de pendientes con importe editable y propuesta automática. */
export function EditorAplicaciones({ docs, monto, valores, onCambio, simple = false }: {
  docs: ReturnType<typeof documentosAplicables>; monto: number;
  valores: Record<string, string>; onCambio: (v: Record<string, string>) => void;
  /** Solo la lista con importes (sin "Proponer" ni "queda a favor"): la usa la compensación. */
  simple?: boolean;
}) {
  const aplicado = docs.reduce((s, d) => s + (aCentavos(valores[d.id] ?? "") ?? 0), 0);
  function proponerAhora() {
    const p = proponer(monto, docs);
    onCambio(Object.fromEntries(Object.entries(p).map(([k, v]) => [k, aTextoPesos(v)])));
  }
  if (!docs.length) return <p className="cc-ayuda">{simple ? "No hay comprobantes pendientes." : "No hay comprobantes pendientes para aplicar: todo queda como saldo a favor."}</p>;
  return (
    <div className="cc-aplicar">
      {!simple && <div className="cc-aplicar-encabezado">
        <strong>Comprobantes que cancela</strong>
        <button type="button" className="cc-link" onClick={proponerAhora} disabled={!monto}>Proponer: más viejos primero</button>
        <button type="button" className="cc-link" onClick={() => onCambio({})}>Limpiar</button>
      </div>}
      <div className="cc-aplicar-lista">
        {docs.map((d) => (
          <label key={d.id} className="cc-aplicar-fila">
            <span>{fechaCorta(d.fecha)} · {TIPOS_CC[d.tipo] ?? d.tipo}{d.numero ? ` ${d.numero}` : ""}</span>
            <small>pendiente {dinero(d.pendiente)}</small>
            <input inputMode="decimal" placeholder="0,00" value={valores[d.id] ?? ""}
              onChange={(e) => onCambio({ ...valores, [d.id]: e.target.value })} />
          </label>
        ))}
      </div>
      {!simple && <p className={aplicado > monto ? "cc-obs-error" : "cc-ayuda"}>
        Aplicado {dinero(aplicado)} de {dinero(monto)}{aplicado <= monto ? ` · queda a favor ${dinero(monto - aplicado)}` : " · ¡supera el total!"}
      </p>}
    </div>
  );
}

export function FormularioPago({ ficha, sentidoInicial, onListo, onCancelar }: {
  ficha: FichaCC; sentidoInicial: "cobro" | "pago"; onListo: (r: ResultadoPago) => void; onCancelar: () => void;
}) {
  const esSocio = ficha.cuenta.rol === "socio";
  const sucursales = ficha.sucursales ?? [];
  const [sentido, setSentido] = useState(sentidoInicial);
  const [fecha, setFecha] = useState(hoyISO());
  const [filas, setFilas] = useState<FilaMedio[]>([filaVacia(sucursales[0] ?? "")]);
  const [aplicaciones, setAplicaciones] = useState<Record<string, string>>({});
  const [observacion, setObservacion] = useState("");
  const [revisando, setRevisando] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cartera, setCartera] = useState<ChequeRecibido[] | null>(null);
  const usaCartera = filas.some((f) => f.tipo === "cartera");
  useEffect(() => {
    if (!usaCartera || cartera) return;
    obtenerCheques().then((l) => setCartera(l.cheques.filter((c) => c.estado === "en_cartera")))
      .catch(() => { setCartera([]); setError("No se pudo leer la cartera de cheques."); });
  }, [usaCartera, cartera]);

  const docs = useMemo(() => (esSocio ? [] : documentosAplicables(ficha, sentido)), [ficha, sentido, esSocio]);
  const total = filas.reduce((s, f) => s + (aCentavos(f.importe) ?? 0), 0);
  const cambiarFila = (i: number, cambio: Partial<FilaMedio>) => setFilas(filas.map((f, j) => (j === i ? { ...f, ...cambio } : f)));

  function revisar() {
    setError(null);
    if (!fecha || fecha > hoyISO()) { setError("La fecha no puede ser posterior a hoy."); return; }
    const medios = armarMedios(filas, sentido);
    if (typeof medios === "string") { setError(medios); return; }
    const apls = armarAplicaciones(aplicaciones, docs, total);
    if (typeof apls === "string") { setError(apls); return; }
    setRevisando(true);
  }
  async function confirmar() {
    const medios = armarMedios(filas, sentido);
    const apls = armarAplicaciones(aplicaciones, docs, total);
    if (typeof medios === "string" || typeof apls === "string") { setRevisando(false); return; }
    setGuardando(true); setError(null);
    try {
      const r = await registrarPago({ cuenta: ficha.cuenta.id, sentido, fecha, medios, aplicaciones: apls, observacion: observacion.trim() || null });
      onListo(r);
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo guardar."); setRevisando(false);
    } finally { setGuardando(false); }
  }

  const apls = armarAplicaciones(aplicaciones, docs, total);
  const aplicado = typeof apls === "string" ? 0 : apls.reduce((s, a) => s + a.importe, 0);

  return (
    <section className="adm-card cc-form-pago">
      <p className="adm-card-kicker">{sentido === "cobro" ? "REGISTRAR COBRO" : "REGISTRAR PAGO"}</p>
      {!revisando ? (
        <>
          <div className="cc-form-fila">
            {(ficha.cuenta.rol === "vinculada" || esSocio) && (
              <label>Tipo
                <select value={sentido} onChange={(e) => { setSentido(e.target.value as "cobro" | "pago"); setAplicaciones({}); }}>
                  <option value="cobro">Cobro (recibimos)</option><option value="pago">Pago (entregamos)</option>
                </select>
              </label>
            )}
            <label>Fecha <input type="date" value={fecha} max={hoyISO()} onChange={(e) => setFecha(e.target.value)} /></label>
          </div>

          <strong>Medios</strong>
          {filas.map((f, i) => (
            <div key={i} className="cc-medio">
              <select value={f.tipo} onChange={(e) => cambiarFila(i, { tipo: e.target.value as TipoMedio, cheque: "" })}>
                {(Object.keys(NOMBRE_MEDIO) as TipoMedio[]).filter((t) => t !== "cartera" || sentido === "pago")
                  .map((t) => <option key={t} value={t}>{NOMBRE_MEDIO[t]}</option>)}
              </select>
              <input inputMode="decimal" placeholder="Importe" value={f.importe} readOnly={f.tipo === "cartera"}
                onChange={(e) => cambiarFila(i, { importe: e.target.value })} />
              {f.tipo === "cartera" && (
                <select value={f.cheque ?? ""} onChange={(e) => {
                  const ch = cartera?.find((c) => c.id === e.target.value);
                  cambiarFila(i, { cheque: e.target.value, importe: ch ? aTextoPesos(ch.importe) : "" });
                }}>
                  <option value="">{cartera === null ? "Cargando cartera…" : cartera.length ? "Elegí el cheque…" : "No hay cheques en cartera"}</option>
                  {(cartera ?? []).filter((c) => c.id === f.cheque || !filas.some((g) => g.cheque === c.id)).map((c) => (
                    <option key={c.id} value={c.id}>{c.tipo === "echeq" ? "Echeq" : "Cheque"} {c.numero} · {c.banco} · {c.librador} · cobro {fechaCorta(c.fechaCobro)} · {dinero(c.importe)}</option>
                  ))}
                </select>
              )}
              {f.tipo === "efectivo" && (
                <select value={f.sucursal} onChange={(e) => cambiarFila(i, { sucursal: e.target.value })}>
                  <option value="">Sucursal…</option>{sucursales.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              )}
              {f.tipo === "transferencia" && <input placeholder="Nº de operación (si lo hay)" value={f.operacion} onChange={(e) => cambiarFila(i, { operacion: e.target.value })} />}
              {(f.tipo === "cheque" || f.tipo === "echeq") && (<>
                <input placeholder="Número" value={f.numero} onChange={(e) => cambiarFila(i, { numero: e.target.value })} />
                <input placeholder="Banco" value={f.banco} onChange={(e) => cambiarFila(i, { banco: e.target.value })} />
                {sentido === "cobro" && <input placeholder="Librador (quién lo emite)" value={f.librador} onChange={(e) => cambiarFila(i, { librador: e.target.value })} />}
                {sentido === "cobro" && (
                  <label className="cc-mini">Fecha de cobro <input type="date" value={f.fechaPago} onChange={(e) => cambiarFila(i, { fechaPago: e.target.value })} /></label>
                )}
                {sentido === "pago" && f.tipo === "echeq" && (
                  <label className="cc-mini">Fecha de pago <input type="date" value={f.fechaPago} min={fecha} onChange={(e) => cambiarFila(i, { fechaPago: e.target.value })} /></label>
                )}
              </>)}
              {f.tipo === "especie" && <input placeholder="Qué se entregó (ej. leña)" value={f.detalle} onChange={(e) => cambiarFila(i, { detalle: e.target.value })} />}
              {filas.length > 1 && <button type="button" className="cc-link" onClick={() => setFilas(filas.filter((_, j) => j !== i))}>Quitar</button>}
            </div>
          ))}
          <button type="button" className="cc-link" onClick={() => setFilas([...filas, filaVacia(sucursales[0] ?? "")])}>+ Agregar otro medio</button>
          <p className="cc-total-pago">Total: <strong>{dinero(total)}</strong></p>

          {esSocio ? <p className="cc-ayuda">En cuentas de socio los movimientos no se aplican a comprobantes: se compensan.</p>
            : <EditorAplicaciones docs={docs} monto={total} valores={aplicaciones} onCambio={setAplicaciones} />}

          <label className="cc-mini">Observación interna (opcional)
            <input maxLength={500} value={observacion} onChange={(e) => setObservacion(e.target.value)} />
          </label>
          <div className="cc-obs-botones">
            <button type="button" className="adm-soft-button" onClick={revisar} disabled={!total}>Revisar</button>
            <button type="button" className="cc-link" onClick={onCancelar}>Cancelar</button>
          </div>
        </>
      ) : (
        <div className="cc-revisar">
          <p><strong>{sentido === "cobro" ? "Cobro de" : "Pago a"} {ficha.cuenta.nombre}</strong> · {fechaCorta(fecha)}</p>
          <ul>{(armarMedios(filas, sentido) as MedioCarga[]).map((m, i) => <li key={i}>{NOMBRE_MEDIO[m.medio]}: {dinero(m.importe)}</li>)}</ul>
          <p>Total <strong>{dinero(total)}</strong> · aplicado a comprobantes {dinero(aplicado)} · queda a favor {dinero(total - aplicado)}</p>
          <p className="cc-ayuda">Al confirmar se guarda con número automático y ya no se puede modificar: solo anular con motivo.</p>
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

/** Aplicar el saldo a favor de un pago existente. */
export function FormularioAplicar({ ficha, pago, onListo, onCancelar }: {
  ficha: FichaCC; pago: { id: string; tipo: string; numero: string | null; pendiente: number; importado: boolean };
  onListo: (r: ResultadoPago) => void; onCancelar: () => void;
}) {
  const sentido = pago.tipo === "pago" ? "pago" : "cobro";
  const docs = useMemo(() => documentosAplicables(ficha, sentido), [ficha, sentido]);
  const [valores, setValores] = useState<Record<string, string>>(() =>
    Object.fromEntries(Object.entries(proponer(pago.pendiente, docs)).map(([k, v]) => [k, aTextoPesos(v)])));
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function guardar() {
    const apls = armarAplicaciones(valores, docs, pago.pendiente);
    if (typeof apls === "string") { setError(apls); return; }
    if (!apls.length) { setError("Indicá al menos un comprobante."); return; }
    setGuardando(true); setError(null);
    try { onListo(await aplicarSaldo(pago.id, apls)); }
    catch (e) { setError(e instanceof Error ? e.message : "No se pudo guardar."); }
    finally { setGuardando(false); }
  }
  const etiqueta = pago.importado ? `${TIPOS_CC[pago.tipo] ?? pago.tipo}${pago.numero ? ` ${pago.numero}` : ""}`
    : `${TIPOS_CC[pago.tipo] ?? pago.tipo} ${numeroComprobante(pago.tipo, pago.numero)}`;
  return (
    <section className="adm-card cc-form-pago">
      <p className="adm-card-kicker">APLICAR SALDO A FAVOR</p>
      <p>{etiqueta}: disponible <strong>{dinero(pago.pendiente)}</strong></p>
      <EditorAplicaciones docs={docs} monto={pago.pendiente} valores={valores} onCambio={setValores} />
      <div className="cc-obs-botones">
        <button type="button" className="adm-soft-button" onClick={guardar} disabled={guardando}>{guardando ? "Guardando…" : "Aplicar"}</button>
        <button type="button" className="cc-link" onClick={onCancelar} disabled={guardando}>Cancelar</button>
      </div>
      {error && <div className="cc-obs-error">{error}</div>}
    </section>
  );
}
