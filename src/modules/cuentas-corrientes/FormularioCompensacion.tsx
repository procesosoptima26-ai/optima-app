import { useEffect, useMemo, useState } from "react";
import {
  aCentavos, aTextoPesos, dinero, fechaCorta, obtenerFichaCC, registrarCompensacion,
  type FichaCC, type ResultadoCompensacion,
} from "./cuentas-corrientes.api";
import { hoyISO } from "./resumen-cuenta";
import { armarAplicaciones, documentosAplicables, proponer } from "./pagos-logica";
import { EditorAplicaciones } from "./FormularioPago";

/** Compensar facturas de venta contra facturas de compra del mismo tercero (cliente que también es proveedor). */
export function FormularioCompensacion({ ficha, onListo, onCancelar }: {
  ficha: FichaCC; onListo: (r: ResultadoCompensacion) => void; onCancelar: () => void;
}) {
  const [otra, setOtra] = useState<FichaCC | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fecha, setFecha] = useState(hoyISO());
  const [ventas, setVentas] = useState<Record<string, string>>({});
  const [compras, setCompras] = useState<Record<string, string>>({});
  const [observacion, setObservacion] = useState("");
  const [revisando, setRevisando] = useState(false);
  const [guardando, setGuardando] = useState(false);

  useEffect(() => {
    if (!ficha.contraparte) return;
    let vigente = true;
    obtenerFichaCC(ficha.contraparte.id).then((f) => { if (vigente) setOtra(f); })
      .catch((e) => { if (vigente) setError(e instanceof Error ? e.message : "No se pudo abrir la otra cuenta."); });
    return () => { vigente = false; };
  }, [ficha.contraparte]);

  const cliente = ficha.cuenta.rol === "cliente" ? ficha : otra;
  const proveedor = ficha.cuenta.rol === "proveedor" ? ficha : otra;
  // Ventas: lo que nos debe (se cancela como un cobro). Compras: lo que le debemos (se cancela como un pago).
  const docsVentas = useMemo(() => (cliente ? documentosAplicables(cliente, "cobro") : []), [cliente]);
  const docsCompras = useMemo(() => (proveedor ? documentosAplicables(proveedor, "pago") : []), [proveedor]);
  const totalVentas = docsVentas.reduce((s, d) => s + d.pendiente, 0);
  const totalCompras = docsCompras.reduce((s, d) => s + d.pendiente, 0);
  const maximo = Math.min(totalVentas, totalCompras);
  const sumar = (v: Record<string, string>) => Object.values(v).reduce((s, t) => s + (aCentavos(t) ?? 0), 0);
  const sumaVentas = sumar(ventas), sumaCompras = sumar(compras);

  function proponerTodo(monto = maximo) {
    const a = (p: Record<string, number>) => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, aTextoPesos(v)]));
    setVentas(a(proponer(monto, docsVentas))); setCompras(a(proponer(monto, docsCompras)));
  }

  function armar() {
    if (!cliente || !proveedor) return "Todavía se están cargando las dos cuentas.";
    if (!fecha || fecha > hoyISO()) return "La fecha no puede ser posterior a hoy.";
    const av = armarAplicaciones(ventas, docsVentas, Number.MAX_SAFE_INTEGER);
    if (typeof av === "string") return av;
    const ac = armarAplicaciones(compras, docsCompras, Number.MAX_SAFE_INTEGER);
    if (typeof ac === "string") return ac;
    if (!av.length || !ac.length) return "Elegí al menos una factura de cada lado.";
    if (sumaVentas !== sumaCompras) return `Los dos lados tienen que sumar lo mismo: ventas ${dinero(sumaVentas)}, compras ${dinero(sumaCompras)}.`;
    return { cuentaCliente: cliente.cuenta.id, cuentaProveedor: proveedor.cuenta.id, fecha, aplicacionesCliente: av,
      aplicacionesProveedor: ac, observacion: observacion.trim() || null };
  }
  const pedido = armar();

  async function confirmar() {
    if (typeof pedido === "string") { setRevisando(false); setError(pedido); return; }
    setGuardando(true); setError(null);
    try { onListo(await registrarCompensacion(pedido)); }
    catch (e) { setError(e instanceof Error ? e.message : "No se pudo guardar."); setRevisando(false); }
    finally { setGuardando(false); }
  }

  if (!ficha.contraparte) return null;
  return (
    <section className="adm-card cc-form-pago">
      <p className="adm-card-kicker">COMPENSAR</p>
      {!otra && !error ? <p>Cargando la otra cuenta…</p> : !revisando ? (
        <>
          <p>Se cancelan entre sí facturas que <strong>{ficha.cuenta.nombre}</strong> nos debe y facturas que le debemos, por el mismo importe.
            Se puede compensar hasta <strong>{dinero(maximo)}</strong>.</p>
          <div className="cc-form-fila">
            <label>Fecha <input type="date" value={fecha} max={hoyISO()} onChange={(e) => setFecha(e.target.value)} /></label>
          </div>
          <div className="cc-obs-botones">
            <button type="button" className="cc-link" onClick={() => proponerTodo()} disabled={!maximo}>Proponer: compensar lo máximo, más viejas primero</button>
            <button type="button" className="cc-link" onClick={() => { setVentas({}); setCompras({}); }}>Limpiar</button>
          </div>
          <div className="cc-compensar-lados">
            <div>
              <strong>Nos debe (ventas) · {dinero(sumaVentas)}</strong>
              <EditorAplicaciones simple docs={docsVentas} monto={sumaVentas} valores={ventas} onCambio={setVentas} />
            </div>
            <div>
              <strong>Le debemos (compras) · {dinero(sumaCompras)}</strong>
              <EditorAplicaciones simple docs={docsCompras} monto={sumaCompras} valores={compras} onCambio={setCompras} />
            </div>
          </div>
          <p className={sumaVentas === sumaCompras ? "cc-ayuda" : "cc-obs-error"}>
            Ventas {dinero(sumaVentas)} · Compras {dinero(sumaCompras)}{sumaVentas === sumaCompras ? "" : " · tienen que ser iguales"}
          </p>
          <label className="cc-mini">Observación (opcional, sale en el comprobante)
            <input maxLength={500} value={observacion} onChange={(e) => setObservacion(e.target.value)} />
          </label>
          <div className="cc-obs-botones">
            <button type="button" className="adm-soft-button" onClick={() => { setError(null); if (typeof pedido === "string") setError(pedido); else setRevisando(true); }}
              disabled={!sumaVentas}>Revisar</button>
            <button type="button" className="cc-link" onClick={onCancelar}>Cancelar</button>
          </div>
        </>
      ) : typeof pedido !== "string" && (
        <div className="cc-revisar">
          <p><strong>Compensación con {ficha.cuenta.nombre}</strong> · {fechaCorta(fecha)} · <strong>{dinero(sumaVentas)}</strong></p>
          <p>Baja lo que nos debe en {dinero(sumaVentas)} y lo que le debemos en {dinero(sumaCompras)}. El comprobante sale con número COMP.</p>
          <p className="cc-ayuda">Al confirmar ya no se puede modificar: solo anular con motivo (vuelven a quedar pendientes las facturas de los dos lados).</p>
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
