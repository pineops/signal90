import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { listedFile } from "@/domain/files/cleanup";
import { NotFoundError } from "@/domain/errors";
import { withTx } from "@/ui/shell/request";
import { Card } from "@/ui/components/Card";
import { PdfViewer } from "@/ui/components/PdfViewer";
import { PageTitle } from "../../../_personnel/TabLinks";
import { agencySettingsActor } from "../../_admin/session";

type Props = { params: Promise<{ id: string }> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The file the address names, if the Files page lists it; anything else is not found, the same as on the list. Read once per request. */
const load = cache(async (id: string) => {
  if (!UUID.test(id)) return null;
  const actor = await agencySettingsActor();
  return withTx(async (tx) => {
    try {
      return await listedFile(actor, tx, id);
    } catch (e) {
      if (e instanceof NotFoundError) return null;
      throw e;
    }
  });
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const found = await load((await params).id);
  return { title: found ? `File: ${found.filename}` : "File" };
}

/**
 * One PDF from Management, Files, drawn in the app's own viewer: the file route serves it under a sandbox that a
 * browser's built-in PDF viewer may refuse (final review, 2026-12-07). Images open from the file route itself.
 */
export default async function StoredFilePage({ params }: Readonly<Props>) {
  const { id } = await params;
  const found = await load(id);
  if (!found) notFound();
  return (
    <div className="flex flex-col gap-4.5">
      <p className="m-0 text-sm">
        <Link href="/admin">Management</Link> / <Link href="/admin/files">Files</Link>
      </p>
      <PageTitle sub="Check what it is before deciding to delete it.">{found.filename}</PageTitle>
      <Card>
        <PdfViewer src={`/api/v1/files/${id}`} title={found.filename} fallback={<>Go back to Files and try again.</>} className="h-[78vh] min-h-96" docName="the file" />
      </Card>
    </div>
  );
}
