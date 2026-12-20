/** A backslash before the matched character: LIKE's escape. */
const ESCAPED = String.raw`\$&`;

/** An ILIKE pattern that finds `text` anywhere, its `%`, `_` and `\` taken as typed. */
export const containsPattern = (text: string): string => `%${text.replace(/[\\%_]/g, ESCAPED)}%`;
