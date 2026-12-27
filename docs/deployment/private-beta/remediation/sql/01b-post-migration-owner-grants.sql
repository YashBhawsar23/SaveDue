-- Managed PostgreSQL Post-Migration Owner Grants (Stages 17.1–19)
-- Required for custom-named managed databases (e.g. Neon `neondb`) because historical
-- migration `0017_owner_admin_readonly.sql` applies owner column-level grants automatically
-- only when `current_database()` is `saved_resources_dev` or `saved_resources_test`.
--
-- Historical migration `0017` is preserved byte-for-byte; execute this script ONCE
-- as `saved_resources_migrator` (or DB owner) right after `npm run db:migrate:prod -- up --confirm-production`
-- and immediately before `02-verify-privileges-and-rls.sql`.

REVOKE ALL ON TABLE app.users FROM saved_resources_owner;
GRANT USAGE ON SCHEMA app TO saved_resources_owner;
GRANT SELECT (id, email, email_verified, created_at) ON TABLE app.users TO saved_resources_owner;
