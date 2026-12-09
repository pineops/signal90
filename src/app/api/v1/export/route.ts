import { sql } from "drizzle-orm";
import { allowLongTransaction } from "@/db/client";
import { assertCan } from "@/domain/auth/policy";
import { auditDataAccess, exportTables } from "@/domain/export/export";
import { agencyDayKey } from "@/domain/time/agency-time";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/registry";
import { streamFrom, writeZip } from "@/lib/zip";

export const dynamic = "force-dynamic";

/**
 * Every table as a zip of JSON or CSV files, streamed from one read-only snapshot. W-9 and other files are listed
 * by id, not included. Admins and API keys only. A signed-in admin's export is audited first, in its own transaction
 * (the snapshot is read-only; an API key's request is audited when the key is checked). The stream does the waiting,
 * so the response is returned as soon as the audit is written.
 */
export const GET = apiHandler(routes["GET /export"], async ({ actor, principal, query, run }) => {
  assertCan(actor, "data.readAll");
  if (principal.kind === "session") await run((tx) => auditDataAccess(actor, tx, { format: query.format }));
  const body = streamFrom((emit) =>
    run(async (tx) => {
      await tx.execute(sql`set transaction isolation level repeatable read read only`);
      // The download sets the pace: a slow or paused one must not end the export at the 2-minute idle limit.
      await allowLongTransaction(tx);
      await writeZip(exportTables(actor, tx, query.format), emit);
    }),
  );
  const day = agencyDayKey(new Date());
  return new Response(body, {
    headers: {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="signal-90-export-${day}-${query.format}.zip"`,
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    },
  });
});
