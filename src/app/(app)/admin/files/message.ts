import { plural } from "../../_personnel/format";
import { sizeText } from "./size";

/**
 * What a delete on Management, Files reports: the files deleted, the space actually freed, and any stored files still
 * to remove. On S3, a bucket that keeps versions keeps the deleted objects' space until its own lifecycle rule
 * removes them, so the message says so.
 */
export function deleteMessage(count: number, freed: number, pending: number, driver: string | undefined): string {
  const later = pending ? ` ${plural(pending, "stored file")} could not be removed yet; Signal 90 keeps trying.` : "";
  const versions = driver === "s3" ? " If your bucket keeps versions, older versions keep their space until your bucket's lifecycle rule removes them." : "";
  return `Deleted ${plural(count, "file")}. ${sizeText(freed)} freed.${later}${versions}`;
}
