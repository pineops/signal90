import { expect, test } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { BackupTurnsEditor } from "@/app/(app)/admin/_admin/BackupTurnsEditor";
import { SeniorityTiersEditor } from "@/app/(app)/admin/_admin/SeniorityTiersEditor";

/** A refused range row marks a control in it invalid and ties the row's message to it, so a save can focus it. */
function invalidControlDescription(html: string): string | undefined {
  const control = /<(?:input|select)[^>]*aria-invalid="true"[^>]*>/.exec(html)?.[0];
  const ids = control ? /aria-describedby="([^"]+)"/.exec(control)?.[1].split(" ") : [];
  return ids
    ?.map((id) => new RegExp(`id="${id}"[^>]*>([^<]+)<`).exec(html)?.[1])
    .filter(Boolean)
    .join(" ");
}

const none = () => undefined;

test("a refused backup turn range marks its first control invalid, described by the row's message", () => {
  const html = renderToStaticMarkup(
    <BackupTurnsEditor label="Backup turns" value={["24|120", "0|1500"]} error={undefined} rowErrors={{ "backupTurns.1": "Use 0 to 1440 minutes." }} onChange={none} />,
  );
  expect(invalidControlDescription(html)).toContain("Use 0 to 1440 minutes.");
});

test("a refused years of service range marks its first control invalid, described by the row's message", () => {
  const html = renderToStaticMarkup(
    <SeniorityTiersEditor
      label="Years of service"
      value={["0|0", "5|30"]}
      error={undefined}
      rowErrors={{ "seniorityTiers.1": "Years must go up." }}
      onChange={none}
      releaseTime="09:00"
    />,
  );
  expect(invalidControlDescription(html)).toContain("Years must go up.");
});
