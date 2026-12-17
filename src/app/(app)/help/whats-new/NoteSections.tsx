import type { NoteBullet, NoteSection } from "@/domain/whats-new/notes";

const LIST = "m-0 flex max-w-[70ch] list-disc flex-col gap-1.5 pl-5";

function Bullets({ bullets }: Readonly<{ bullets: NoteBullet[] }>) {
  return (
    <ul className={LIST}>
      {bullets.map((b) => (
        <li key={`${b.lead ?? ""}|${b.text}`}>
          {b.lead ? (
            <>
              <strong className="font-semibold">{b.lead}</strong> {b.text}
            </>
          ) : (
            b.text
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * One version's notes inside its card (owner decision 2026-12-16): a flat file is one list, as before; a sectioned
 * file gets an h3 per role section (under the version's h2), each followed by its list. Text is drawn as text only.
 */
export function NoteSections({ sections }: Readonly<{ sections: NoteSection[] }>) {
  if (sections.length === 1 && !sections[0].title) return <Bullets bullets={sections[0].bullets} />;
  return (
    <>
      {sections.map((s) => (
        <div key={s.title} className="flex flex-col gap-1.5">
          <h3 className="m-0 text-sm font-semibold">{s.title}</h3>
          <Bullets bullets={s.bullets} />
        </div>
      ))}
    </>
  );
}
