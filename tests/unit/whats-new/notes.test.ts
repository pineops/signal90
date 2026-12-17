import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { APP_VERSION, compareVersions, dateText, loadNotes, notesRoot, parseNotes } from "@/domain/whats-new/notes";

const SECTIONED = [
  "# 0.6.0, 2026-12-01",
  "",
  "## Everyone",
  "- Pages load faster.",
  "",
  "## Personnel",
  "- **Open spots.** Given-away spots show as open.",
  "- **To-do.**",
  "",
  "## Admins",
  "- **Sign-in limits.** They hold across restarts.",
  "",
].join("\n");
const NOTE = "# 0.6.0, 2026-12-01\n\n- Backup turns get shorter as the detail gets closer.\n- Coordinators get alerts for details they work.\n";

describe("What's new notes", () => {
  test("a notes file gives its version, date and bullets", () => {
    expect(parseNotes("0.6.0.md", NOTE)).toEqual({
      version: "0.6.0",
      date: "2026-12-01",
      sections: [{ bullets: [{ text: "Backup turns get shorter as the detail gets closer." }, { text: "Coordinators get alerts for details they work." }] }],
    });
  });

  test("a sectioned file gives each role's section in order, with bold leads", () => {
    expect(parseNotes("0.6.0.md", SECTIONED)).toEqual({
      version: "0.6.0",
      date: "2026-12-01",
      sections: [
        { title: "Everyone", bullets: [{ text: "Pages load faster." }] },
        { title: "Personnel", bullets: [{ lead: "Open spots.", text: "Given-away spots show as open." }, { lead: "To-do.", text: "" }] },
        { title: "Admins", bullets: [{ lead: "Sign-in limits.", text: "They hold across restarts." }] },
      ],
    });
  });

  test("a flat file can use bold leads too", () => {
    expect(parseNotes("0.6.0.md", "# 0.6.0, 2026-12-01\n- **Lead.** Rest.\n").sections).toEqual([{ bullets: [{ lead: "Lead.", text: "Rest." }] }]);
  });

  test("a sectioned file is refused when its sections or bold leads are wrong", () => {
    const head = "# 0.6.0, 2026-12-01\n\n";
    const bad: [string, RegExp][] = [
      ["## Vendors\n- A bullet.\n", /unknown section "Vendors"/],
      ["## Personnel\n- A.\n## Personnel\n- B.\n", /"Personnel" is repeated or out of order/],
      ["## Admins\n- A.\n## Coordinators\n- B.\n", /"Coordinators" is repeated or out of order/],
      ["## Personnel\n## Admins\n- A.\n", /"Personnel" has no bullets/],
      ["## Personnel\n- A.\n## Admins\n", /"Admins" has no bullets/],
      ["- A loose bullet.\n## Personnel\n- A.\n", /before the first section/],
      ["## Personnel\n- **Lead without an end. Rest.\n", /unclosed "\*\*"/],
      ["## Personnel\n- Text with **bold** inside.\n", /bold lead/],
      ["## Personnel\n- **Lead.** Rest with **more.\n", /bold lead/],
      ["## Personnel\n- **** Empty lead.\n", /bold lead/],
      ["### Personnel\n- A.\n", /bullet or a section/],
    ];
    for (const [body, why] of bad) {
      expect(() => parseNotes("0.6.0.md", head + body), body).toThrow(/^0\.6\.0\.md: /);
      expect(() => parseNotes("0.6.0.md", head + body), body).toThrow(why);
    }
  });

  test("a notes file is refused when it breaks the format", () => {
    expect(() => parseNotes("0.7.0.md", NOTE)).toThrow(/0\.7\.0\.md/);
    expect(() => parseNotes("0.6.0.md", NOTE.replace("2026-12-01", "Dec 1"))).toThrow(/0\.6\.0\.md/);
    expect(() => parseNotes("0.6.0.md", NOTE.replace("2026-12-01", "2026-13-01"))).toThrow(/0\.6\.0\.md/);
    expect(() => parseNotes("0.6.0.md", `${NOTE}Some prose.\n`)).toThrow(/0\.6\.0\.md/);
    expect(() => parseNotes("0.6.0.md", "# 0.6.0, 2026-12-01\n\n")).toThrow(/0\.6\.0\.md/);
    expect(() => parseNotes("0.6.0.md", "- No header.\n")).toThrow(/0\.6\.0\.md/);
  });

  test("versions compare by number, not text", () => {
    expect(compareVersions("0.10.0", "0.9.0")).toBeGreaterThan(0);
    expect(compareVersions("0.9.0", "0.10.0")).toBeLessThan(0);
    expect(compareVersions("1.2.3", "1.2.3")).toBe(0);
  });

  test("notes load newest first and skip the draft", async () => {
    const dir = mkdtempSync(join(tmpdir(), "whats-new-"));
    try {
      for (const [v, d] of [["0.2.0", "2026-01-02"], ["0.10.0", "2026-03-01"], ["0.1.0", "2026-01-01"]]) {
        writeFileSync(join(dir, `${v}.md`), `# ${v}, ${d}\n\n- Something changed.\n`);
      }
      writeFileSync(join(dir, "next.md"), "- A draft bullet.\n");
      expect((await loadNotes(dir)).map((n) => n.version)).toEqual(["0.10.0", "0.2.0", "0.1.0"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the app version matches package.json", () => {
    expect(APP_VERSION).toBe((JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")) as { version: string }).version);
  });

  test("dates read in plain English", () => {
    expect(dateText("2026-12-01")).toBe("December 1, 2026");
  });

  test("the shipped notes are well formed, cover this version and stay in date order", async () => {
    const root = notesRoot();
    const files = readdirSync(root).filter((f) => /^\d+\.\d+\.\d+\.md$/.test(f));
    for (const f of files) {
      const text = readFileSync(join(root, f), "utf8");
      parseNotes(f, text);
      expect(text, f).not.toMatch(/—|\p{Extended_Pictographic}/u);
    }
    const notes = await loadNotes();
    expect(notes.map((n) => n.version)).toContain(APP_VERSION);
    expect(notes[0].version).toBe(APP_VERSION);
    const dates = notes.map((n) => n.date);
    expect([...dates].sort((a, b) => b.localeCompare(a))).toEqual(dates);
  });

  test("the draft for the next release (next.md) is well formed, so it cannot ship broken", () => {
    const draft = readFileSync(join(notesRoot(), "next.md"), "utf8");
    // next.md has no header until release; a stand-in one lets the same parser check the rest. It is empty right after
    // a release, which is fine.
    if (draft.trim() !== "") expect(() => parseNotes("0.0.0.md", `# 0.0.0, 2000-01-01\n\n${draft}`)).not.toThrow();
    expect(draft).not.toMatch(/^# /m);
    expect(draft).not.toMatch(/—|\p{Extended_Pictographic}/u);
  });
});
