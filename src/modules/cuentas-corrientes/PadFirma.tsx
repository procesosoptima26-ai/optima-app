import { useEffect, useRef, useState } from "react";
import { firmarPago } from "./cuentas-corrientes.api";

/** Recuadro de firma en pantalla (dedo, lápiz o mouse). Guarda la firma del recibo; una vez guardada no se cambia. */
export function PadFirma({ pagoId, etiqueta, onListo, onCancelar }: {
  pagoId: string; etiqueta: string; onListo: () => void; onCancelar: () => void;
}) {
  const lienzo = useRef<HTMLCanvasElement | null>(null);
  const dibujando = useRef(false);
  const [trazos, setTrazos] = useState(0);
  const [nombre, setNombre] = useState("");
  const [dni, setDni] = useState("");
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Ajusta el lienzo a la resolución de la pantalla para que el trazo sea nítido.
  useEffect(() => {
    const c = lienzo.current;
    if (!c) return;
    const escala = window.devicePixelRatio || 1;
    const ancho = c.clientWidth, alto = c.clientHeight;
    c.width = Math.round(ancho * escala); c.height = Math.round(alto * escala);
    const g = c.getContext("2d");
    if (!g) return;
    g.scale(escala, escala);
    g.lineWidth = 2.6; g.lineCap = "round"; g.lineJoin = "round"; g.strokeStyle = "#0f172a";
  }, []);

  const punto = (e: { clientX: number; clientY: number }) => {
    const r = lienzo.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  function empezar(e: { clientX: number; clientY: number; pointerId: number; preventDefault(): void }) {
    e.preventDefault();
    const c = lienzo.current; const g = c?.getContext("2d");
    if (!c || !g) return;
    c.setPointerCapture(e.pointerId);
    dibujando.current = true;
    const p = punto(e);
    g.beginPath(); g.moveTo(p.x, p.y); g.lineTo(p.x + 0.1, p.y + 0.1); g.stroke();
  }
  function mover(e: { clientX: number; clientY: number; preventDefault(): void }) {
    if (!dibujando.current) return;
    e.preventDefault();
    const g = lienzo.current?.getContext("2d");
    if (!g) return;
    const p = punto(e);
    g.lineTo(p.x, p.y); g.stroke();
  }
  function terminar() {
    if (dibujando.current) setTrazos((n) => n + 1);
    dibujando.current = false;
  }
  function borrar() {
    const c = lienzo.current; const g = c?.getContext("2d");
    if (!c || !g) return;
    g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, c.width, c.height); g.restore();
    setTrazos(0);
  }

  /** Exporta la firma a un PNG de 600x200 (liviano: unos pocos KB). */
  function exportar(): string | null {
    const c = lienzo.current;
    if (!c) return null;
    const salida = document.createElement("canvas");
    salida.width = 600; salida.height = 200;
    const g = salida.getContext("2d");
    if (!g) return null;
    g.drawImage(c, 0, 0, 600, 200);
    return salida.toDataURL("image/png").replace(/^data:image\/png;base64,/, "");
  }

  async function guardar() {
    setError(null);
    if (trazos < 1) { setError("Falta la firma."); return; }
    const limpio = nombre.trim().replace(/\s+/g, " ");
    if (limpio.length < 3) { setError("Escribí el nombre y apellido de quien firma."); return; }
    const documento = dni.replace(/[.\s-]/g, "");
    if (documento && !/^\d{6,11}$/.test(documento)) { setError("El DNI tiene que tener solo números (6 a 11)."); return; }
    const imagen = exportar();
    if (!imagen) { setError("No se pudo leer la firma."); return; }
    if (!window.confirm("Una vez guardada, la firma no se puede cambiar. ¿Guardar?")) return;
    setGuardando(true);
    try { await firmarPago(pagoId, limpio, documento || null, imagen); onListo(); }
    catch (e) { setError(e instanceof Error ? e.message : "No se pudo guardar la firma."); }
    finally { setGuardando(false); }
  }

  return (
    <section className="adm-card cc-pad">
      <p className="adm-card-kicker">FIRMA DE {etiqueta.toUpperCase()}</p>
      <p className="cc-ayuda">Que firme quien recibe o entrega, con el dedo dentro del recuadro.</p>
      <canvas ref={lienzo} className="cc-pad-lienzo"
        onPointerDown={empezar} onPointerMove={mover} onPointerUp={terminar} onPointerLeave={terminar} onPointerCancel={terminar} />
      <div className="cc-form-fila">
        <label>Nombre y apellido <input value={nombre} maxLength={120} onChange={(e) => setNombre(e.target.value)} /></label>
        <label>DNI (opcional) <input value={dni} inputMode="numeric" maxLength={14} onChange={(e) => setDni(e.target.value)} /></label>
      </div>
      <div className="cc-obs-botones">
        <button type="button" className="adm-soft-button" onClick={() => void guardar()} disabled={guardando}>{guardando ? "Guardando…" : "Guardar firma"}</button>
        <button type="button" className="cc-link" onClick={borrar} disabled={guardando}>Borrar y volver a firmar</button>
        <button type="button" className="cc-link" onClick={onCancelar} disabled={guardando}>Cancelar</button>
      </div>
      {error && <div className="cc-obs-error">{error}</div>}
    </section>
  );
}
