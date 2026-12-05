import { useState } from "react";
import type { SeccionAdministracion, UsuarioSesion } from "./administracion.types";
import ResumenAdministracion from "./resumen/ResumenAdministracion";
import { permiteAccionUI } from "../../config/permisos-vista";
import TercerosLista from "./Terceros/TercerosLista";
import ProveedoresPorCompletar from "./Terceros/ProveedoresPorCompletar";
import PagosAVencer from "./PagosAVencer";
import ChequesRecibidos from "./ChequesRecibidos";
import DocumentosCarga from "./DocumentosCarga";
import "./Administracion.css";

type Props = { usuario: UsuarioSesion };

const SECCIONES: Array<{ id: SeccionAdministracion; etiqueta: string; abreviatura: string }> = [
  { id: "resumen", etiqueta: "Resumen", abreviatura: "R" },
  { id: "terceros", etiqueta: "Terceros", abreviatura: "T" },
  { id: "proveedoresPorCompletar", etiqueta: "Proveedores por completar", abreviatura: "PC" },
  { id: "documentos", etiqueta: "Documentos", abreviatura: "D" },
  { id: "cuentasCorrientes", etiqueta: "Cuentas corrientes", abreviatura: "CC" },
  { id: "pagosAVencer", etiqueta: "Pagos a vencer", abreviatura: "PV" },
  { id: "chequesRecibidos", etiqueta: "Cheques recibidos", abreviatura: "CR" },
  { id: "pagos", etiqueta: "Cobros y pagos", abreviatura: "$" },
  { id: "cheques", etiqueta: "Cheques", abreviatura: "CH" },
  { id: "bancos", etiqueta: "Bancos", abreviatura: "B" },
  { id: "configuracion", etiqueta: "Configuración", abreviatura: "A" },
];

function SeccionEnConstruccion({ titulo, descripcion }: { titulo: string; descripcion: string }) {
  return (
    <section className="adm-coming-card">
      <div className="adm-coming-icon">OPT</div>
      <p className="adm-card-kicker">ADMINISTRACIÓN V2</p>
      <h3>{titulo}</h3>
      <p>{descripcion}</p>
      <span>Se construirá sobre la nueva base administrativa.</span>
    </section>
  );
}

export default function Administracion({ usuario }: Props) {
  const [seccion, setSeccion] = useState<SeccionAdministracion>("resumen");
  const puede = (permiso: string) => permiteAccionUI(usuario, "ADMINISTRACION", permiso);
  const permisoSeccion: Partial<Record<SeccionAdministracion, string>> = {
    terceros: "administracion.ver", // Consultar terceros; gestionar se habilitará en su bloque.
    proveedoresPorCompletar: "administracion.ver",
    documentos: "administracion.gestionarDocumentos",
    pagos: "administracion.gestionarPagos",
    cheques: "administracion.gestionarCheques",
    bancos: "administracion.gestionarBancos",
    configuracion: "administracion.configurar",
  };
  const seccionPermitida = (id: SeccionAdministracion) => {
    if (id === "resumen") return puede("administracion.ver");
    // Los datos salen de Cuentas Corrientes: el servidor exige además el permiso de ver cuentas corrientes.
    if (id === "pagosAVencer" || id === "chequesRecibidos") return puede("administracion.ver");
    // Documentos guarda en Cuentas Corrientes: el servidor exige el permiso CARGAR de cuentas corrientes.
    if (id === "documentos") return puede("administracion.ver");
    // Cuentas corrientes es un módulo independiente; no exponemos su configuración aquí.
    if (id === "cuentasCorrientes") return false;
    return Boolean(permisoSeccion[id] && puede(permisoSeccion[id]!));
  };
  const seccionSegura = seccionPermitida(seccion) ? seccion : "resumen";

  function renderSeccion() {
    if (seccionSegura === "resumen") {
      return <ResumenAdministracion usuario={usuario} onIrATerceros={() => setSeccion("terceros")} onIrAProveedoresPorCompletar={() => setSeccion("proveedoresPorCompletar")} />;
    }
    if (seccionSegura === "terceros") return <TercerosLista puedeGestionar={puede("administracion.gestionarTerceros")} />;
    if (seccionSegura === "proveedoresPorCompletar") return <ProveedoresPorCompletar />;
    if (seccionSegura === "pagosAVencer") return <PagosAVencer />;
    if (seccionSegura === "chequesRecibidos") return <ChequesRecibidos />;
    if (seccionSegura === "documentos") return <DocumentosCarga />;

    const contenido = {
      cuentasCorrientes: { titulo: "Cuentas corrientes", descripcion: "Obligaciones, vencimientos, saldos y aplicaciones por tercero." },
      pagos: { titulo: "Cobros y pagos", descripcion: "Operaciones con múltiples medios y aplicación a obligaciones." },
      cheques: { titulo: "Cheques", descripcion: "Cartera, emisión, entrega, depósito, acreditación y rechazos." },
      bancos: { titulo: "Bancos", descripcion: "Cuentas, movimientos, comisiones, impuestos y conciliaciones." },
      configuracion: { titulo: "Configuración", descripcion: "Empresas, sucursales, usuarios, puntos de venta y ubicaciones." },
    } as const;

    return <SeccionEnConstruccion titulo={contenido[seccionSegura].titulo} descripcion={contenido[seccionSegura].descripcion} />;
  }

  return (
    <section className="adm-module">
      <div className="adm-module-title-row">
        <div>
          <p className="module-label adm-module-label">MÓDULO</p>
          <h2>Administración</h2>
          <p className="adm-module-subtitle">Gestión administrativa integral de {usuario.empresa || "la empresa"}.</p>
        </div>
        <span className="adm-version-chip">V2</span>
      </div>

      <nav className="adm-section-nav" aria-label="Secciones de administración">
        {SECCIONES.filter((item) => seccionPermitida(item.id)).map((item) => (
          <button key={item.id} className={seccionSegura === item.id ? "adm-section-button adm-section-button-active" : "adm-section-button"} type="button" onClick={() => setSeccion(item.id)}>
            <span>{item.abreviatura}</span><strong>{item.etiqueta}</strong>
          </button>
        ))}
      </nav>

      {renderSeccion()}
    </section>
  );
}
