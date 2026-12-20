import { cp, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrationsFolder } from "@/db/migrate";

/** A copy of the migrations folder that stops before `tag`. */
export async function foldersUpTo(tag: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "extra-duty-migrations-"));
  await cp(migrationsFolder, dir, { recursive: true });
  const journalPath = join(dir, "meta", "_journal.json");
  const journal = JSON.parse(await readFile(journalPath, "utf8")) as { entries: Array<{ tag: string }> };
  journal.entries = journal.entries.slice(0, journal.entries.findIndex((e) => e.tag === tag));
  await writeFile(journalPath, JSON.stringify(journal));
  return dir;
}
