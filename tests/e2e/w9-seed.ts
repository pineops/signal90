import PDFDocument from "pdfkit";
import type { Db } from "@/db/client";
import { w9s } from "@/db/schema";
import { storeFile } from "@/domain/files/files";

const W9_PDF = Buffer.from("%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n% Test W-9 (no real taxpayer data)\n%%EOF\n");

/**
 * A one-page W-9 a PDF reader can draw, unlike W9_PDF, so a quote can add it as a page. Its text is in Helvetica, which
 * pdfjs draws from its own standard fonts: the production build must still find them.
 */
export function drawableW9(name: string): Promise<Buffer> {
  const doc = new PDFDocument({ size: "LETTER" });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on("end", () => resolve(Buffer.concat(chunks))));
  doc.font("Helvetica").fontSize(18).text(`Form W-9 test for ${name} (no real taxpayer data)`, 72, 72);
  doc.end();
  return done;
}

/**
 * An approved W-9 for a person, stored encrypted like an upload, so they can sign up (the W-9 sign-up lock,
 * owner decision 2026-11-27) and invoices can attach it. Signed in January of the current year by default.
 */
export async function seedApprovedW9(db: Db, userId: string, signedOn = `${new Date().getFullYear()}-01-15`, body: Buffer = W9_PDF): Promise<void> {
  await seedW9(db, userId, "approved", signedOn, body);
}

/** A W-9 uploaded and waiting for review, stored the same way. */
export async function seedPendingW9(db: Db, userId: string, signedOn = `${new Date().getFullYear()}-01-15`): Promise<void> {
  await seedW9(db, userId, "pending", signedOn);
}

async function seedW9(db: Db, userId: string, status: "approved" | "pending", signedOn: string, body: Buffer = W9_PDF): Promise<void> {
  await db.transaction(async (tx) => {
    const file = await storeFile("system", tx, { kind: "w9", filename: "W-9.pdf", contentType: "application/pdf", body, ownerUserId: userId }, { only: "pdf" });
    await tx.insert(w9s).values({ userId, fileId: file.id, current: true, status, signedOn, reviewedAt: status === "approved" ? new Date() : null });
  });
}
