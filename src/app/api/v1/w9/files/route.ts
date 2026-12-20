import { assertCan } from "@/domain/auth/policy";
import { assertAgencyStaff } from "@/domain/auth/roles";
import { agencyDayKey } from "@/domain/time/agency-time";
import { w9FilesZip } from "@/domain/w9/stored-files";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/registry";
import { streamFrom, writeZip } from "@/lib/zip";

export const dynamic = "force-dynamic";

/**
 * Every stored W-9 file as one zip, streamed: coordinators and admins, and API keys with the w9 scope. Each file read
 * is audited as a W-9 read in a short transaction of its own before its bytes go, so every file handed on stays in the
 * audit log even when the download stops part way, and no database connection is held while the browser reads. The
 * download is recorded as finished, which the delete of the stored files needs, only once the response has read the
 * whole zip: not when its last bytes are merely buffered, so a browser that cancels before the end leaves no record.
 * The manual still asks for the zip to be opened and checked before the delete. A file deleted while the download runs
 * is left out of the zip.
 */
export const GET = apiHandler(routes["GET /w9/files"], ({ actor, run }) => {
  assertAgencyStaff(actor);
  assertCan(actor, "w9.review");
  const zip = w9FilesZip(actor, run);
  const written = streamFrom((emit) => writeZip(zip.entries, emit)).getReader();
  // Pulled one read at a time (no read-ahead): the end is reached only when the response asks past the last bytes. A
  // cancel ends a read still waiting as done too, so a canceled download is never recorded as finished.
  let canceled = false;
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(out) {
        const next = await written.read();
        if (canceled) return;
        if (!next.done) return out.enqueue(next.value);
        await zip.finished();
        out.close();
      },
      cancel: (reason) => {
        canceled = true;
        return written.cancel(reason);
      },
    },
    { highWaterMark: 0 },
  );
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
