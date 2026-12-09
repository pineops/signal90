import { expect, test } from "vitest";
import { deleteMessage } from "@/app/(app)/admin/files/message";

const VERSIONS = " If your bucket keeps versions, older versions keep their space until your bucket's lifecycle rule removes them.";

test("the delete message reports the files deleted and the space freed", () => {
  expect(deleteMessage(2, 2048, 0, "local")).toBe("Deleted 2 files. 2 KB freed.");
  expect(deleteMessage(1, 2048, 1, "local")).toBe("Deleted 1 file. 2 KB freed. 1 stored file could not be removed yet; Signal 90 keeps trying.");
});

test("on S3, the delete message says a versioned bucket keeps older versions' space", () => {
  expect(deleteMessage(2, 2048, 0, "s3")).toBe(`Deleted 2 files. 2 KB freed.${VERSIONS}`);
});
