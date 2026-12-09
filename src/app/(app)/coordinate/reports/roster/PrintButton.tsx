"use client";

import { Button } from "@/ui/components/Button";

/** Prints the page; navigation and the filters are left off the paper. */
export function PrintButton() {
  return (
    <Button variant="secondary" size="sm" onClick={() => window.print()}>
      Print
    </Button>
  );
}
