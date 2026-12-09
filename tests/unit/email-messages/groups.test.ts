import { expect, test } from "vitest";
import { MESSAGE_GROUPS, MESSAGES } from "@/domain/email-messages/catalog";

// listMessages shows only the groups in MESSAGE_GROUPS, so a message in any other group could not be found to edit.
test("every listed message belongs to a group the Email messages list shows", () => {
  const groups: readonly string[] = MESSAGE_GROUPS;
  const missing = Object.entries(MESSAGES)
    .filter(([, d]) => !d.hidden && !groups.includes(d.group))
    .map(([key]) => key);
  expect(missing).toEqual([]);
});

test("the server emails are in the Server group", () => {
  expect(MESSAGES["server.backup_overdue"].group).toBe("Server");
  expect(MESSAGES["server.disk_low"].group).toBe("Server");
});
