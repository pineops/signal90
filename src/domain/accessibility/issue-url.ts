const REMOVED = "[removed]";
/** Every word with an "@" in it, so any email address, becomes "[removed]". */
const noEmails = (t: string) => t.split(/(\s+)/).map((w) => (w.includes("@") ? REMOVED : w)).join("");
/** A run of 7 or more digits, at most two separators between each, on one line: 555-0100, (555) 010-0199, 5550100199. */
const NUMBER = /\+?\(?\d(?:[ \t().-]{0,2}\d){6,}/g;
/**
 * A date standing on its own (2026-12-07, 12/07/2026), kept. One joined to digits before it by a dash, dot or slash
 * (+49-2026-12-07) is the end of a number, not a date. One after a space is its own date, even after a phone number.
 */
const DATE = /(?<![\d+][./-]?)\b(?:\d{4}-\d{1,2}-\d{1,2}|\d{1,2}\/\d{1,2}\/\d{2,4})\b/g;
const escape = (s: string) => s.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

/**
 * Every run of 7 or more digits taken out (a phone number, or anything else that could identify someone), dates kept:
 * only the text between dates is searched for numbers. Detail and invoice numbers are shorter.
 */
function noPhones(t: string): string {
  let out = "";
  let last = 0;
  for (const m of t.matchAll(DATE)) {
    out += t.slice(last, m.index).replaceAll(NUMBER, REMOVED) + m[0];
    last = m.index + m[0].length;
  }
  return out + t.slice(last).replaceAll(NUMBER, REMOVED);
}

/**
 * A listed phone number however it is written: its last 10 digits (or all, if fewer) with any separators between,
 * so +44 20 7946 0958, 0044 20 7946 0958 and 020 7946 0958 all match.
 */
function phonePattern(phone: string): RegExp | null {
  const digits = phone.replaceAll(/\D/g, "").slice(-10);
  return digits.length >= 7 ? new RegExp(digits.split("").join(String.raw`[\s().-]*`), "g") : null;
}

/** A word of a name worth taking out on its own: two letters or more, or any length outside the Latin alphabet (王). */
const nameWord = (w: string) => w.length >= 2 || /\P{Script=Latin}/u.test(w);

/** The text with every listed string, email address and phone number replaced by "[removed]". */
function redacted(text: string, redact: string[]): string {
  let out = text;
  const given = redact.map((x) => x.trim()).filter(Boolean);
  // Whole entries first (a full name, an address), then each word of a name on its own ("Jane", "Roe").
  for (const r of given) out = out.replaceAll(new RegExp(escape(r), "gi"), REMOVED);
  for (const p of given.map(phonePattern)) if (p) out = out.replaceAll(p, REMOVED);
  const words = given.filter((r) => !r.includes("@") && !/\d/.test(r)).flatMap((r) => r.split(/\s+/)).filter(nameWord);
  // Letters and digits in any script count as part of a word, so "Li" stays in "Lisa" but 李明 is found in 李明は.
  for (const w of words) out = out.replaceAll(new RegExp(String.raw`(?<![\p{L}\p{N}])${escape(w)}(?![\p{L}\p{N}])`, "giu"), REMOVED);
  return noPhones(noEmails(out));
}

/**
 * A link that opens a new GitHub issue in `repoUrl` for a report, filled in for an admin to read and submit. It holds the page,
 * the description and the day, with the reporter's and the agency's details taken out (`redact`, plus any email
 * address or phone number): nothing names the person or the agency.
 */
export function githubIssueUrl(r: { page: string; description: string; createdAt: Date }, redact: string[], repoUrl: string): string {
  const page = redacted(r.page, redact);
  const body = `${redacted(r.description, redact)}\n\nPage: ${page}\nReported: ${r.createdAt.toISOString().slice(0, 10)}`;
  const q = new URLSearchParams({ title: `Accessibility: ${page}`, body, labels: "accessibility" });
  return `${repoUrl}/issues/new?${q.toString()}`;
}
