-- (the schema platform, with the tables of the platform, is made by admin_api at its first start)
DO $$
BEGIN
   IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${SUPERADMIN_USER}') THEN
      CREATE ROLE ${SUPERADMIN_USER} WITH LOGIN PASSWORD '${SUPERADMIN_PASSWORD}' SUPERUSER;
   END IF;
END
$$;
REVOKE ALL ON SCHEMA public FROM public;
