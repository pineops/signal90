/**
 * The tile attribution from settings as Leaflet expects it. Leaflet writes attributions into the page as HTML, so
 * every character that could start markup is escaped: the saved text always shows as plain text, never as markup.
 */
export function attributionHtml(text: string): string {
  return text.replaceAll(/[&<>"']/g, (c) => `&#${c.codePointAt(0)};`);
}
