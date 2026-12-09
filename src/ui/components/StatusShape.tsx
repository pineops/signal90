import type { CalStatus } from "@/domain/calendar/calendar";
import { Icon } from "@/ui/icons";

/**
 * The shape that shows a calendar entry's status without relying on colour (WCAG 1.4.1). Drawn in the text colour, so
 * it stays when forced colours remove the stripe. The words are in the entry's screen-reader text.
 */
export const SHAPE: Record<CalStatus, "ring" | "dot" | "lock" | "dash" | "mail" | "cross"> = {
  open: "ring",
  filled: "dot",
  not_released: "lock",
  past: "dash",
  requested: "mail",
  canceled: "cross",
};

/** The colour each shape is drawn in: the status's stripe colour, or muted for a canceled detail. */
export const SHAPE_TEXT: Record<CalStatus, string> = {
  open: "text-cal-open",
  filled: "text-cal-filled",
  past: "text-cal-past",
  not_released: "text-cal-unreleased",
  requested: "text-coordinator-ink",
  canceled: "text-muted",
};

const SIZE = 12;

export function StatusShape({ status }: Readonly<{ status: CalStatus }>) {
  const shape = SHAPE[status];
  const common = { "data-shape": shape, className: `shrink-0 ${SHAPE_TEXT[status]}` };
  if (shape === "lock" || shape === "mail" || shape === "cross") return <Icon name={shape} size={SIZE} strokeWidth={2.4} {...common} />;
  return (
    <svg width={SIZE} height={SIZE} viewBox="0 0 24 24" aria-hidden="true" focusable="false" {...common}>
      {shape === "ring" ? <circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" strokeWidth="3" /> : null}
      {shape === "dot" ? <circle cx="12" cy="12" r="9" fill="currentColor" /> : null}
      {shape === "dash" ? <path d="M5 12h14" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" /> : null}
    </svg>
  );
}
