/** OPTIMA · Cuentas Corrientes — conexión de SOLO LECTURA a PostgreSQL (Neon).
 * Mismo criterio que el lector comercial (12C.18.6):
 *  - No conecta al importar; la conexión se abre recién cuando se pide.
 *  - Exige un rol propio (no el dueño de la base) y que la URL use ese rol.
 *  - Al conectar VERIFICA en la base que el rol no sea superusuario, no saltee la
 *    seguridad por fila y no pueda INSERT/UPDATE/DELETE en ninguna tabla cc_*.
 *    Si algo de eso falla, no devuelve la conexión (falla cerrado).
 * Variables (solo en el servidor, nunca en el navegador):
 *   OPTIMA_CC_PG_READ_URL   cadena de conexión con el rol de lectura
 *   OPTIMA_CC_PG_READ_ROLE  nombre exacto del rol (por ejemplo optima_prod_reader)
 */
import { createRequire } from "node:module";
import type { ConexionPgNode183, PoolPgNode183 } from "../core/adaptador-pg-node-12c183.js";

type PoolInterno = PoolPgNode183 & { end(): Promise<void> };
type PoolConstructor = new (config: Record<string, unknown>) => PoolInterno;
export type ConfigLecturaCC = Readonly<{ dsn: string; rol: string }>;

const ROL = /^optima_[a-z][a-z0-9_]{2,48}$/;
export const TABLAS_CC = [
  "cc_terceros", "cc_cuentas", "cc_documentos", "cc_documento_impuestos", "cc_pagos",
  "cc_pago_medios", "cc_echeqs", "cc_aplicaciones", "cc_auditoria", "cc_observaciones", "cc_firmas",
  "cc_compensaciones", "cc_firma_links", "cc_resumen_links", "cc_cheques_recibidos", "cc_documento_imagenes", "cc_empresa_cuits",
] as const;

/** true si hay configuración completa y coherente (nunca acepta URL sin rol explícito). */
export function configuracionLecturaCCValida(config: ConfigLecturaCC): boolean {
  if (!ROL.test(config.rol) || typeof config.dsn !== "string" || config.dsn.length > 2048) return false;
  try {
    const url = new URL(config.dsn);
    return (url.protocol === "postgres:" || url.protocol === "postgresql:") &&
      decodeURIComponent(url.username) === config.rol && Boolean(url.hostname) &&
      Boolean(url.pathname.slice(1)) && !url.hash;
  } catch {
    return false;
  }
}

const SQL_PERMISOS = `SELECT current_user AS usuario, r.rolsuper AS superusuario, r.rolbypassrls AS omite_rls,
 has_schema_privilege(current_user, 'optima_operativo', 'USAGE') AS uso_esquema,
 ${TABLAS_CC.map((t) => `has_table_privilege(current_user, 'optima_operativo.${t}', 'SELECT') AS select_${t},
 has_table_privilege(current_user, 'optima_operativo.${t}', 'INSERT') AS insert_${t},
 has_table_privilege(current_user, 'optima_operativo.${t}', 'UPDATE') AS update_${t},
 has_table_privilege(current_user, 'optima_operativo.${t}', 'DELETE') AS delete_${t}`).join(",\n ")}
 FROM pg_roles r WHERE r.rolname = current_user`;

/** El rol tiene que poder LEER todas las tablas cc_* y no poder modificar ninguna. */
export function rolLecturaCCValido(filas: readonly Record<string, unknown>[], rol: string): boolean {
  if (filas.length !== 1) return false;
  const v = filas[0];
  if (v.usuario !== rol || v.superusuario !== false || v.omite_rls !== false || v.uso_esquema !== true) return false;
  return TABLAS_CC.every((t) => v[`select_${t}`] === true &&
    v[`insert_${t}`] === false && v[`update_${t}`] === false && v[`delete_${t}`] === false);
}

export function crearPoolLecturaCC(
  config: ConfigLecturaCC = {
    dsn: process.env.OPTIMA_CC_PG_READ_URL ?? "",
    rol: process.env.OPTIMA_CC_PG_READ_ROLE ?? "",
  },
  obtenerConstructor: () => PoolConstructor = () => {
    const mod = createRequire(import.meta.url)("pg") as { Pool?: PoolConstructor };
    if (typeof mod.Pool !== "function") throw Error("Driver PostgreSQL no disponible");
    return mod.Pool;
  },
): PoolPgNode183 & { configurado(): boolean } {
  let pool: PoolInterno | undefined;
  return {
    configurado: () => configuracionLecturaCCValida(config),
    connect: async (): Promise<ConexionPgNode183> => {
      if (!configuracionLecturaCCValida(config)) throw Error("Lector de cuentas corrientes no configurado");
      if (!pool) pool = new (obtenerConstructor())({
        connectionString: config.dsn, max: 3, connectionTimeoutMillis: 4000, idleTimeoutMillis: 30000,
        statement_timeout: 10000, query_timeout: 12000, application_name: "optima_cc_lectura",
      });
      const conexion = await pool.connect();
      try {
        const res = await conexion.query(SQL_PERMISOS);
        if (!rolLecturaCCValido(res.rows, config.rol)) throw Error("El rol de cuentas corrientes no es de solo lectura");
        return conexion;
      } catch (e) {
        try { conexion.release(); } catch { /* falla cerrado */ }
        throw e;
      }
    },
  };
}
