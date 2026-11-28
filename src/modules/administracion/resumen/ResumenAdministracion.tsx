import { useEffect, useState } from "react";
import { obtenerProveedoresPorCompletar } from "../administracion.api";
import type { UsuarioSesion } from "../administracion.types";

type Props = {
  usuario: UsuarioSesion;
  onIrATerceros: () => void;
  onIrAProveedoresPorCompletar: () => void;
};

const INDICADORES = [
  { etiqueta: "Total a cobrar", valor: "Próximamente", detalle: "Obligaciones de clientes pendientes." },
  { etiqueta: "Total a pagar", valor: "Próximamente", detalle: "Obligaciones con proveedores pendientes." },
  { etiqueta: "Cheques por vencer", valor: "Próximamente", detalle: "Alertas y vencimientos próximos." },
  { etiqueta: "Movimientos bancarios", valor: "Próximamente", detalle: "Actividad bancaria pendiente de conciliación." },
];

export default function ResumenAdministracion({ usuario, onIrATerceros, onIrAProveedoresPorCompletar }: Props) {
  // Cantidad de proveedores con datos esenciales sin cargar (null = todavía no se sabe o no se pudo consultar).
  const [porCompletar, setPorCompletar] = useState<number | null>(null);

  useEffect(() => {
    let activo = true;
    obtenerProveedoresPorCompletar()
      .then((lista) => { if (activo) setPorCompletar(lista.length); })
      .catch(() => { if (activo) setPorCompletar(null); });
    return () => { activo = false; };
  }, []);

  return (
    <div className="adm-stack">
      <section className="adm-welcome-card">
        <div>
          <p className="adm-card-kicker">RESUMEN GENERAL</p>
          <h3>{usuario.empresa || "Administración"}</h3>
          <p>Este será el centro operativo de documentos, cuentas corrientes, pagos, cheques y bancos.</p>
        </div>

        <button className="adm-primary-button" type="button" onClick={onIrATerceros}>
          Ver terceros
        </button>
      </section>

      {porCompletar !== null && porCompletar > 0 && (
        <section className="adm-card">
          <div className="adm-section-heading">
            <div>
              <p className="adm-card-kicker">PARA COMPLETAR</p>
              <h3>{porCompletar} {porCompletar === 1 ? "proveedor tiene" : "proveedores tienen"} datos sin cargar</h3>
              <p>Razón social, CUIT, condición de IVA o teléfono. Se ven con un acceso directo para completarlos.</p>
            </div>
            <button className="adm-primary-button" type="button" onClick={onIrAProveedoresPorCompletar}>
              Ver proveedores
            </button>
          </div>
        </section>
      )}

      <section className="adm-summary-grid">
        {INDICADORES.map((indicador) => (
          <article className="adm-summary-card" key={indicador.etiqueta}>
            <span>{indicador.etiqueta}</span>
            <strong>{indicador.valor}</strong>
            <p>{indicador.detalle}</p>
          </article>
        ))}
      </section>

      <section className="adm-card">
        <div className="adm-section-heading">
          <div>
            <p className="adm-card-kicker">ESTADO DEL MÓDULO</p>
            <h3>Construcción modular activa</h3>
          </div>
          <span className="adm-status-chip">BLOQUE 1</span>
        </div>

        <div className="adm-progress-list">
          <div className="adm-progress-item adm-progress-item-ready"><span>✓</span><div><strong>Estructura y navegación</strong><p>Contenedor principal y diseño integrado con OPTIMA.</p></div></div>
          <div className="adm-progress-item adm-progress-item-ready"><span>✓</span><div><strong>Lectura de terceros</strong><p>Clientes, proveedores, empleados y otros desde Airtable.</p></div></div>
          <div className="adm-progress-item"><span>·</span><div><strong>Próximo bloque</strong><p>Alta, edición y detalle completo de terceros.</p></div></div>
        </div>
      </section>
    </div>
  );
}
