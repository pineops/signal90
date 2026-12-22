/** The extensions each checked file type may end in; the first is the one a wrong extension is replaced with. */
const EXTENSIONS: Record<string, readonly string[]> = {
  "application/pdf": ["pdf"],
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ["docx"],
  "application/msword": ["doc"],
  "image/jpeg": ["jpg", "jpeg"],
  "image/png": ["png"],
};

/** An extension longer than this is part of the name, not an extension worth keeping when the name is shortened. */
const MAX_EXTENSION = 15;

function splitExtension(name: string): { base: string; ext: string } {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? { base: name.slice(0, dot), ext: name.slice(dot + 1) } : { base: name, ext: "" };
}

/**
 * A file name that ends in its checked type's extension. Windows opens a saved download by its extension, not its
 * content type, so a PDF named "plan.hta" would run as a script; it becomes "plan.pdf". Other types are unchanged.
 */
export function nameForType(name: string, contentType: string): string {
  const allowed = EXTENSIONS[contentType];
  if (!allowed) return name;
  // Windows drops trailing dots and spaces, so "plan.hta." saves as "plan.hta".
  let end = name.length;
  while (end > 0 && (name[end - 1] === "." || name[end - 1] === " ")) end--;
  const trimmed = name.slice(0, end);
  const { base, ext } = splitExtension(trimmed);
  if (allowed.includes(ext.toLowerCase())) return trimmed;
  // Only a real extension is replaced; "Smith v. Jones" keeps its words and gains one.
  return `${/^[a-z0-9]{1,15}$/i.test(ext) ? base : trimmed || "file"}.${allowed[0]}`;
}

/**
 * Shortens a name to at most `max` UTF-16 units, keeping its extension and cutting the rest on whole characters, so a
 * long name still opens as its type and never ends in half a character.
 */
export function fitName(name: string, max: number): string {
  if (name.length <= max) return name;
  const { base, ext } = splitExtension(name);
  const keep = ext.length > 0 && ext.length <= MAX_EXTENSION;
  const suffix = keep ? `.${ext}` : "";
  let out = "";
  for (const ch of keep ? base : name) {
    if (out.length + ch.length > max - suffix.length) break;
    out += ch;
  }
  return out + suffix;
}
