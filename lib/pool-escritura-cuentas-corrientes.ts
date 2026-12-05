/** OPTIMA · Cuentas Corrientes — conexión de ESCRITURA a PostgreSQL (Neon).
 * Mismo criterio que el escritor comercial (12C.19.7), con un rol PROPIO de este módulo:
 *  - No conecta al importar; abre la conexión recién cuando se pide.
 *  - La URL tiene que usar exactamente el rol declarado (nunca el dueño de la base).
 *  - Al conectar VERIFICA en la base, antes de devolver la conexión:
 *      sin superusuario, sin saltear la seguridad por fila, sin crear bases/usuarios,
 *      sin heredar permisos (NOINHERIT), sin ser dueño de las tablas, seguridad por fila
 *      FORZADA en las tablas que escribe, y los permisos EXACTOS de la tabla de abajo.
 *    Si algo no coincide, no devuelve la conexión (falla cerrado).
 * Variables (solo servidor):
 *   OPTIMA_CC_PG_WRITE_URL   cadena de conexión con el rol de escritura
 *   OPTIMA_CC_PG_WRITE_ROLE  nombre exacto del rol (optima_cc_writer)
 */
import { createRequire } from "node:module";
import type { ConexionPgNode183, PoolPgNode183 } from "../core/adaptador-pg-node-12c183.js";

type PoolInterno = PoolPgNode183 & { end(): Promise<void> };
type PoolConstructor = new (config: Record<string, unknown>) => PoolInterno;
export type ConfigEscrituraCC = Readonly<{ dsn: string; rol: string }>;

const ROL = /^optima_[a-z][a-z0-9_]{2,48}$/;
const PRIVILEGIOS = ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE"] as const;
/** Permisos EXACTOS esperados: [SELECT, INSERT, UPDATE, DELETE, TRUNCATE]. Cualquier diferencia = no conecta. */
export const PERMISOS_ESCRITURA_CC: Readonly<Record<string, readonly boolean[]>> = {
  cc_terceros: [true, true, false, false, false],
  cc_cuentas: [true, true, false, false, false],
  cc_documentos: [true, true, true, false, false],
  cc_documento_impuestos: [true, true, false, false, false],
  cc_pagos: [true, true, true, false, false],
  cc_pago_medios: [true, true, false, false, false],
  cc_echeqs: [true, true, true, false, false],
  cc_aplicaciones: [true, true, true, false, false],
  cc_auditoria: [false, true, false, false, false],
  cc_observaciones: [true, true, true, false, false],
  cc_firmas: [true, true, false, false, false],
  cc_compensaciones: [true, true, true, false, false],
  cc_firma_links: [true, true, true, false, false],
  cc_resumen_links: [true, true, false, false, false],
  cc_cheques_recibidos: [true, true, true, false, false],
  cc_documento_imagenes: [true, true, false, false, false],
};
const TABLAS = Object.keys(PERMISOS_ESCRITURA_CC);
const TABLAS_ESCRITAS = ["cc_observaciones", "cc_auditoria", "cc_pagos", "cc_pago_medios", "cc_echeqs", "cc_aplicaciones", "cc_firmas", "cc_compensaciones", "cc_firma_links", "cc_resumen_links", "cc_cheques_recibidos", "cc_documento_imagenes",
  "cc_terceros", "cc_cuentas", "cc_documentos", "cc_documento_impuestos"];

export function configuracionEscrituraCCValida(config: ConfigEscrituraCC): boolean {
  if (!ROL.test(config.rol) || typeof config.dsn !== "string" || config.dsn.length > 2048) return false;
  try {
    const url = new URL(config.dsn);
    return (url.protocol === "postgres:" || url.protocol === "postgresql:") &&
      decodeURIComponent(url.username) === config.rol && Boolean(url.hostname) &&
      Boolean(url.pathname.slice(1)) && !url.hash && !url.searchParams.has("options");
  } catch {
    return false;
  }
}

const SQL_CONTROL = `SELECT current_user AS usuario, session_user AS usuario_sesion,
 r.rolsuper AS superusuario, r.rolbypassrls AS omite_rls, r.rolcreatedb AS crea_bd,
 r.rolcreaterole AS crea_rol, r.rolreplication AS replica, r.rolinherit AS hereda,
 has_database_privilege(current_user, current_database(), 'CREATE') AS crea_objetos_bd,
 has_schema_privilege(current_user, 'optima_operativo', 'USAGE') AS uso_esquema,
 has_schema_privilege(current_user, 'optima_operativo', 'CREATE') AS crea_esquema,
 (SELECT count(*) = ${TABLAS_ESCRITAS.length} AND bool_and(c.relrowsecurity AND c.relforcerowsecurity AND
    pg_get_userbyid(c.relowner) <> current_user)
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'optima_operativo' AND c.relkind = 'r'
      AND c.relname = ANY(ARRAY[${TABLAS_ESCRITAS.map((t) => `'${t}'`).join(",")}])) AS rls_estricto,
 ${TABLAS.flatMap((t) => PRIVILEGIOS.map((p) =>
   `has_table_privilege(current_user, 'optima_operativo.${t}', '${p}') AS ${p.toLowerCase()}_${t}`)).join(",\n ")}
 FROM pg_roles r WHERE r.rolname = current_user`;

export function rolEscrituraCCValido(filas: readonly Record<string, unknown>[], rol: string): boolean {
  if (filas.length !== 1) return false;
  const r = filas[0];
  if (r.usuario !== rol || r.usuario_sesion !== rol || r.superusuario !== false || r.omite_rls !== false ||
    r.crea_bd !== false || r.crea_rol !== false || r.replica !== false || r.hereda !== false ||
    r.crea_objetos_bd !== false || r.uso_esquema !== true || r.crea_esquema !== false ||
    r.rls_estricto !== true) return false;
  return TABLAS.every((t) => PRIVILEGIOS.every((p, i) =>
    r[`${p.toLowerCase()}_${t}`] === PERMISOS_ESCRITURA_CC[t][i]));
}

export function crearPoolEscrituraCC(
  config: ConfigEscrituraCC = {
    dsn: process.env.OPTIMA_CC_PG_WRITE_URL ?? "",
    rol: process.env.OPTIMA_CC_PG_WRITE_ROLE ?? "",
  },
  obtenerConstructor: () => PoolConstructor = () => {
    const mod = createRequire(import.meta.url)("pg") as { Pool?: PoolConstructor };
    if (typeof mod.Pool !== "function") throw Error("Driver PostgreSQL no disponible");
    return mod.Pool;
  },
): PoolPgNode183 & { configurado(): boolean } {
  let pool: PoolInterno | undefined;
  return {
    configurado: () => configuracionEscrituraCCValida(config),
    connect: async (): Promise<ConexionPgNode183> => {
      if (!configuracionEscrituraCCValida(config)) throw Error("Escritor de cuentas corrientes no configurado");
      if (!pool) pool = new (obtenerConstructor())({
        connectionString: config.dsn, max: 3, connectionTimeoutMillis: 4000, idleTimeoutMillis: 30000,
        statement_timeout: 10000, query_timeout: 12000, application_name: "optima_cc_escritura",
      });
      const conexion = await pool.connect();
      try {
        const res = await conexion.query(SQL_CONTROL);
        if (!rolEscrituraCCValido(res.rows, config.rol)) throw Error("El rol de escritura de cuentas corrientes no tiene los permisos exactos");
        return conexion;
      } catch (e) {
        try { conexion.release(); } catch { /* falla cerrado */ }
        throw e;
      }
    },
  };
}

export const SQL_CONTROL_ESCRITURA_CC = SQL_CONTROL;
