-- Rewrites saved phone numbers as ###-###-#### where they hold 10 US digits (or 11 with a leading 1).
-- Anything else is left exactly as it was; it is checked again only when someone changes it.
-- us_phone returns the rewritten number, or null when the digits are not 10 (or 11 with a leading 1). It lives in
-- pg_temp: migrations run in one transaction on one connection, and it is dropped at the end.
CREATE FUNCTION pg_temp.us_phone(raw text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT CASE WHEN d ~ '^[0-9]{10}$' THEN substr(d, 1, 3) || '-' || substr(d, 4, 3) || '-' || substr(d, 7, 4) WHEN d ~ '^1[0-9]{10}$' THEN substr(d, 2, 3) || '-' || substr(d, 5, 3) || '-' || substr(d, 8, 4) END FROM (SELECT regexp_replace(raw, '[^0-9]', '', 'g') AS d) s $$;
--> statement-breakpoint
UPDATE "users" t SET "phone" = n.p FROM (SELECT id, pg_temp.us_phone("phone") AS p FROM "users" WHERE "phone" IS NOT NULL) n WHERE t.id = n.id AND n.p IS NOT NULL AND t."phone" <> n.p;
--> statement-breakpoint
UPDATE "vendors" t SET "phone" = n.p FROM (SELECT id, pg_temp.us_phone("phone") AS p FROM "vendors" WHERE "phone" IS NOT NULL) n WHERE t.id = n.id AND n.p IS NOT NULL AND t."phone" <> n.p;
--> statement-breakpoint
UPDATE "jobs" t SET "contact_phone" = n.p FROM (SELECT id, pg_temp.us_phone("contact_phone") AS p FROM "jobs" WHERE "contact_phone" IS NOT NULL) n WHERE t.id = n.id AND n.p IS NOT NULL AND t."contact_phone" <> n.p;
--> statement-breakpoint
UPDATE "settings" t SET "value" = jsonb_set(t."value", '{agency,phone}', to_jsonb(n.p)) FROM (SELECT id, pg_temp.us_phone(coalesce("value"->'agency'->>'phone', '')) AS p FROM "settings") n WHERE t.id = n.id AND n.p IS NOT NULL AND t."value"->'agency'->>'phone' <> n.p;
--> statement-breakpoint
DROP FUNCTION pg_temp.us_phone(text);
