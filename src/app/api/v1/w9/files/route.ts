import { allowLongTransaction } from "@/db/client";
import { assertCan } from "@/domain/auth/policy";
import { agencyDayKey } from "@/domain/time/agency-time";
import { w9FilesZipEntries } from "@/domain/w9/stored-files";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/registry";
import { streamFrom, writeZip } from "@/lib/zip";

export const dynamic = "force-dynamic";

/**
 * Every stored W-9 file as one zip, streamed: coordinators and admins, and API keys with the w9 scope. Each file read
 * is audited as a W-9 read in the download's transaction, which commits even when the download stops part way, so
 * every file that was read stays in the audit log. A file deleted while the download runs is left out of the zip.
 */
export const GET = apiHandler(routes["GET /w9/files"], ({ actor, run }) => {
  assertCan(actor, "w9.review");
  const body = streamFrom(async (emit) => {
    const stopped = await run(async (tx): Promise<Error | null> => {
      // The download sets the pace: a slow or paused one must not end it at the 2-minute idle limit.
      await allowLongTransaction(tx);
      try {
        await writeZip(w9FilesZipEntries(actor, tx), emit);
        return null;
      } catch (e) {
        return e instanceof Error ? e : new Error(String(e));
      }
    });
    if (stopped) throw stopped;
  });
  const day = agencyDayKey(new Date());
  return Promise.resolve(
    new Response(body, {
      headers: {
        "content-type": "application/zip",
        "content-disposition": `attachment; filename="w9-files-${day}.zip"`,
        "x-content-type-options": "nosniff",
        "cache-control": "no-store",
      },
    }),
  );
});
