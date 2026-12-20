import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const { adminSection } = (await import(pathToFileURL(resolve("scripts/release-body.mjs")).href)) as {
  adminSection: (migrations: string[]) => string;
};

describe("adminSection", () => {
  it("says so when there are no database changes", () => {
    expect(adminSection([])).toBe("## For administrators\n\nNo database changes in this release.\n");
  });
  it("lists migrations sorted, without the extension", () => {
    expect(adminSection(["0068_w9_received.sql", "0067_storage_removal_target.sql"])).toBe(
      "## For administrators\n\nDatabase changes: 0067_storage_removal_target, 0068_w9_received. The update applies them. Going back to an earlier version afterwards needs the backup the update made first (self-hosting guide, Undoing an update).\n",
    );
  });
});
