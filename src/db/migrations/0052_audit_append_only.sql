-- The audit log and the printed audit records are append-only for the app: every role other than the tables' owner
-- (the app's database role, extra_duty_app, holds every table right through the owner's default privileges) keeps
-- SELECT and INSERT but loses UPDATE, DELETE and TRUNCATE. The app never changes or removes an audit row. The release
-- step gives TRUNCATE back on the training database only, where the training reset empties every table.
DO $$
DECLARE
  role_name text;
BEGIN
  FOR role_name IN
    SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
    FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
    WHERE c.oid IN ('public.audit_log'::regclass, 'public.audit_records'::regclass)
      AND a.privilege_type IN ('UPDATE', 'DELETE', 'TRUNCATE')
      AND a.grantee <> c.relowner
  LOOP
    EXECUTE 'REVOKE UPDATE, DELETE, TRUNCATE ON public.audit_log, public.audit_records FROM ' || role_name;
  END LOOP;
END $$;
