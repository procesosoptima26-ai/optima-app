import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent } from "react";
import {
  agruparPedido,
  enlaceWhatsApp,
  filtrarCompras,
  mensajesPedidoWhatsApp,
  numeroWhatsApp,
  pedidoACsv,
  proveedoresDisponibles,
  SIN_PROVEEDOR,
  textoAviso,
  textoCriterio,
  textoDiasAlcanza,
  textoPedidoReal,
  textoStock,
  textoVencimiento,
  type ItemCompra,
  type ItemRiesgo,
} from "./compras";

/**
 * Compras sugeridas (solo administradores, solo lectura).
 * Para qué sirve: ver qué conviene comprar en la sucursal, ordenado por urgencia,
 * filtrar por proveedor para armar cada pedido y bajarlo a Excel. Calcula con las
 * ventas de los últimos 60 días, el stock actual y el pack de compra de cada producto.
 * No modifica nada: solo consulta.
 */

type UsuarioCompras = { nombre: string; sucursal: string; sucursalId?: string };

type Resumen = {
  productosEvaluados: number;
  productosFueraDeLista: number;
  excluidos: number;
  conSugerencia: number;
  discontinuados?: number;
  ventaMuyLenta?: number;
  pocasUnidades?: number;
  enRiesgoDeVencer?: number;
  unidadesVencidas?: number;
  unidadesPorVencer?: number;
};

type Discontinuado = { productoId: string; codigo: string; nombre: string; stock: number; ventaDiaria: number };

type Respuesta = {
  ok?: boolean;
  error?: string;
  preparando?: boolean;
  diasListos?: number;
  diasTotal?: number;
  hoy?: string;
  hayPacks?: boolean;
  resumen?: Resumen;
  items?: ItemCompra[];
  telefonosProveedores?: Record<string, string>;
  discontinuadosConMovimiento?: Discontinuado[];
  ventaMuyLenta?: ItemCompra[];
  pocasUnidades?: ItemCompra[];
  enRiesgo?: ItemRiesgo[];
};

const ESPERA_ENTRE_CONSULTAS_MS = 2000;

function formatear(n: number): string {
  return (Math.round(n * 10) / 10).toString().replace(".", ",");
}

export default function ComprasSugeridas({ usuario }: { usuario: UsuarioCompras }) {
  const [items, setItems] = useState<ItemCompra[]>([]);
  const [resumen, setResumen] = useState<Resumen | null>(null);
  const [discontinuados, setDiscontinuados] = useState<Discontinuado[]>([]);
  const [lentos, setLentos] = useState<ItemCompra[]>([]);
  const [pocas, setPocas] = useState<ItemCompra[]>([]);
  const [enRiesgo, setEnRiesgo] = useState<ItemRiesgo[]>([]);
  const [hoy, setHoy] = useState("");
  const [telefonos, setTelefonos] = useState<Record<string, string>>({});
  const [copiado, setCopiado] = useState("");
  const [cargando, setCargando] = useState(false);
  const [progreso, setProgreso] = useState<{ listos: number; total: number } | null>(null);
  const [error, setError] = useState("");
  const [proveedor, setProveedor] = useState("");
  const [texto, setTexto] = useState("");
  const [soloAvisos, setSoloAvisos] = useState(false);
  // Cada carga tiene un número; si el usuario cambia de sucursal o sale, las respuestas viejas se descartan.
  const cargaActual = useRef(0);
  // Puntos de la pantalla a los que saltan los contadores (así no hay que bajar a mano).
  const refResumen = useRef<HTMLDivElement>(null);
  const refPedido = useRef<HTMLDivElement>(null);
  const refLentos = useRef<HTMLDivElement>(null);
  const refDiscontinuados = useRef<HTMLDivElement>(null);
  const refRiesgo = useRef<HTMLDivElement>(null);
  const refPocas = useRef<HTMLDivElement>(null);

  function irA(ref: { current: HTMLElement | null }) {
    ref.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  const cargar = useCallback(async () => {
    const numero = ++cargaActual.current;
    setCargando(true);
    setError("");
    setProgreso(null);
    try {
      for (let intento = 0; intento < 60; intento++) {
        const respuesta = await fetch(
          `/api/movimientos?accion=compras_sugeridas&sucursal=${encodeURIComponent(usuario.sucursalId || usuario.sucursal)}`,
        );
        if (numero !== cargaActual.current) return;
        let datos: Respuesta = {};
        try {
          datos = (await respuesta.json()) as Respuesta;
        } catch {
          // No era JSON: se informa con el mensaje de abajo.
        }
        if (!respuesta.ok || datos.ok === false) {
          throw new Error(datos.error || "No se pudieron calcular las compras sugeridas.");
        }
        if (datos.preparando) {
          setProgreso({ listos: datos.diasListos ?? 0, total: datos.diasTotal ?? 60 });
          await new Promise((r) => setTimeout(r, ESPERA_ENTRE_CONSULTAS_MS));
          if (numero !== cargaActual.current) return;
          continue;
        }
        setItems(datos.items ?? []);
        setTelefonos(datos.telefonosProveedores ?? {});
        setDiscontinuados(datos.discontinuadosConMovimiento ?? []);
        setLentos(datos.ventaMuyLenta ?? []);
        setPocas(datos.pocasUnidades ?? []);
        setEnRiesgo(datos.enRiesgo ?? []);
        setResumen(datos.resumen ?? null);
        setHoy(datos.hoy ?? "");
        setProgreso(null);
        return;
      }
      throw new Error("Está tardando más de lo normal. Probá actualizar en un minuto.");
    } catch (e) {
      if (numero !== cargaActual.current) return;
      setError(e instanceof Error ? e.message : "No se pudieron calcular las compras sugeridas.");
      setProgreso(null);
    } finally {
      if (numero === cargaActual.current) setCargando(false);
    }
  }, [usuario.sucursalId, usuario.sucursal]);

  useEffect(() => {
    setItems([]);
    setTelefonos({});
    setDiscontinuados([]);
    setLentos([]);
    setPocas([]);
    setEnRiesgo([]);
    setResumen(null);
    setProveedor("");
    void cargar();
    return () => {
      cargaActual.current++;
    };
  }, [cargar]);

  const proveedores = useMemo(() => proveedoresDisponibles(items), [items]);
  const filtrados = useMemo(
    () => filtrarCompras(items, { proveedor, texto, soloConAvisos: soloAvisos }),
    [items, proveedor, texto, soloAvisos],
  );
  const grupos = useMemo(() => agruparPedido(filtrados, proveedor || undefined), [filtrados, proveedor]);

  function descargar() {
    const blob = new Blob([pedidoACsv(grupos)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const enlace = document.createElement("a");
    const quien = proveedor ? proveedor.replace(/\s+/g, "-").toLowerCase() : "todos";
    enlace.href = url;
    enlace.download = `compras-${usuario.sucursal.replace(/\s+/g, "-").toLowerCase()}-${quien}-${hoy || "hoy"}.csv`;
    document.body.appendChild(enlace);
    enlace.click();
    document.body.removeChild(enlace);
    URL.revokeObjectURL(url);
  }

  function abrirWhatsApp(proveedorNombre: string, mensaje: string) {
    const numero = numeroWhatsApp(telefonos[proveedorNombre]);
    window.open(enlaceWhatsApp(numero, mensaje), "_blank", "noopener,noreferrer");
  }

  async function copiarPedido(proveedorNombre: string, mensajes: string[]) {
    try {
      await navigator.clipboard.writeText(mensajes.join("\n\n"));
      setCopiado(proveedorNombre);
      window.setTimeout(() => setCopiado((actual) => (actual === proveedorNombre ? "" : actual)), 3000);
    } catch {
      setCopiado("fallo:" + proveedorNombre);
      window.setTimeout(() => setCopiado(""), 3000);
    }
  }

  return (
    <section className="mov-card mov-stock-card">
      <div className="mov-stock-header">
        <div>
          <span>COMPRAS</span>
          <h3>Compras sugeridas</h3>
          <p>
            Qué conviene comprar en {usuario.sucursal}, según el ritmo de ventas (últimos 60 y 30 días), el stock, el pack
            de cada producto, los días que conviene cubrir según el tipo de producto y la temporada. Es una sugerencia: la
            decisión es tuya.
          </p>
        </div>
        <button type="button" className="mov-refresh-button" onClick={() => void cargar()} disabled={cargando}>
          {cargando ? "Calculando..." : "Actualizar"}
        </button>
      </div>

      {progreso && (
        <div className="mov-empty" role="status">
          Preparando los datos de ventas ({progreso.listos} de {progreso.total} días). La primera vez tarda un
          poco; después es inmediato. No cierres esta pantalla.
        </div>
      )}

      {error && <div className="mov-empty" role="alert">{error}</div>}

      {!error && !progreso && resumen && (
        <>
          <div className="mov-stock-summary" ref={refResumen}>
            <button type="button" className="compras-contador" onClick={() => irA(refPedido)}>
              <span>Para comprar</span><strong>{items.length}</strong><em>ver lista ↓</em>
            </button>
            <div><span>Con estos filtros</span><strong>{filtrados.length}</strong></div>
            <div><span>Productos evaluados</span><strong>{resumen.productosEvaluados}</strong></div>
            {(resumen.ventaMuyLenta ?? 0) > 0 && (
              <button type="button" className="compras-contador" onClick={() => irA(refLentos)}>
                <span>Venta muy lenta</span><strong>{resumen.ventaMuyLenta}</strong><em>ver lista ↓</em>
              </button>
            )}
            {(resumen.pocasUnidades ?? 0) > 0 && (
              <button type="button" className="compras-contador" onClick={() => irA(refPocas)}>
                <span>Faltan pocas unidades</span><strong>{resumen.pocasUnidades}</strong><em>ver lista ↓</em>
              </button>
            )}
            {(resumen.enRiesgoDeVencer ?? 0) > 0 && (
              <button type="button" className="compras-contador" onClick={() => irA(refRiesgo)}>
                <span>Vencidos / por vencer</span><strong>{resumen.enRiesgoDeVencer}</strong><em>ver lista ↓</em>
              </button>
            )}
            {(resumen.discontinuados ?? 0) > 0 && (
              discontinuados.length > 0 ? (
                <button type="button" className="compras-contador" onClick={() => irA(refDiscontinuados)}>
                  <span>Discontinuados</span><strong>{resumen.discontinuados}</strong><em>ver lista ↓</em>
                </button>
              ) : (
                <div><span>Discontinuados</span><strong>{resumen.discontinuados}</strong></div>
              )
            )}
          </div>

          <div className="mov-stock-filters">
            <label className="mov-field">
              Proveedor
              <select value={proveedor} onChange={(e: ChangeEvent<HTMLSelectElement>) => setProveedor(e.target.value)}>
                <option value="">Todos</option>
                {proveedores.map((p) => <option key={p} value={p}>{p}</option>)}
              </select>
            </label>
            <label className="mov-field">
              Buscar producto o código
              <input value={texto} onChange={(e: ChangeEvent<HTMLInputElement>) => setTexto(e.target.value)} placeholder="Ej: queso o 1005" />
            </label>
            <label className="mov-field compras-check">
              <input type="checkbox" checked={soloAvisos} onChange={(e: ChangeEvent<HTMLInputElement>) => setSoloAvisos(e.target.checked)} />
              Solo los que tienen avisos
            </label>
          </div>

          {resumen.conSugerencia === 0 && <div className="mov-empty">Con los datos actuales no hay nada para comprar.</div>}
          {resumen.conSugerencia > 0 && filtrados.length === 0 && <div className="mov-empty">No hay productos con estos filtros.</div>}

          <div ref={refPedido} className="compras-ancla" />
          {grupos.map((g) => (
            <div key={g.proveedor} className="compras-grupo">
              <h4>{g.proveedor} <small>({g.items.length} productos · {formatear(g.unidades)} u.)</small></h4>
              {g.proveedor !== SIN_PROVEEDOR && (() => {
                const mensajes = mensajesPedidoWhatsApp(g, usuario.sucursal);
                const tel = telefonos[g.proveedor];
                return (
                  <div className="mov-header-actions">
                    {mensajes.map((m, k) => (
                      <button key={k} type="button" className="mov-refresh-button" onClick={() => abrirWhatsApp(g.proveedor, m)}>
                        Enviar por WhatsApp{mensajes.length > 1 ? ` (${k + 1} de ${mensajes.length})` : ""}
                      </button>
                    ))}
                    <button type="button" className="mov-refresh-button" onClick={() => void copiarPedido(g.proveedor, mensajes)}>
                      {copiado === g.proveedor ? "¡Copiado!" : copiado === "fallo:" + g.proveedor ? "No se pudo copiar" : "Copiar pedido"}
                    </button>
                    <small>
                      {tel
                        ? `Abre el chat con ${tel}. Revisá el mensaje antes de enviarlo.`
                        : "No tiene teléfono cargado: en WhatsApp elegís el contacto."}
                    </small>
                  </div>
                );
              })()}
              <div className="mov-history">
                {g.items.map((i) => (
                  <article key={`${g.proveedor}-${i.productoId}`} className="mov-history-item">
                    <div>
                      <strong>{i.nombre}</strong>
                      <span>Código {i.codigo} · Pack {formatear(i.multiplo)} · Vende {formatear(i.ventaDiaria)} por día</span>
                      <p>{textoStock(i)} ({textoDiasAlcanza(i)}) · Objetivo {formatear(i.objetivo)} u.</p>
                      {textoVencimiento(i) && <p className="compras-aviso">{textoVencimiento(i)}</p>}
                      <p>{textoPedidoReal(i)}</p>
                      <p>{textoCriterio(i)}</p>
                      {i.avisos.map((a) => <small key={a} className="compras-aviso">{textoAviso(a)}</small>)}
                    </div>
                    <div className="mov-status mov-status-pending compras-pedir">
                      Pedir<br /><strong>{formatear(i.sugerido)}</strong>
                    </div>
                  </article>
                ))}
              </div>
            </div>
          ))}

          {lentos.length > 0 && (
            <div className="compras-grupo" ref={refLentos}>
              <h4>Venta muy lenta <small>({lentos.length} · no están en el pedido; pedilos solo si querés tenerlos)</small></h4>
              <button type="button" className="compras-volver" onClick={() => irA(refResumen)}>↑ Volver al resumen</button>
              <div className="mov-history">
                {lentos.map((i) => (
                  <article key={`lento-${i.productoId}`} className="mov-history-item">
                    <div>
                      <strong>{i.nombre}</strong>
                      <span>Código {i.codigo} · {i.proveedores.length > 0 ? i.proveedores.join(" / ") : "(sin proveedor)"}</span>
                      <p>Vendió {formatear(i.unidadesVendidas)} u. en 60 días · Stock {formatear(i.stock)} u.</p>
                      <p>{textoPedidoReal(i)}</p>
                    </div>
                  </article>
                ))}
              </div>
            </div>
          )}

          {pocas.length > 0 && (
            <div className="compras-grupo" ref={refPocas}>
              <h4>
                Faltan pocas unidades{" "}
                <small>({pocas.length} · rotan y el stock se acaba pronto, pero faltan 1 o 2 u. y no llegan al pedido mínimo de 3; pedilos con otro pedido si querés)</small>
              </h4>
              <button type="button" className="compras-volver" onClick={() => irA(refResumen)}>↑ Volver al resumen</button>
              <div className="mov-history">
                {pocas.map((i) => (
                  <article key={`pocas-${i.productoId}`} className="mov-history-item">
                    <div>
                      <strong>{i.nombre}</strong>
                      <span>Código {i.codigo} · {i.proveedores.length > 0 ? i.proveedores.join(" / ") : "(sin proveedor)"} · Vende {formatear(i.ventaDiaria)} por día</span>
                      <p>{textoStock(i)} ({textoDiasAlcanza(i)}) · Faltan {formatear(i.necesidadReal)} u. para llegar al objetivo</p>
                    </div>
                  </article>
                ))}
              </div>
            </div>
          )}

          {enRiesgo.length > 0 && (
            <div className="compras-grupo" ref={refRiesgo}>
              <h4>
                Stock vencido o en riesgo de vencer{" "}
                <small>
                  ({enRiesgo.length} productos · {formatear(resumen.unidadesVencidas ?? 0)} u. vencidas · {formatear(resumen.unidadesPorVencer ?? 0)} u.
                  que no se alcanzan a vender; no cuentan como stock para comprar)
                </small>
              </h4>
              <button type="button" className="compras-volver" onClick={() => irA(refResumen)}>↑ Volver al resumen</button>
              <div className="mov-history">
                {enRiesgo.map((i) => (
                  <article key={`riesgo-${i.productoId}`} className="mov-history-item">
                    <div>
                      <strong>{i.nombre}</strong>
                      <span>Código {i.codigo} · {i.proveedores.length > 0 ? i.proveedores.join(" / ") : "(sin proveedor)"} · Vende {formatear(i.ventaDiaria)} por día</span>
                      <p>{textoStock(i)}</p>
                      <p className="compras-aviso">{textoVencimiento(i)}</p>
                    </div>
                  </article>
                ))}
              </div>
            </div>
          )}

          {discontinuados.length > 0 && (
            <div className="compras-grupo" ref={refDiscontinuados}>
              <h4>Marcados como discontinuados, pero con stock o ventas <small>({discontinuados.length} · no se piden; revisá si siguen)</small></h4>
              <button type="button" className="compras-volver" onClick={() => irA(refResumen)}>↑ Volver al resumen</button>
              <div className="mov-history">
                {discontinuados.map((d) => (
                  <article key={`disc-${d.productoId}`} className="mov-history-item">
                    <div>
                      <strong>{d.nombre}</strong>
                      <span>Código {d.codigo} · Vende {formatear(d.ventaDiaria)} por día</span>
                      <p>Stock {formatear(d.stock)} u.</p>
                      <small className="compras-aviso">{textoAviso("DISCONTINUADO")}</small>
                    </div>
                  </article>
                ))}
              </div>
            </div>
          )}

          <div className="mov-header-actions">
            {grupos.length > 0 && (
              <button type="button" className="mov-refresh-button" onClick={descargar}>
                Descargar pedido (Excel)
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
