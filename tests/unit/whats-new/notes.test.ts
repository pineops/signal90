import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { APP_VERSION, compareVersions, dateText, loadNotes, notesRoot, parseNotes } from "@/domain/whats-new/notes";

const NOTE = "# 0.6.0, 2026-12-01\n\n- Backup turns get shorter as the detail gets closer.\n- Coordinators get alerts for details they work.\n";

describe("What's new notes", () => {
  test("a notes file gives its version, date and bullets", () => {
    expect(parseNotes("0.6.0.md", NOTE)).toEqual({
      version: "0.6.0",
      date: "2026-12-01",
      bullets: ["Backup turns get shorter as the detail gets closer.", "Coordinators get alerts for details they work."],
    });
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
});
