import { and, eq } from "drizzle-orm";
import { jobPositions } from "@/db/schema";
import { assignPerson } from "@/domain/assignments/coordinator";
import { assertCan } from "@/domain/auth/policy";
import { jobVendorId } from "@/domain/auth/scope";
import { NotFoundError } from "@/domain/errors";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/registry";

/** Puts a person on one of the detail's positions, as Assign on the detail's roster does. */
export const POST = apiHandler(routes["POST /jobs/{id}/assign"], async ({ actor, params, body, run }) =>
  run(async (tx) => {
    // Allowed on this detail first, so the position check below tells nothing to someone who may not assign on it.
    assertCan(actor, "assignment.assign", { vendorId: await jobVendorId(tx, params.id) });
    const [position] = await tx.select({ id: jobPositions.id }).from(jobPositions).where(and(eq(jobPositions.id, body.positionId), eq(jobPositions.jobId, params.id)));
    if (!position) throw new NotFoundError("Position not found on this detail.");
    return assignPerson(actor, tx, position.id, body.userId, { overrideReason: body.overrideReason ?? undefined, notify: body.notify });
  }),
);
