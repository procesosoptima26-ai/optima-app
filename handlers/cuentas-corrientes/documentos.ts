/** OPTIMA · Cuentas Corrientes — cargar comprobantes, notas de crédito, espera, anulación guiada y alta de cuentas.
 * POST /api/cuentas-corrientes?vista=cc-documento   (cuerpo JSON; importes SIEMPRE en centavos enteros)
 *   { accion: "cargar", cuenta, tipo, lado: "emitida"|"recibida"|null, numero|null, fecha, sucursal|null, importe,
 *     desglose|null, categoria|null, observacion|null, aplicaciones: [{documento, importe}] }   // aplicaciones: solo notas de crédito
 *   { accion: "aplicar_nc", notaCredito, aplicaciones }
 *   { accion: "espera", documento, enEspera, motivo|null }
 *   { accion: "anular", documento, motivo }                       // permiso ANULAR; desaplica lo aplicado (guiado)
 *   { accion: "alta_cuenta", nombre, cuit|null, rol, condicionIva|null, telefono|null, email|null }
 * Reglas (además de las de la base, migración 0013):
 *   - Tipos permitidos según el rol de la cuenta; el efecto (quién debe) lo decide el servidor, nunca el navegador.
 *   - Facturas: número obligatorio (punto de venta-número) y desglose de impuestos obligatorio que cierre EXACTO.
 *   - No se repite un comprobante (misma cuenta, tipo y número; los anulados no cuentan).
 *   - Nota de crédito: se puede aplicar a facturas de la misma cuenta en el mismo paso o después.
 *   - CUIT: se controla el dígito verificador; si el tercero ya existe se le agrega el rol, sin duplicarlo.
 */
import { leerImagen, type MimeImagen } from "./imagenes.js";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import type { ConexionPgNode183, PoolPgNode183 } from "../../core/adaptador-pg-node-12c183.js";
import { esIdEmpresaEstable } from "../../lib/empresa-estable.js";
import {
  bloquearCuenta, controlarAplicaciones, fechaValida, hoyArgentina, pendientesAplicables, pesos, Respuesta,
  type AplicacionPedido,
} from "./pagos.js";

type Autorizado = {
  usuarioId: string;
  usuario?: string;
  sucursales?: readonly string[];
  contexto: { permisos: readonly string[]; empresa: { idEstable?: string } };
} | null;
export type DependenciasDocumento = Readonly<{
  autorizarCarga: (req: VercelRequest, res: VercelResponse) => Promise<Autorizado>;
  autorizarAnulacion: (req: VercelRequest, res: VercelResponse) => Promise<Autorizado>;
  pool: PoolPgNode183 & { configurado(): boolean };
  hoy?: () => string;
}>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_CENTAVOS = 99_999_999_999_99;
export const ROLES = ["cliente", "proveedor", "vinculada", "socio"] as const;
type Rol = typeof ROLES[number];
export const TIPOS_POR_ROL: Record<Rol, readonly string[]> = {
  cliente: ["factura_emitida", "remito_emitido", "nota_credito", "nota_debito"],
  proveedor: ["factura_recibida", "remito_recibido", "comprobante_recibido", "nota_credito", "nota_debito"],
  vinculada: ["factura_emitida", "factura_recibida", "remito_emitido", "remito_recibido", "nota_credito", "nota_debito",
    "prestamo_otorgado", "prestamo_recibido", "gasto_por_cuenta"],
  socio: ["prestamo_otorgado", "prestamo_recibido", "gasto_por_cuenta"],
};
const FACTURAS = ["factura_emitida", "factura_recibida"];
const CON_NUMERO_FISCAL = [...FACTURAS, "nota_credito", "nota_debito"];
const CON_DESGLOSE = [...FACTURAS, "nota_credito", "nota_debito"];
export const CAMPOS_DESGLOSE = ["subtotal", "no_gravado", "iva_21", "iva_10_5", "iva_27", "perc_iva", "perc_iibb", "otros_impuestos"] as const;
type Desglose = Record<typeof CAMPOS_DESGLOSE[number], number>;
const CATEGORIAS = ["bienes_de_cambio", "gastos", "activos"];

/** Quién debe: +1 el tercero le debe a la empresa; −1 la empresa le debe al tercero. */
export function efectoDe(tipo: string, lado: "emitida" | "recibida" | null): 1 | -1 | null {
  if (["factura_emitida", "remito_emitido", "prestamo_otorgado", "gasto_por_cuenta"].includes(tipo)) return 1;
  if (["factura_recibida", "remito_recibido", "comprobante_recibido", "prestamo_recibido"].includes(tipo)) return -1;
  if (tipo === "nota_debito") return lado === "emitida" ? 1 : lado === "recibida" ? -1 : null;
  if (tipo === "nota_credito") return lado === "emitida" ? -1 : lado === "recibida" ? 1 : null;
  return null;
}

/** "3-40227" → "0003-00040227". null si no tiene la forma punto de venta-número. */
export function normalizarNumero(v: string): string | null {
  const m = v.trim().match(/^(\d{1,5})\s*-\s*(\d{1,8})$/);
  if (!m || Number(m[2]) === 0) return null;
  return `${m[1].padStart(4, "0")}-${m[2].padStart(8, "0")}`;
}

/** CUIT/CUIL de 11 dígitos con dígito verificador correcto. */
export function cuitValido(cuit: string): boolean {
  if (!/^\d{11}$/.test(cuit)) return false;
  const pesosCuit = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  const suma = pesosCuit.reduce((s, p, i) => s + p * Number(cuit[i]), 0);
  let dv = 11 - (suma % 11);
  if (dv === 11) dv = 0;
  if (dv === 10) return false;
  return dv === Number(cuit[10]);
}

const esObjeto = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const claves = (o: Record<string, unknown>, obligatorias: string[], opcionales: string[] = []) =>
  obligatorias.every((k) => k in o) && Object.keys(o).every((k) => obligatorias.includes(k) || opcionales.includes(k));
const centavos = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0 && v <= MAX_CENTAVOS;
const textoOpcional = (v: unknown, max: number): string | null | undefined => {
  if (v == null || v === "") return null;
  if (typeof v !== "string") return undefined;
  const t = v.trim().replace(/\s+/g, " ");
  return t.length >= 1 && t.length <= max ? t : undefined;
};
function leerAplicaciones(v: unknown): AplicacionPedido[] | null {
  if (!Array.isArray(v) || v.length > 200) return null;
  const vistos = new Set<string>();
  const out: AplicacionPedido[] = [];
  for (const a of v) {
    if (!esObjeto(a) || !claves(a, ["documento", "importe"]) || typeof a.documento !== "string" || !UUID.test(a.documento) ||
      !centavos(a.importe) || vistos.has(a.documento)) return null;
    vistos.add(a.documento); out.push({ documento: a.documento, importe: a.importe });
  }
  return out;
}

export type PedidoDocumento =
  | { accion: "cargar"; cuenta: string; tipo: string; lado: "emitida" | "recibida" | null; numero: string | null; fecha: string;
      sucursal: string | null; importe: number; desglose: Desglose | null; categoria: string | null; observacion: string | null;
      aplicaciones: AplicacionPedido[]; vencimiento: string | null;
      /** Foto del comprobante y lo que propuso la IA (carga por foto). */
      foto?: { bytes: Buffer; mime: MimeImagen; lectura: Record<string, unknown> | null } | null }
  | { accion: "aplicar_nc"; notaCredito: string; aplicaciones: AplicacionPedido[] }
  | { accion: "espera"; documento: string; enEspera: boolean; motivo: string | null }
  | { accion: "anular"; documento: string; motivo: string }
  | { accion: "alta_cuenta"; nombre: string; cuit: string | null; rol: Rol; condicionIva: string | null; telefono: string | null; email: string | null };

/** Valida el cuerpo. Cualquier dato de más, de menos o con formato raro → null (o un mensaje claro). */
export function leerPedidoDocumento(cuerpo: unknown): PedidoDocumento | string | null {
  if (!esObjeto(cuerpo)) return null;
  const c = cuerpo;
  if (c.accion === "cargar") {
    if (!claves(c, ["accion", "cuenta", "tipo", "fecha", "importe", "aplicaciones"],
      ["lado", "numero", "sucursal", "desglose", "categoria", "observacion", "vencimiento", "foto", "lecturaIa"])) return null;
    if (typeof c.cuenta !== "string" || !UUID.test(c.cuenta) || typeof c.tipo !== "string" || !fechaValida(c.fecha) ||
      !centavos(c.importe)) return null;
    const lado = c.lado == null ? null : c.lado === "emitida" || c.lado === "recibida" ? c.lado : undefined;
    if (lado === undefined) return null;
    let numero: string | null = null;
    if (CON_NUMERO_FISCAL.includes(c.tipo)) {
      if (typeof c.numero !== "string") return "El número de comprobante es obligatorio (punto de venta-número, por ejemplo 0003-00040227).";
      numero = normalizarNumero(c.numero);
      if (!numero) return "El número tiene que tener la forma punto de venta-número, por ejemplo 0003-00040227.";
    } else {
      const n = textoOpcional(c.numero, 40);
      if (n === undefined) return null;
      numero = n;
    }
    const sucursal = textoOpcional(c.sucursal, 80);
    const categoria = c.categoria == null || c.categoria === "" ? null : typeof c.categoria === "string" && CATEGORIAS.includes(c.categoria) ? c.categoria : undefined;
    const observacion = textoOpcional(c.observacion, 500);
    if (sucursal === undefined || categoria === undefined || observacion === undefined) return null;
    let desglose: Desglose | null = null;
    if (c.desglose != null) {
      if (!esObjeto(c.desglose) || !CON_DESGLOSE.includes(c.tipo) ||
        !Object.keys(c.desglose).every((k) => (CAMPOS_DESGLOSE as readonly string[]).includes(k))) return null;
      const d = {} as Desglose;
      for (const k of CAMPOS_DESGLOSE) {
        const v = (c.desglose as Record<string, unknown>)[k] ?? 0;
        if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0 || v > MAX_CENTAVOS) return null;
        d[k] = v;
      }
      const suma = CAMPOS_DESGLOSE.reduce((s, k) => s + d[k], 0);
      if (suma !== c.importe) return "El desglose de impuestos tiene que sumar exacto el total del comprobante.";
      if (d.subtotal + d.no_gravado <= 0) return "El desglose necesita el neto gravado o el no gravado.";
      desglose = d;
    }
    if (FACTURAS.includes(c.tipo) && !desglose) return "Las facturas necesitan el desglose de impuestos.";
    let foto: { bytes: Buffer; mime: MimeImagen; lectura: Record<string, unknown> | null } | null = null;
    if (c.foto != null) {
      const img = leerImagen(c.foto);
      if (!img) return "La foto o el PDF no es válido (JPEG, PNG, WEBP o PDF de hasta 2 MB).";
      let lectura: Record<string, unknown> | null = null;
      if (c.lecturaIa != null) {
        if (typeof c.lecturaIa !== "object" || Array.isArray(c.lecturaIa) || JSON.stringify(c.lecturaIa).length > 19_000) return null;
        lectura = c.lecturaIa as Record<string, unknown>;
      }
      foto = { ...img, lectura };
    } else if (c.lecturaIa != null) return null;
    let vencimiento: string | null = null;
    if (c.vencimiento != null && c.vencimiento !== "") {
      if (!fechaValida(c.vencimiento) || c.tipo === "nota_credito") return null;
      if ((c.vencimiento as string) < (c.fecha as string)) return "El vencimiento no puede ser anterior a la fecha del comprobante.";
      vencimiento = c.vencimiento as string;
    }
    const aplicaciones = leerAplicaciones(c.aplicaciones);
    if (!aplicaciones) return null;
    if (aplicaciones.length && c.tipo !== "nota_credito") return null;
    if (aplicaciones.reduce((s, a) => s + a.importe, 0) > c.importe) return "Lo aplicado supera el importe de la nota de crédito.";
    return { accion: "cargar", cuenta: c.cuenta, tipo: c.tipo, lado, numero, fecha: c.fecha as string, sucursal, importe: c.importe,
      desglose, categoria, observacion, aplicaciones, vencimiento, foto };
  }
  if (c.accion === "aplicar_nc") {
    if (!claves(c, ["accion", "notaCredito", "aplicaciones"]) || typeof c.notaCredito !== "string" || !UUID.test(c.notaCredito)) return null;
    const aplicaciones = leerAplicaciones(c.aplicaciones);
    return aplicaciones && aplicaciones.length ? { accion: "aplicar_nc", notaCredito: c.notaCredito, aplicaciones } : null;
  }
  if (c.accion === "espera") {
    if (!claves(c, ["accion", "documento", "enEspera"], ["motivo"]) || typeof c.documento !== "string" || !UUID.test(c.documento) ||
      typeof c.enEspera !== "boolean") return null;
    const motivo = textoOpcional(c.motivo, 300);
    if (motivo === undefined) return null;
    if (c.enEspera && (!motivo || motivo.length < 5)) return "Indicá el motivo de la espera (al menos 5 caracteres).";
    return { accion: "espera", documento: c.documento, enEspera: c.enEspera, motivo: c.enEspera ? motivo : null };
  }
  if (c.accion === "anular") {
    const motivo = textoOpcional(c.motivo, 300);
    if (!claves(c, ["accion", "documento", "motivo"]) || typeof c.documento !== "string" || !UUID.test(c.documento) ||
      !motivo || motivo.length < 5) return null;
    return { accion: "anular", documento: c.documento, motivo };
  }
  if (c.accion === "alta_cuenta") {
    if (!claves(c, ["accion", "nombre", "rol"], ["cuit", "condicionIva", "telefono", "email"])) return null;
    const nombre = textoOpcional(c.nombre, 120);
    if (!nombre || nombre.length < 2) return "Escribí el nombre o razón social.";
    if (typeof c.rol !== "string" || !(ROLES as readonly string[]).includes(c.rol)) return null;
    let cuit: string | null = null;
    if (c.cuit != null && c.cuit !== "") {
      if (typeof c.cuit !== "string") return null;
      cuit = c.cuit.replace(/[\s.-]/g, "");
      if (/^\d{11}$/.test(cuit)) { if (!cuitValido(cuit)) return "El CUIT no es válido: revisá los números (el último dígito no coincide)."; }
      else if (!/^\d{7,8}$/.test(cuit)) return "El CUIT tiene que tener 11 números (o un DNI de 7 u 8).";
    }
    const condicionIva = textoOpcional(c.condicionIva, 60), telefono = textoOpcional(c.telefono, 40), email = textoOpcional(c.email, 120);
    if (condicionIva === undefined || telefono === undefined || email === undefined) return null;
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return "El correo no es válido.";
    return { accion: "alta_cuenta", nombre, cuit, rol: c.rol as Rol, condicionIva, telefono, email };
  }
  return null;
}

async function auditar(c: ConexionPgNode183, empresa: string, tabla: string, id: string, accion: string, usuario: string,
  antes: unknown, despues: unknown, motivo: string) {
  await c.query(`INSERT INTO optima_operativo.cc_auditoria (empresa_id, tabla, registro_id, accion, usuario, antes, despues, motivo)
    VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8)`,
  [empresa, tabla, id, accion, usuario, antes == null ? null : JSON.stringify(antes), despues == null ? null : JSON.stringify(despues), motivo]);
}

async function insertarAplicacionesNC(c: ConexionPgNode183, empresa: string, cuenta: string, nc: string, apls: readonly AplicacionPedido[], autor: string) {
  for (const a of apls) {
    await c.query(`INSERT INTO optima_operativo.cc_aplicaciones (empresa_id, cuenta_id, nota_credito_id, documento_id, importe, creado_por)
      VALUES ($1, $2, $3, $4, $5::numeric, $6)`, [empresa, cuenta, nc, a.documento, pesos(a.importe), autor]);
  }
}

export type Autor = { id: string; nombre: string; sucursales: readonly string[] };

/** Ejecuta el pedido dentro de UNA transacción ya abierta. Exportada para probarla contra PostgreSQL real. */
export async function ejecutarDocumento(c: ConexionPgNode183, empresa: string, autor: Autor, verSocios: boolean,
  p: PedidoDocumento, hoy: string): Promise<Record<string, unknown>> {
  if (p.accion === "alta_cuenta") {
    if (p.rol === "socio" && !verSocios) throw new Respuesta(403, "No tenés permiso para cuentas de socio.");
    let tercero = p.cuit
      ? (await c.query(`SELECT id, nombre FROM optima_operativo.cc_terceros WHERE cuit = $1`, [p.cuit])).rows[0]
      : (await c.query(`SELECT id, nombre FROM optima_operativo.cc_terceros WHERE cuit IS NULL AND lower(nombre) = lower($1)`, [p.nombre])).rows[0];
    const existente = Boolean(tercero);
    if (tercero) {
      const cuenta = (await c.query(`SELECT id FROM optima_operativo.cc_cuentas WHERE tercero_id = $1 AND rol = $2`, [String(tercero.id), p.rol])).rows[0];
      if (cuenta) throw new Respuesta(409, `Ya existe la cuenta de ${tercero.nombre} como ${p.rol}.`, "CC_CUENTA_EXISTE");
    } else {
      tercero = (await c.query(`INSERT INTO optima_operativo.cc_terceros (empresa_id, nombre, cuit, condicion_iva, telefono, email, origen, creado_por)
        VALUES ($1, $2, $3, $4, $5, $6, 'optima', $7) RETURNING id, nombre`,
      [empresa, p.nombre, p.cuit, p.condicionIva, p.telefono, p.email, autor.nombre])).rows[0];
    }
    const cuenta = (await c.query(`INSERT INTO optima_operativo.cc_cuentas (empresa_id, tercero_id, rol, creado_por)
      VALUES ($1, $2, $3, $4) RETURNING id`, [empresa, String(tercero!.id), p.rol, autor.nombre])).rows[0];
    await auditar(c, empresa, "cc_cuentas", String(cuenta.id), "alta", autor.id, null,
      { tercero: String(tercero!.id), nombre: String(tercero!.nombre), rol: p.rol, cuit: p.cuit, terceroExistente: existente }, "alta de cuenta");
    return { cuenta: String(cuenta.id), nombre: String(tercero!.nombre), terceroExistente: existente };
  }

  if (p.accion === "cargar") {
    if (p.fecha > hoy) throw new Respuesta(400, "La fecha no puede ser posterior a hoy.");
    const cuenta = (await c.query(`SELECT rol FROM optima_operativo.cc_cuentas WHERE id = $1 AND activa`, [p.cuenta])).rows[0];
    if (!cuenta || (cuenta.rol === "socio" && !verSocios)) throw new Respuesta(404, "No se encontró la cuenta");
    const rol = String(cuenta.rol) as Rol;
    if (!TIPOS_POR_ROL[rol]?.includes(p.tipo)) throw new Respuesta(400, "Ese tipo de comprobante no corresponde a esta cuenta.");
    // El lado (emitida/recibida) lo fija el rol; solo en vinculadas lo elige la persona.
    const lado = rol === "cliente" ? "emitida" : rol === "proveedor" ? "recibida" : p.lado;
    const efecto = efectoDe(p.tipo, lado);
    if (efecto === null) throw new Respuesta(400, "Indicá si la nota la emitimos nosotros o la recibimos.");
    if (p.sucursal && !autor.sucursales.map((s) => s.toUpperCase()).includes(p.sucursal.toUpperCase())) {
      throw new Respuesta(400, "La sucursal no es una de las tuyas.");
    }
    if (p.aplicaciones.length && rol === "socio") throw new Respuesta(400, "En cuentas de socio no se aplica: se compensa.");
    await bloquearCuenta(c, p.cuenta);
    if (p.numero) {
      const dup = (await c.query(`SELECT 1 FROM optima_operativo.cc_documentos WHERE cuenta_id = $1 AND tipo = $2 AND numero = $3
        AND estado <> 'anulado'`, [p.cuenta, p.tipo, p.numero])).rows[0];
      if (dup) throw new Respuesta(409, `Ya existe un comprobante ${p.numero} de ese tipo en esta cuenta.`, "CC_DUPLICADO");
    }
    if (p.aplicaciones.length) {
      // la nota de crédito (efecto propio) cancela documentos del efecto contrario
      controlarAplicaciones(p.aplicaciones, await pendientesAplicables(c, p.cuenta, efecto), p.importe);
    }
    const doc = (await c.query(`INSERT INTO optima_operativo.cc_documentos
      (empresa_id, cuenta_id, tipo, efecto, numero, fecha, sucursal, categoria, importe, estado, observacion, origen, creado_por, vencimiento)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::numeric, 'confirmado', $10, 'optima', $11, $12) RETURNING id`,
    [empresa, p.cuenta, p.tipo, efecto, p.numero, p.fecha, p.sucursal, p.categoria, pesos(p.importe), p.observacion, autor.nombre, p.vencimiento])).rows[0];
    const id = String(doc.id);
    if (p.desglose) {
      const d = p.desglose;
      await c.query(`INSERT INTO optima_operativo.cc_documento_impuestos
        (documento_id, empresa_id, subtotal, no_gravado, iva_21, iva_10_5, iva_27, perc_iva, perc_iibb, otros_impuestos)
        VALUES ($1, $2, $3::numeric, $4::numeric, $5::numeric, $6::numeric, $7::numeric, $8::numeric, $9::numeric, $10::numeric)`,
      [id, empresa, ...CAMPOS_DESGLOSE.map((k) => pesos(d[k]))]);
    }
    if (p.foto) {
      await c.query(`INSERT INTO optima_operativo.cc_documento_imagenes (empresa_id, documento_id, mime, imagen, sha256, lectura_ia, creado_por)
        VALUES ($1, $2, $3, $4, encode(sha256($4), 'hex'), $5::jsonb, $6)`,
      [empresa, id, p.foto.mime, p.foto.bytes, p.foto.lectura == null ? null : JSON.stringify(p.foto.lectura), autor.nombre]);
    }
    await insertarAplicacionesNC(c, empresa, p.cuenta, id, p.aplicaciones, autor.nombre);
    await auditar(c, empresa, "cc_documentos", id, "alta", autor.id, null,
      { tipo: p.tipo, efecto, numero: p.numero, fecha: p.fecha, importe: p.importe, desglose: p.desglose, aplicaciones: p.aplicaciones, porFoto: !!p.foto },
      "comprobante cargado");
    const aplicado = p.aplicaciones.reduce((s, a) => s + a.importe, 0);
    return { documento: id, efecto, aplicado };
  }

  // Las demás acciones parten de un documento existente.
  const docId = p.accion === "aplicar_nc" ? p.notaCredito : p.documento;
  const doc = (await c.query(`SELECT d.id, d.cuenta_id, d.tipo, d.efecto, d.numero, d.estado, d.en_espera,
      round(d.importe * 100)::bigint AS importe, cu.rol
    FROM optima_operativo.cc_documentos d JOIN optima_operativo.cc_cuentas cu ON cu.id = d.cuenta_id WHERE d.id = $1`, [docId])).rows[0];
  if (!doc || (doc.rol === "socio" && !verSocios)) throw new Respuesta(404, "No se encontró el comprobante");
  if (doc.estado !== "confirmado") throw new Respuesta(409, "Ese comprobante está anulado.");
  const cuentaId = String(doc.cuenta_id);
  await bloquearCuenta(c, cuentaId);

  if (p.accion === "aplicar_nc") {
    if (doc.tipo !== "nota_credito") throw new Respuesta(400, "Solo se aplican notas de crédito.");
    if (doc.rol === "socio") throw new Respuesta(400, "En cuentas de socio no se aplica: se compensa.");
    const aplicado = Number((await c.query(`SELECT coalesce(round(sum(importe) * 100), 0)::bigint AS a
      FROM optima_operativo.cc_aplicaciones WHERE nota_credito_id = $1 AND estado = 'vigente'`, [docId])).rows[0].a);
    const disponible = Number(doc.importe) - aplicado;
    controlarAplicaciones(p.aplicaciones, await pendientesAplicables(c, cuentaId, Number(doc.efecto)), disponible);
    await insertarAplicacionesNC(c, empresa, cuentaId, docId, p.aplicaciones, autor.nombre);
    await auditar(c, empresa, "cc_documentos", docId, "aplicacion", autor.id, { aplicado }, { aplicaciones: p.aplicaciones }, "aplicación de nota de crédito");
    const nuevo = p.aplicaciones.reduce((s, a) => s + a.importe, 0);
    return { documento: docId, aplicado: aplicado + nuevo, disponible: disponible - nuevo };
  }

  if (p.accion === "espera") {
    if (doc.tipo === "nota_credito") throw new Respuesta(400, "Una nota de crédito no se pone en espera.");
    await c.query(`UPDATE optima_operativo.cc_documentos SET en_espera = $2, motivo_espera = $3 WHERE id = $1`, [docId, p.enEspera, p.motivo]);
    await auditar(c, empresa, "cc_documentos", docId, "espera", autor.id, { enEspera: doc.en_espera === true },
      { enEspera: p.enEspera, motivo: p.motivo }, p.enEspera ? (p.motivo ?? "en espera") : "se quitó la espera");
    return { documento: docId, enEspera: p.enEspera };
  }

  // anular (guiado): se revierten primero todas sus aplicaciones vigentes, en los dos sentidos.
  const motivoRev = `Anulación del comprobante: ${p.motivo}`;
  const revertidas = (await c.query(`UPDATE optima_operativo.cc_aplicaciones SET estado = 'revertida', revertida_en = now(),
      revertida_por = $2, motivo_reversion = $3
    WHERE (documento_id = $1 OR nota_credito_id = $1) AND estado = 'vigente'
    RETURNING pago_id, nota_credito_id, documento_id, round(importe * 100)::bigint AS importe`, [docId, autor.nombre, motivoRev])).rows;
  await c.query(`UPDATE optima_operativo.cc_documentos SET estado = 'anulado', anulado_en = now(), anulado_por = $2, motivo_anulacion = $3
    WHERE id = $1`, [docId, autor.nombre, p.motivo]);
  const totalRevertido = revertidas.reduce((s, a) => s + Number(a.importe), 0);
  await auditar(c, empresa, "cc_documentos", docId, "anulacion", autor.id,
    { estado: "confirmado", aplicaciones: revertidas.map((a) => ({ pago: a.pago_id == null ? null : String(a.pago_id),
      notaCredito: a.nota_credito_id == null ? null : String(a.nota_credito_id), documento: String(a.documento_id), importe: Number(a.importe) })) },
    { estado: "anulado" }, p.motivo);
  return { documento: docId, desaplicadas: revertidas.length, importeDesaplicado: totalRevertido };
}

function mensajeRegla(error: unknown): string | null {
  const m = error instanceof Error ? error.message : "";
  if (/desglose/.test(m)) return "El desglose de impuestos no cierra con el total. No se guardó nada.";
  if (/cc_doc_numero_optima_uk/.test(m)) return "Ya existe un comprobante con ese número en esta cuenta.";
  if (/cc_terceros_cuit_uk/.test(m)) return "Ya existe un tercero con ese CUIT.";
  if (/Se aplicó más|recibiría más|Sentido incorrecto|anulado o sin confirmar|no recibe aplicaciones/.test(m)) {
    return "Los importes aplicados no cierran. No se guardó nada.";
  }
  return null;
}

export async function manejarDocumento(req: VercelRequest, res: VercelResponse, deps: DependenciasDocumento) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ ok: false, error: "Método no permitido" });
  const tipo = String(req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  if (tipo !== "application/json") return res.status(415).json({ ok: false, error: "Formato no admitido" });
  const esAnulacion = esObjeto(req.body) && req.body.accion === "anular";
  const autorizado = await (esAnulacion ? deps.autorizarAnulacion : deps.autorizarCarga)(req, res);
  if (!autorizado) return;
  const empresa = autorizado.contexto.empresa.idEstable;
  if (!esIdEmpresaEstable(empresa)) return res.status(403).json({ ok: false, error: "La empresa no tiene identificador estable" });
  const pedido = leerPedidoDocumento(req.body);
  if (typeof pedido === "string") return res.status(400).json({ ok: false, error: pedido });
  if (!pedido) return res.status(400).json({ ok: false, error: "Datos inválidos: revisá tipo, número, fecha, importes y desglose." });
  if (!deps.pool.configurado()) {
    return res.status(503).json({ ok: false, codigo: "CC_ESCRITURA_NO_CONFIGURADA", error: "Todavía no se pueden cargar comprobantes en este entorno." });
  }
  const verSocios = autorizado.contexto.permisos.includes("cuentasCorrientes.verSocios");
  const autor: Autor = { id: autorizado.usuarioId, nombre: (autorizado.usuario || autorizado.usuarioId).slice(0, 100), sucursales: autorizado.sucursales ?? [] };
  let c: ConexionPgNode183 | undefined;
  try {
    c = await deps.pool.connect();
    await c.query("BEGIN");
    await c.query("SELECT set_config('optima.empresa_id', $1, true)", [empresa]);
    const resultado = await ejecutarDocumento(c, empresa, autor, verSocios, pedido, (deps.hoy ?? hoyArgentina)());
    await c.query("COMMIT");
    return res.status(pedido.accion === "cargar" || pedido.accion === "alta_cuenta" ? 201 : 200).json({ ok: true, ...resultado });
  } catch (error) {
    if (c) { try { await c.query("ROLLBACK"); } catch { /* se descarta */ } }
    if (error instanceof Respuesta) return res.status(error.estado).json(error.cuerpo);
    const regla = mensajeRegla(error);
    if (regla) return res.status(409).json({ ok: false, codigo: "CC_REGLA", error: regla });
    console.error("Error en comprobantes de cuenta corriente:", error instanceof Error ? error.message : error);
    return res.status(500).json({ ok: false, error: "No se pudo guardar. No se guardó nada." });
  } finally {
    c?.release();
  }
}
