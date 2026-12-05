import { useEffect, useState } from "react";
import { dinero, ErrorCC, fechaCorta, numeroComprobante, obtenerEcheqsAPagar, type EcheqsAPagar } from "../cuentas-corrientes/cuentas-corrientes.api";
import { hoyISO } from "../cuentas-corrientes/resumen-cuenta";
import { proximoSabado, sumarDias } from "./pagos-a-vencer-fechas";
import "../cuentas-corrientes/CuentasCorrientes.css";

const DIAS = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];
const nombreDia = (iso: string) => DIAS[new Date(`${iso}T12:00:00Z`).getUTCDay()];

type Periodo = "7" | "sabado" | "15" | "30" | "otro";

/** Echeqs que emitimos, agrupados por día de cobro: qué sale de la cuenta y cuándo. Solo lectura. */
export default function PagosAVencer() {
  const hoy = hoyISO();
  const [periodo, setPeriodo] = useState<Periodo>("7");
  const [desde, setDesde] = useState(hoy);
  const [hasta, setHasta] = useState(sumarDias(hoy, 7));
  const [datos, setDatos] = useState<EcheqsAPagar | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [cargando, setCargando] = useState(true);

  function elegir(p: Periodo) {
    setPeriodo(p);
    if (p === "otro") return;
    setDesde(hoy);
    setHasta(p === "sabado" ? proximoSabado(hoy) : sumarDias(hoy, Number(p)));
  }

  useEffect(() => {
    if (!desde || !hasta || desde > hasta) return;
    let vigente = true;
    setCargando(true); setError(null);
    obtenerEcheqsAPagar(desde, hasta)
      .then((d) => { if (vigente) setDatos(d); })
      .catch((e) => { if (vigente) setError(e); })
      .finally(() => { if (vigente) setCargando(false); });
    return () => { vigente = false; };
  }, [desde, hasta]);

  const botones: Array<[Periodo, string]> = [["7", "Próximos 7 días"], ["sabado", `Hasta el sábado ${fechaCorta(proximoSabado(hoy)).slice(0, 5)}`],
    ["15", "15 días"], ["30", "30 días"], ["otro", "Elegir fechas"]];
  const maximoDia = datos ? Math.max(0, ...datos.dias.map((d) => d.total)) : 0;

  return (
    <div className="adm-stack">
      <section className="adm-card">
        <div className="adm-section-heading">
          <div>
            <p className="adm-card-kicker">PAGOS A VENCER</p>
            <h3>Echeqs que emitimos, por día de cobro</h3>
            <p>Lo que va a salir de la cuenta en cada fecha. Los echeqs anulados o rechazados no aparecen.</p>
          </div>
        </div>
        <div className="adm-filter-grid">
          {botones.map(([id, etiqueta]) => (
            <button key={id} type="button" className={periodo === id ? "adm-filter-button adm-filter-button-active" : "adm-filter-button"} onClick={() => elegir(id)}>{etiqueta}</button>
          ))}
        </div>
        {periodo === "otro" && (
          <div className="cc-resumen-fechas">
            <label>Desde <input type="date" value={desde} max={hasta} onChange={(e) => setDesde(e.target.value)} /></label>
            <label>Hasta <input type="date" value={hasta} min={desde} onChange={(e) => setHasta(e.target.value)} /></label>
          </div>
        )}
      </section>

      {error ? (
        <div className="message message-error">
          {error instanceof ErrorCC && error.estado === 403 ? "Para ver los pagos a vencer necesitás el permiso de ver Cuentas Corrientes."
            : error instanceof ErrorCC && error.codigo === "CC_NO_CONFIGURADO" ? "Cuentas Corrientes todavía no está habilitado en este entorno."
            : error instanceof Error ? error.message : "No se pudo cargar."}
        </div>
      ) : cargando && !datos ? <div className="adm-empty-card">Cargando…</div> : datos && (
        <>
          <section className="adm-summary-grid cc-resumen">
            <article className="adm-summary-card"><span>Total a pagar</span><strong className="cc-monto-negativo">{dinero(datos.total)}</strong>
              <p>Del {fechaCorta(datos.desde)} al {fechaCorta(datos.hasta)}.</p></article>
            <article className="adm-summary-card"><span>Echeqs</span><strong>{datos.echeqs.length}</strong><p>En {datos.dias.length} día{datos.dias.length === 1 ? "" : "s"} distintos.</p></article>
            {datos.dias.length > 0 && (
              <article className="adm-summary-card"><span>Día más cargado</span><strong>{dinero(maximoDia)}</strong>
                <p>{datos.dias.filter((d) => d.total === maximoDia).map((d) => `${nombreDia(d.fecha)} ${fechaCorta(d.fecha)}`).join(", ")}</p></article>
            )}
          </section>

          {datos.dias.length === 0 ? <div className="adm-empty-card">No hay echeqs para pagar en estas fechas.</div> : datos.dias.map((d) => (
            <section key={d.fecha} className="adm-card">
              <div className="adm-section-heading">
                <div>
                  <p className="adm-card-kicker">{d.fecha === hoy ? "HOY" : nombreDia(d.fecha).toUpperCase()}</p>
                  <h3>{nombreDia(d.fecha)} {fechaCorta(d.fecha)}</h3>
                  <p>{d.cantidad} echeq{d.cantidad === 1 ? "" : "s"}</p>
                </div>
                <strong className="cc-monto cc-monto-negativo">{dinero(d.total)}</strong>
              </div>
              <ul className="cc-pendientes">
                {datos.echeqs.filter((e) => e.fechaPago === d.fecha).map((e) => (
                  <li key={e.id}>
                    <span>
                      <strong>{e.nombre}</strong>{e.cuit ? ` · ${e.cuit}` : ""}<br />
                      <small>Echeq {e.numero}{e.banco ? ` · ${e.banco}` : ""}
                        {e.pagoNumero != null ? ` · ${e.importado ? `Pago ${e.pagoNumero}` : numeroComprobante("pago", e.pagoNumero)}` : ""}
                        {e.aceptado ? " · aceptado" : ""}</small>
                    </span>
                    <strong>{dinero(e.importe)}</strong>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </>
      )}
    </div>
  );
}
