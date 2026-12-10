"use server";

import { deleteStoredFiles } from "@/domain/files/cleanup";
import { removeStoredObjects } from "@/domain/files/removals";
import { withTx } from "@/ui/shell/request";
import type { ActionResult } from "../../_personnel/result";
import { agencyActOutsideTx } from "../_admin/session";
import { deleteMessage } from "./message";

/**
 * Deletes the chosen files for good. The database change commits first, with a recorded removal of each stored
 * object; the objects are then removed at once where possible, and any that fail are tried again every 15 minutes
 * until removed. Only space actually freed is reported.
 */
export async function deleteFilesAction(ids: string[]): Promise<ActionResult> {
  return agencyActOutsideTx(async (actor) => {
    const done = await withTx((tx) => deleteStoredFiles(actor, tx, Array.isArray(ids) ? ids.map(String) : []));
    const { freed, pending } = await removeStoredObjects(done.removals);
    return { ok: true, message: deleteMessage(done.count, freed, pending, process.env.STORAGE_DRIVER) };
  });
}
