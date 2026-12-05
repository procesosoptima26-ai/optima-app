-- =====================================================================
-- OPTIMA · Cuentas Corrientes · 0010a — Usuario de ESCRITURA de Cuentas Corrientes
-- Correr ANTES de 0010, en la misma rama de Neon.
-- 1) Reemplazá PEGAR_ACA_LA_CONTRASEÑA (aparece UNA sola vez) por la contraseña que generaste en tu
--    computadora (openssl rand -hex 24). NUNCA la pegues en el chat.
-- 2) Si te olvidás de reemplazarla, o es corta, este archivo no crea nada.
-- El usuario no puede: ser superusuario, saltear la seguridad por empresa,
-- crear bases ni usuarios, ni heredar permisos de otros (NOINHERIT).
-- =====================================================================
DO $$
DECLARE
  clave text := 'PEGAR_ACA_LA_CONTRASEÑA';
BEGIN
  IF clave LIKE 'PEGAR%' OR length(clave) < 32 OR clave !~ '^[0-9a-f]+$' THEN
    RAISE EXCEPTION 'Contraseña no válida: generala con  openssl rand -hex 24  y pegala entre las comillas.';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'optima_cc_writer') THEN
    RAISE EXCEPTION 'El usuario optima_cc_writer ya existe en esta rama. No se cambió nada.';
  END IF;
  EXECUTE format('CREATE ROLE optima_cc_writer LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS '
                 'NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L', clave);
END $$;

-- Control: tiene que devolver una fila con  t | f | f | f | f | f
SELECT rolcanlogin AS entra, rolinherit AS hereda, rolsuper AS superusuario,
       rolbypassrls AS saltea_seguridad, rolcreatedb AS crea_bases, rolcreaterole AS crea_usuarios
FROM pg_roles WHERE rolname = 'optima_cc_writer';
