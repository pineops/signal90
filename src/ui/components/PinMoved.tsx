/**
 * Reads out each arrow-key move of a map pin (WCAG 4.1.3). The text alternates between two forms, so a screen
 * reader reads a repeat move again.
 */
export function PinMoved({ moves }: Readonly<{ moves: number }>) {
  let text = "";
  if (moves > 0) text = moves % 2 ? "Pin moved" : "Pin moved.";
  return (
    <output aria-live="polite" className="sr-only">
      {text}
    </output>
  );
}
