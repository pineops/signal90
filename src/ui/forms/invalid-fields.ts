/**
 * The message for a save refused over its fields (WCAG 3.3.1): it names them, in form order, so it does not depend on
 * seeing the highlight. With no labels known it falls back to the highlight.
 */
export function invalidFieldsMessage(labels: string[]): string {
  if (labels.length === 0) return "Check the highlighted fields. Nothing was saved.";
  if (labels.length === 1) return `Check ${labels[0]}. Nothing was saved.`;
  return `Check these fields: ${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}. Nothing was saved.`;
}

/** Moves focus to the first field marked invalid in the form, after a refused save. */
export function focusFirstInvalid(form: HTMLFormElement | null): void {
  form?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
}
