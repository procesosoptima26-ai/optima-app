import { useEffect, useMemo, useState } from "react";
import { obtenerProveedoresPorCompletar } from "../administracion.api";
import type { MensajeAdministracion, ProveedorPorCompletar } from "../administracion.types";

/**
 * Proveedores que todavía tienen datos esenciales sin cargar (razón social, CUIT, IVA, teléfono).
 * Es una lista de consulta: para completar un proveedor se abre su ficha con el botón "Completar".
 */
export default function ProveedoresPorCompletar() {
  const [proveedores, setProveedores] = useState<ProveedorPorCompletar[]>([]);
  const [soloNombre, setSoloNombre] = useState(false);
  const [busqueda, setBusqueda] = useState("");
  const [cargando, setCargando] = useState(false);
  const [mensaje, setMensaje] = useState<MensajeAdministracion>(null);

  useEffect(() => {
    cargar();
  }, []);

  async function cargar() {
    try {
      setCargando(true);
      setMensaje(null);
      setProveedores(await obtenerProveedoresPorCompletar());
    } catch (error) {
      console.error("Error cargando proveedores por completar:", error);
      setMensaje({ tipo: "error", texto: error instanceof Error ? error.message : "No se pudieron cargar los proveedores." });
    } finally {
      setCargando(false);
    }
  }

  const cantidadSoloNombre = useMemo(() => proveedores.filter((p) => p.soloNombre).length, [proveedores]);

  const visibles = useMemo(() => {
    const texto = busqueda.trim().toLowerCase();
    return proveedores.filter((p) => (!soloNombre || p.soloNombre) && (!texto || p.nombre.toLowerCase().includes(texto)));
  }, [proveedores, soloNombre, busqueda]);

  return (
    <div className="adm-stack">
      <section className="adm-card">
        <div className="adm-section-heading">
          <div>
            <p className="adm-card-kicker">PROVEEDORES</p>
            <h3>Proveedores por completar</h3>
            <p>Proveedores con datos esenciales sin cargar. Los que se crean desde un formulario de producto nacen solo con el nombre.</p>
          </div>
          <button className="adm-soft-button" type="button" onClick={cargar} disabled={cargando}>Actualizar</button>
        </div>

        <div className="adm-filter-grid">
          <button className={!soloNombre ? "adm-filter-button adm-filter-button-active" : "adm-filter-button"} type="button" onClick={() => setSoloNombre(false)}>
            Todos ({proveedores.length})
          </button>
          <button className={soloNombre ? "adm-filter-button adm-filter-button-active" : "adm-filter-button"} type="button" onClick={() => setSoloNombre(true)}>
            Solo con el nombre ({cantidadSoloNombre})
          </button>
        </div>

        <input className="adm-search-input" value={busqueda} onChange={(event) => setBusqueda(event.target.value)} placeholder="Buscar proveedor por nombre..." />
      </section>

      {mensaje && <div className={`message message-${mensaje.tipo}`}>{mensaje.texto}</div>}

      {cargando ? (
        <div className="adm-empty-card">Cargando proveedores...</div>
      ) : visibles.length === 0 ? (
        <div className="adm-empty-card">{proveedores.length === 0 ? "No hay proveedores por completar. ¡Todo al día!" : "No hay proveedores para mostrar con este filtro."}</div>
      ) : (
        <section className="adm-third-party-list">
          {visibles.map((proveedor) => (
            <article className="adm-third-party-card" key={proveedor.id}>
              <div className="adm-third-party-main">
                <div className="adm-third-party-title-row">
                  <div><h4>{proveedor.nombre}</h4></div>
                  {proveedor.soloNombre && <span className="adm-inactive-chip">SOLO NOMBRE</span>}
                </div>
                <div className="adm-role-list">
                  {proveedor.faltantes.map((dato) => <strong key={dato}>Falta: {dato}</strong>)}
                </div>
              </div>

              {proveedor.enlace ? (
                <a className="adm-soft-button" href={proveedor.enlace} target="_blank" rel="noopener noreferrer">Completar</a>
              ) : (
                <button className="adm-soft-button" type="button" disabled title="No se pudo armar el enlace">Completar</button>
              )}
            </article>
          ))}
        </section>
      )}
    </div>
  );
}
