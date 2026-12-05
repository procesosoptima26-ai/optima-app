import { useEffect, useState } from "react";
import {
  accionCheque, dinero, ErrorCC, ESTADOS_CHEQUE, fechaCorta, numeroComprobante, obtenerCheques,
  type ChequeRecibido, type ListaCheques,
} from "../cuentas-corrientes/cuentas-corrientes.api";
import "../cuentas-corrientes/CuentasCorrientes.css";

type Filtro = "cartera" | "hoy" | "semana" | "porVencer" | "vencidos" | "depositados" | "todos";
const plural = (n: number, uno: string, varios: string) => `${n} ${n === 1 ? uno : varios}`;

/** Cheques y echeqs que nos dieron los clientes: qué depositar, qué vence y en qué estado está cada uno. */
export default function ChequesRecibidos() {
  const [datos, setDatos] = useState<ListaCheques | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [filtro, setFiltro] = useState<Filtro>("cartera");
  const [recarga, setRecarga] = useState(0);
  const [aviso, setAviso] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState<string | null>(null);

  useEffect(() => {
    let vigente = true;
    obtenerCheques().then((d) => { if (vigente) setDatos(d); }).catch((e) => { if (vigente) setError(e); });
    return () => { vigente = false; };
  }, [recarga]);

  if (error) {
    return <div className="message message-error">{error instanceof ErrorCC && error.estado === 403
      ? "Para ver los cheques recibidos necesitás el permiso de ver Cuentas Corrientes."
      : error instanceof ErrorCC && error.codigo === "CC_NO_CONFIGURADO" ? "Cuentas Corrientes todavía no está habilitado en este entorno."
      : error instanceof Error ? error.message : "No se pudo cargar."}</div>;
  }
  if (!datos) return <div className="adm-empty-card">Cargando cheques…</div>;

  const { hoy, avisos } = datos;
  const en7 = (() => { const d = new Date(`${hoy}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + 7); return d.toISOString().slice(0, 10); })();
  const cartera = datos.cheques.filter((c) => c.estado === "en_cartera");
  const visibles: Record<Filtro, ChequeRecibido[]> = {
    cartera,
    hoy: cartera.filter((c) => c.fechaCobro <= hoy && c.vence >= hoy),
    semana: cartera.filter((c) => c.fechaCobro > hoy && c.fechaCobro <= en7),
    porVencer: cartera.filter((c) => c.vence >= hoy && c.vence <= en7),
    vencidos: cartera.filter((c) => c.vence < hoy),
    depositados: datos.cheques.filter((c) => c.estado === "depositado"),
    todos: datos.cheques,
  };
  const lista = visibles[filtro];

  async function hacer(c: ChequeRecibido, accion: "depositar" | "acreditar" | "rechazar" | "volver_cartera") {
    let cuerpo: Parameters<typeof accionCheque>[0];
    if (accion === "depositar" || accion === "acreditar") {
      const fecha = window.prompt(`Fecha de ${accion === "depositar" ? "depósito" : "acreditación"} (AAAA-MM-DD):`, hoy);
      if (fecha === null) return;
      cuerpo = { accion, cheque: c.id, fecha: fecha.trim() };
    } else {
      const motivo = window.prompt(accion === "rechazar" ? "Motivo del rechazo (ej. sin fondos):" : "¿Por qué vuelve a la cartera?");
      if (motivo === null) return;
      cuerpo = { accion, cheque: c.id, motivo: motivo.trim() };
    }
    setOcupado(c.id); setAviso(null);
    try {
      await accionCheque(cuerpo);
      setAviso(accion === "rechazar"
        ? `Cheque ${c.numero} marcado como rechazado. Si el cliente tiene que volver a pagarlo, cargale una nota de débito en su cuenta.`
        : `Cheque ${c.numero}: ${accion === "depositar" ? "depositado" : accion === "acreditar" ? "acreditado" : "volvió a la cartera"}.`);
      setRecarga((n) => n + 1);
    } catch (e) { setAviso(e instanceof Error ? e.message : "No se pudo guardar."); }
    finally { setOcupado(null); }
  }

  const tarjetas: Array<{ id: Filtro; titulo: string; a: { cantidad: number; total: number }; texto: string; clase?: string }> = [
    { id: "hoy", titulo: "Para depositar hoy", a: avisos.paraDepositarHoy, texto: "Ya llegó su fecha y todavía no vencieron." },
    { id: "porVencer", titulo: "Vencen en una semana", a: avisos.porVencer7, clase: "cc-monto-revisar",
      texto: avisos.porVencer7.cantidad ? `Tenés ${plural(avisos.porVencer7.cantidad, "cheque que vence", "cheques que vencen")} en los próximos 7 días.` : "Ninguno vence esta semana." },
    { id: "semana", titulo: "Llegan esta semana", a: avisos.proximos7, texto: "Se podrán depositar en los próximos 7 días." },
    { id: "vencidos", titulo: "Vencidos sin depositar", a: avisos.vencidos, clase: "cc-monto-negativo", texto: "Pasaron más de 30 días desde su fecha." },
  ];

  return (
    <div className="adm-stack">
      {avisos.porVencer7.cantidad > 0 && (
        <div className="cc-aviso-revisar">
          Tenés {plural(avisos.porVencer7.cantidad, "cheque que vence", "cheques que vencen")} en una semana, por {dinero(avisos.porVencer7.total)}. Depositalos antes de que pasen los 30 días.
        </div>
      )}
      <section className="adm-summary-grid cc-resumen">
        {tarjetas.map((t) => (
          <button key={t.id} type="button" className="adm-summary-card cc-tarjeta-boton" onClick={() => setFiltro(t.id)}>
            <span>{t.titulo}</span><strong className={t.clase}>{dinero(t.a.total)}</strong>
            <p>{plural(t.a.cantidad, "cheque", "cheques")}. {t.texto}</p>
          </button>
        ))}
      </section>

      <section className="adm-card">
        <div className="adm-section-heading">
          <div>
            <p className="adm-card-kicker">CHEQUES RECIBIDOS</p>
            <h3>Cartera de cheques y echeqs</h3>
            <p>En cartera: {dinero(avisos.enCartera.total)} ({plural(avisos.enCartera.cantidad, "cheque", "cheques")}) · depositados sin acreditar: {dinero(avisos.depositados.total)}.
              Entran solos al registrar un cobro con cheque o echeq.</p>
          </div>
        </div>
        <div className="adm-filter-grid">
          {([["cartera", "En cartera"], ["hoy", "Para depositar"], ["porVencer", "Vencen pronto"], ["vencidos", "Vencidos"],
            ["depositados", "Depositados"], ["todos", "Todos (90 días)"]] as Array<[Filtro, string]>).map(([id, etiqueta]) => (
            <button key={id} type="button" className={filtro === id ? "adm-filter-button adm-filter-button-active" : "adm-filter-button"}
              onClick={() => setFiltro(id)}>{etiqueta}</button>
          ))}
        </div>
        {aviso && <div className="cc-guardado"><span>{aviso}</span></div>}
      </section>

      {lista.length === 0 ? <div className="adm-empty-card">No hay cheques para mostrar con este filtro.</div> : (
        <section className="adm-card">
          <ul className="cc-pendientes">
            {lista.map((c) => {
              const vencido = c.estado === "en_cartera" && c.vence < hoy;
              const porVencer = c.estado === "en_cartera" && !vencido && c.vence <= en7;
              return (
                <li key={c.id} className={vencido ? "cc-vencida" : undefined}>
                  <span>
                    <strong>{c.tipo === "echeq" ? "Echeq" : "Cheque"} {c.numero}</strong> · {c.banco} · {c.librador}<br />
                    <small>De {c.cliente}{c.cobroNumero != null ? ` (${numeroComprobante("cobro", c.cobroNumero)})` : ""} · cobro {fechaCorta(c.fechaCobro)} ·
                      {" "}{vencido ? <strong>vencido el {fechaCorta(c.vence)}</strong> : porVencer ? <strong className="cc-monto-revisar">vence el {fechaCorta(c.vence)}</strong> : `vence el ${fechaCorta(c.vence)}`}
                      {" "}· <span className="cc-etiqueta">{ESTADOS_CHEQUE[c.estado] ?? c.estado}</span>
                      {c.entregadoA ? ` a ${c.entregadoA}` : ""}{c.depositadoEn ? ` · depositado el ${fechaCorta(c.depositadoEn)}` : ""}
                      {c.acreditadoEn ? ` · acreditado el ${fechaCorta(c.acreditadoEn)}` : ""}{c.motivo && ["rechazado", "anulado"].includes(c.estado) ? ` · ${c.motivo}` : ""}</small>
                    {datos.puedeCargar && (
                      <span className="cc-obs-acciones cc-acciones-pago cc-acciones-cheque">
                        {c.estado === "en_cartera" && <button type="button" className="cc-link" disabled={ocupado === c.id} onClick={() => void hacer(c, "depositar")}>Marcar depositado</button>}
                        {c.estado === "depositado" && <button type="button" className="cc-link" disabled={ocupado === c.id} onClick={() => void hacer(c, "acreditar")}>Marcar acreditado</button>}
                        {c.estado === "depositado" && <button type="button" className="cc-link" disabled={ocupado === c.id} onClick={() => void hacer(c, "volver_cartera")}>Volver a cartera</button>}
                        {["en_cartera", "depositado", "entregado"].includes(c.estado) && (
                          <button type="button" className="cc-link cc-link-peligro" disabled={ocupado === c.id} onClick={() => void hacer(c, "rechazar")}>Marcar como rechazado</button>
                        )}
                      </span>
                    )}
                  </span>
                  <strong>{dinero(c.importe)}</strong>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
