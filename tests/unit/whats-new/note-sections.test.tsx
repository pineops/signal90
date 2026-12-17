import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { NoteSections } from "@/app/(app)/help/whats-new/NoteSections";
import { parseNotes } from "@/domain/whats-new/notes";

const head = "# 0.6.0, 2026-12-01\n\n";
const draw = (body: string) => renderToStaticMarkup(<NoteSections sections={parseNotes("0.6.0.md", head + body).sections} />);

test("a flat file draws one list of plain bullets and no section headings", () => {
  const html = draw("- Pages load faster.\n- Filters are quicker.\n");
  expect(html).toBe('<ul class="m-0 flex max-w-[70ch] list-disc flex-col gap-1.5 pl-5"><li>Pages load faster.</li><li>Filters are quicker.</li></ul>');
});

test("a sectioned file draws an h3 per role, in order, with the bold lead in <strong>", () => {
  const html = draw("## Personnel\n- **Open spots.** Given-away spots show as open.\n\n## Admins\n- Limits hold across restarts.\n");
  expect([...html.matchAll(/<h3[^>]*>([^<]*)<\/h3>/g)].map((m) => m[1])).toEqual(["Personnel", "Admins"]);
  expect(html).not.toMatch(/<h[124]/);
  expect(html).toContain("<li><strong");
  expect(html).toMatch(/<strong[^>]*>Open spots\.<\/strong> Given-away spots show as open\.<\/li>/);
  expect(html).toContain("<li>Limits hold across restarts.</li>");
});

test("note text is drawn as text, never as markup", () => {
  const html = draw("## Everyone\n- **<b>Lead</b>** <img src=x onerror=alert(1)> and _under_ [link](x)\n");
  expect(html).not.toContain("<img");
  expect(html).not.toContain("<b>");
  expect(html).toContain("&lt;img src=x onerror=alert(1)&gt; and _under_ [link](x)");
});
