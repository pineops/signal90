import { existsSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * What's new: one Markdown file per version in src/content/whats-new/<version>.md, shipped with the update (owner
 * decision 2026-12-02). Each file is a header line "# <version>, <YYYY-MM-DD>" and plain-English bullets, nothing
 * else. next.md holds the draft for the coming release and is never shown.
 *
 * Since 0.25.0 (owner decision 2026-12-16) a file may split its bullets into role sections, "## Everyone",
 * "## Personnel", "## Coordinators" and "## Admins", each at most once and in that order, and a bullet may start with
 * a bold lead, "- **Lead.** The rest.". Everyone who sees What's new sees every section. A file is either all flat
 * (older files: one untitled section) or all sectioned.
 */
export const NOTE_SECTIONS = ["Everyone", "Personnel", "Coordinators", "Admins"] as const;
export type NoteSectionTitle = (typeof NOTE_SECTIONS)[number];
export type NoteBullet = { lead?: string; text: string };
export type NoteSection = { title?: NoteSectionTitle; bullets: NoteBullet[] };
export type WhatsNew = { version: string; date: string; sections: NoteSection[] };
type Fail = (why: string) => never;

export { APP_VERSION } from "@/lib/app-version";

const VERSION_FILE = /^(\d+\.\d+\.\d+)\.md$/;
const HEADER = /^# (\d+\.\d+\.\d+), (\d{4})-(\d{2})-(\d{2})$/;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** Negative, zero or positive as a is older than, the same as, or newer than b. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** Reads one notes file; throws naming the file when it breaks the format. */
export function parseNotes(file: string, text: string): WhatsNew {
  const fail = (why: string): never => {
    throw new Error(`${file}: ${why}`);
  };
  const lines = text.replaceAll("\r\n", "\n").split("\n");
  const header = HEADER.exec(lines[0] ?? "") ?? fail('the first line must be "# <version>, <YYYY-MM-DD>"');
  const [, version, y, m, d] = header;
  if (`${version}.md` !== file) fail(`the header says ${version}`);
  const month = Number(m);
  const day = Number(d);
  if (month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(Number(y), month, 0)).getUTCDate()) fail("the date is not a real date");
  return { version, date: `${y}-${m}-${d}`, sections: parseSections(lines.slice(1), fail) };
}

/** The bullets after the header: one untitled section for a flat file, or the role sections in their fixed order. */
function parseSections(lines: string[], fail: Fail): NoteSection[] {
  const sections: NoteSection[] = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    if (line.startsWith("## ")) {
      sections.push(parseSectionLine(line.slice(3).trim(), sections, fail));
      continue;
    }
    if (!line.startsWith("- ") || !line.slice(2).trim()) fail(`every line after the header must be a bullet or a section: "${line}"`);
    if (!sections.length) sections.push({ bullets: [] });
    sections[sections.length - 1].bullets.push(parseBullet(line.slice(2).trim(), fail));
  }
  if (!sections.length) fail("there are no bullets");
  const empty = sections.find((s) => !s.bullets.length);
  if (empty) fail(`section "${empty.title}" has no bullets`);
  return sections;
}

function parseSectionLine(title: string, before: NoteSection[], fail: Fail): NoteSection {
  const at = NOTE_SECTIONS.indexOf(title as NoteSectionTitle);
  if (at < 0) fail(`unknown section "${title}"; sections are ${NOTE_SECTIONS.join(", ")}`);
  if (before.length && !before[0].title) fail(`bullets come before the first section ("${title}")`);
  const last = before.at(-1)?.title;
  if (last && NOTE_SECTIONS.indexOf(last) >= at) fail(`section "${title}" is repeated or out of order; the order is ${NOTE_SECTIONS.join(", ")}`);
  return { title: title as NoteSectionTitle, bullets: [] };
}

/** "**Lead.** The rest." as a bold lead and plain text. "**" is allowed only around a lead at the very start. */
function parseBullet(body: string, fail: Fail): NoteBullet {
  if (!body.startsWith("**")) {
    if (body.includes("**")) fail(`"**" is only for a bold lead at the start of a bullet: "${body}"`);
    return { text: body };
  }
  const end = body.indexOf("**", 2);
  if (end < 0) fail(`unclosed "**" in "${body}"`);
  const lead = body.slice(2, end).trim();
  const text = body.slice(end + 2).trim();
  if (!lead || text.includes("**")) fail(`"**" is only for a bold lead at the start of a bullet: "${body}"`);
  return { lead, text };
}

/** The notes folder under the app's folder (src is copied into the image). */
export function notesRoot(): string {
  return process.env.WHATS_NEW_DIR ?? join(/*turbopackIgnore: true*/ process.cwd(), "src", "content", "whats-new");
}

/** Every version's notes, newest first. The draft (next.md) is skipped. */
export async function loadNotes(root: string = notesRoot()): Promise<WhatsNew[]> {
  if (!existsSync(root)) return [];
  const files = readdirSync(root).filter((f) => VERSION_FILE.test(f));
  const notes = await Promise.all(files.map(async (f) => parseNotes(f, await readFile(join(/*turbopackIgnore: true*/ root, f), "utf8"))));
  return notes.sort((a, b) => compareVersions(b.version, a.version));
}

/** "2026-12-01" as "December 1, 2026". */
export function dateText(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return `${MONTHS[m - 1]} ${d}, ${y}`;
}
