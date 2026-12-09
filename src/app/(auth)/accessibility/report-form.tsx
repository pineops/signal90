"use client";

import { useState } from "react";
import { Button } from "@/ui/components/Button";
import { FormField, Input, TextArea } from "@/ui/components/FormField";
import { FormMessage, type Message } from "../form-message";
import { submitReportAction } from "./actions";

const MAX = 4000;

/** The problem report form on the Accessibility page, for signed-in people. */
export function ReportForm({ from }: Readonly<{ from: string }>) {
  const [page, setPage] = useState(from);
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  return (
    <form
      aria-label="Report a problem"
      className="flex flex-col gap-4"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        const result = await submitReportAction({ page, description }).catch(() => null);
        setBusy(false);
        // The request failed on the way (or the reply was lost): the report may or may not have been saved.
        if (!result) setMessage({ text: "Could not confirm the report was sent. Check your connection, then try again.", tone: "danger" });
        else if (result.ok) {
          setDescription("");
          setMessage({ text: result.message, tone: "success" });
        } else setMessage({ text: result.error, tone: "danger" });
      }}
    >
      <FormField label="Page or screen" hint="Where it happened, such as Calendar or a detail's page.">
        <Input value={page} onChange={(e) => setPage(e.target.value)} maxLength={300} />
      </FormField>
      <FormField label="What happened" hint="What you were doing, what went wrong, and any assistive technology you use.">
        <TextArea value={description} onChange={(e) => setDescription(e.target.value)} required maxLength={MAX} rows={5} />
      </FormField>
      <Button type="submit" busy={busy} className="w-full md:w-fit">
        Send report
      </Button>
      <FormMessage message={message} />
    </form>
  );
}
