/**
 * OPTIMA - copia de seguridad de los movimientos: lógica pura (sin red ni base de datos).
 *
 * Para qué sirve: Airtable tiene tope de registros, así que hay que borrar movimientos viejos.
 * Antes de borrarlos se guarda una copia en Neon (solo agrega o actualiza, nunca borra).
 * Este archivo convierte un movimiento de Airtable en una fila de la copia.
 *
 * Qué soluciona: no perder la historia de ventas y movimientos por producto (para análisis,
 * temporadas y auditoría) cuando se libera lugar en Airtable.
 */

const EMPRESA = /^emp_[a-z0-9]{12}$/;
const REGISTRO = /^rec[A-Za-z0-9]{14}$/;
const FECHA = /^\d{4}-\d{2}-\d{2}$/;

export const COLUMNAS_ARCHIVO = [
  "empresa_id", "airtable_id", "numero", "fecha_hora", "tipo", "motivo", "cantidad",
  "producto_codigo", "producto_nombre", "ubicacion_origen", "ubicacion_destino", "vencimiento",
  "observaciones", "responsable_id", "procesado", "error_motor", "fecha_procesado",
];

function texto(valor) {
  if (typeof valor === "string") return valor.trim() || null;
  if (valor && typeof valor === "object" && typeof valor.name === "string") return valor.name.trim() || null;
  return null;
}

function primerId(valor) {
  if (!Array.isArray(valor) || valor.length === 0) return null;
  const item = valor[0];
  const id = typeof item === "string" ? item : item && typeof item === "object" ? item.id : null;
  return typeof id === "string" && REGISTRO.test(id) ? id : null;
}

function instante(valor) {
  if (typeof valor !== "string") return null;
  const ms = Date.parse(valor);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/**
 * Devuelve { ok: true, fila } o { ok: false, motivo }. Nunca inventa datos: sin fecha, sin cantidad
 * numérica o con id inválido, el movimiento se informa y no se copia.
 * referencias = { productos: Map(idAirtable -> {codigo, nombre}), ubicaciones: Map(idAirtable -> nombre) }
 */
export function armarFilaArchivo(registro, empresaId, referencias) {
  if (!EMPRESA.test(empresaId)) return { ok: false, motivo: "EMPRESA_INVALIDA" };
  if (!registro || !REGISTRO.test(registro.id)) return { ok: false, motivo: "ID_INVALIDO" };
  const f = registro.fields ?? {};
  const fecha = instante(f.FECHA_HORA);
  if (!fecha) return { ok: false, motivo: "SIN_FECHA" };
  const cantidad = typeof f.CANTIDAD === "number" ? f.CANTIDAD : Number.NaN;
  if (!Number.isFinite(cantidad)) return { ok: false, motivo: "CANTIDAD_INVALIDA" };

  const productoId = primerId(f.PRODUCTO);
  const producto = productoId ? referencias.productos.get(productoId) : undefined;
  const origenId = primerId(f["UBICACIÓN ORIGEN"]);
  const destinoId = primerId(f["UBICACIÓN DESTINO"]);
  const nombreMaster = Array.isArray(f["NOMBRE_MÁSTER"]) ? texto(f["NOMBRE_MÁSTER"][0]) : null;

  return {
    ok: true,
    fila: {
      empresa_id: empresaId,
      airtable_id: registro.id,
      numero: typeof f.ID === "number" && Number.isFinite(f.ID) ? f.ID : null,
      fecha_hora: fecha,
      tipo: texto(f.TIPO_MOVIMIENTO),
      motivo: texto(f.MOTIVO),
      cantidad,
      producto_codigo: producto?.codigo ?? null,
      producto_nombre: producto?.nombre ?? nombreMaster,
      ubicacion_origen: origenId ? referencias.ubicaciones.get(origenId) ?? null : null,
      ubicacion_destino: destinoId ? referencias.ubicaciones.get(destinoId) ?? null : null,
      vencimiento: typeof f.VENCIMIENTO === "string" && FECHA.test(f.VENCIMIENTO) ? f.VENCIMIENTO : null,
      observaciones: texto(f.OBSERVACIONES),
      responsable_id: primerId(f.RESPONSABLE),
      procesado: f.PROCESADO === true,
      error_motor: texto(f.ERROR_MOTOR),
      fecha_procesado: instante(f.FECHA_PROCESADO),
    },
  };
}

/** Parte una lista en tandas (para no mandar miles de filas en un solo pedido). */
export function enTandas(items, tamano) {
  if (!Number.isInteger(tamano) || tamano < 1) throw new Error("Tamaño de tanda inválido");
  const salida = [];
  for (let i = 0; i < items.length; i += tamano) salida.push(items.slice(i, i + tamano));
  return salida;
}

/** SQL de guardado: agrega o actualiza por (empresa, registro de Airtable). Nunca borra. */
export function sqlGuardarTanda(filas) {
  if (!Number.isInteger(filas) || filas < 1 || filas > 2000) throw new Error("Cantidad de filas inválida");
  const n = COLUMNAS_ARCHIVO.length;
  const valores = Array.from({ length: filas }, (_, i) =>
    `(${COLUMNAS_ARCHIVO.map((_c, j) => `$${i * n + j + 1}`).join(",")})`).join(",");
  return `INSERT INTO optima_operativo.movimientos_archivo (${COLUMNAS_ARCHIVO.join(",")}) VALUES ${valores}
ON CONFLICT (empresa_id, airtable_id) DO UPDATE SET
  procesado = EXCLUDED.procesado, error_motor = EXCLUDED.error_motor,
  fecha_procesado = EXCLUDED.fecha_procesado, cantidad = EXCLUDED.cantidad,
  actualizado_en = now()`;
}

export function valoresDeFila(fila) {
  return COLUMNAS_ARCHIVO.map((c) => fila[c]);
}
