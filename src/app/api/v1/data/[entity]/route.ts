import { auditDataAccess, readEntity } from "@/domain/export/export";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/registry";

/**
 * One page of a table's rows: `?updatedSince=`, `?cursor=` (the last page's nextCursor), `?limit=` and equality
 * filters on any other column. Admins and API keys only; secret columns never leave. A signed-in admin's read is
 * audited (an API key's request is audited when the key is checked).
 */
export const GET = apiHandler(routes["GET /data/{entity}"], async ({ actor, principal, params, query, run }) => {
  const { updatedSince, cursor, limit, ...filters } = query;
  const { rows, nextCursor } = await run(async (tx) => {
    const page = await readEntity(actor, tx, params.entity, { updatedSince, cursor, limit, filters: filters as Record<string, string> });
    if (principal.kind === "session") await auditDataAccess(actor, tx, { entity: params.entity, filters: Object.keys(filters), updatedSince, rows: page.rows.length });
    return page;
  });
  return Response.json({ data: rows, nextCursor }, { headers: { "cache-control": "no-store" } });
});
