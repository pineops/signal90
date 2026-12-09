/** @jsxRuntime automatic */
/** @jsxImportSource react */
import { Document, Image, Page, renderToBuffer, StyleSheet, Text, View } from "@react-pdf/renderer";
import { currentMode } from "@/db/client";
import { TrainingMark } from "./training-mark";
import { AgencyHeader, formatDate, formatMoney, formatSpan, InvoicePage, QUOTE_NOTE, type InvoicePdfData } from "./invoice-pdf";
import { pdfPageImages, type PageImage } from "./pdf-pages";
import { keyedByContent } from "@/lib/list-keys";

/** One deputy's page in a quote: their invoice as it would be sent, and the W-9 asked for, if any. */
export type QuoteDeputy = {
  page: InvoicePdfData;
  /** A line about the deputy's W-9 when W-9s were asked for and none can be added; else null. */
  w9Note: string | null;
  /** The W-9 file to add after the deputy's page. */
  w9: Buffer | null;
};

export type QuotePdfData = { preparedAt: Date; deputies: QuoteDeputy[]; totalCents: number };

const W9_UNREADABLE = "The W-9 on file could not be added. Open it from their user page.";
/** Room the training band takes at the top of a W-9 page. */
const TRAINING_BAND = 36;

const s = StyleSheet.create({
  page: { fontFamily: "Helvetica", fontSize: 10, padding: 48, color: "#111111" },
  titleRow: { flexDirection: "row", justifyContent: "space-between", marginBottom: 18 },
  title: { fontSize: 20, fontFamily: "Helvetica-Bold" },
  muted: { color: "#444444", marginTop: 2 },
  bold: { fontFamily: "Helvetica-Bold" },
  right: { textAlign: "right" },
  section: { marginBottom: 16 },
  label: { fontSize: 8, color: "#666666", textTransform: "uppercase", marginBottom: 3 },
  head: { flexDirection: "row", justifyContent: "space-between", paddingVertical: 4, borderBottomWidth: 1, borderBottomColor: "#111111", fontFamily: "Helvetica-Bold", fontSize: 8, textTransform: "uppercase" },
  row: { flexDirection: "row", justifyContent: "space-between", paddingVertical: 4, borderBottomWidth: 0.5, borderBottomColor: "#cccccc" },
  total: { flexDirection: "row", justifyContent: "space-between", paddingVertical: 8, fontSize: 13, fontFamily: "Helvetica-Bold" },
  footer: { marginTop: 24, paddingTop: 10, borderTopWidth: 0.5, borderTopColor: "#cccccc" },
});

/** The cover: the detail, the vendor, a line per deputy and the total. Long rosters run onto more pages. */
function CoverPage({ d }: Readonly<{ d: QuotePdfData }>) {
  const first = d.deputies[0].page;
  return (
    <Page size="LETTER" style={s.page}>
      <TrainingMark />
      <AgencyHeader agency={first.agency} />
      <View style={s.titleRow}>
        <View>
          <Text style={s.title}>Quote</Text>
          <Text style={s.muted}>{`Billed to ${first.vendor.name}`}</Text>
        </View>
        <View style={s.right}>
          <Text style={s.bold}>{`Detail #${first.job.number}`}</Text>
          <Text style={s.muted}>{`Quote, prepared ${formatDate(d.preparedAt)}`}</Text>
        </View>
      </View>
      <View style={s.section}>
        <Text style={s.label}>Job</Text>
        <Text style={s.bold}>{`#${first.job.number} ${first.job.title}`}</Text>
        {first.job.location ? <Text>{first.job.location}</Text> : null}
        <Text>{formatSpan(first.job.startAt, first.job.endAt)}</Text>
      </View>
      <View style={s.head}>
        <Text>Deputy</Text>
        <Text>Amount</Text>
      </View>
      {keyedByContent(d.deputies, (x) => x.page.payee.email).map(({ key, item: { page } }) => (
        <View key={key} style={s.row} wrap={false}>
          <Text>{page.payee.name}</Text>
          <Text>{formatMoney(page.totalCents)}</Text>
        </View>
      ))}
      <View style={s.total} wrap={false}>
        <Text>Total</Text>
        <Text>{formatMoney(d.totalCents)}</Text>
      </View>
      <Text style={s.bold}>{QUOTE_NOTE}</Text>
      <View style={s.footer}>
        <Text>{`Each deputy's page follows. Questions: ${first.replyTo || "contact the agency"}`}</Text>
      </View>
    </Page>
  );
}

/** A page of a W-9, drawn at its own size. */
function W9Page({ image }: Readonly<{ image: PageImage }>) {
  const band = currentMode() === "training" ? TRAINING_BAND : 0;
  return (
    <Page size={[image.width, image.height]} style={{ padding: 0 }}>
      <TrainingMark />
      {/* react-pdf Image is a PDF primitive, not an HTML img. */}
      {/* eslint-disable-next-line jsx-a11y/alt-text */}
      <Image src={{ data: image.png, format: "png" }} style={{ width: image.width, height: image.height - band, objectFit: "contain" }} />
    </Page>
  );
}

type Rendered = { deputy: QuoteDeputy; note: string | null; w9Pages: PageImage[] };

/** Draws each W-9; one that cannot be read leaves a line on the deputy's page instead. */
async function drawW9s(deputies: QuoteDeputy[]): Promise<Rendered[]> {
  const out: Rendered[] = [];
  // Sequential: one W-9 in memory at a time.
  for (const deputy of deputies) {
    if (!deputy.w9) {
      out.push({ deputy, note: deputy.w9Note, w9Pages: [] });
      continue;
    }
    const pages = await pdfPageImages(deputy.w9).catch((err: unknown) => { // NOSONAR: one W-9 in memory at a time
      // Logged without the file or the person: the quote says it on the deputy's page.
      console.error("quote: a W-9 could not be drawn:", err instanceof Error ? err.message : err);
      return null;
    });
    out.push({ deputy, note: pages?.length ? null : W9_UNREADABLE, w9Pages: pages ?? [] });
  }
  return out;
}

/** Server only. The cover, then each deputy's page followed by their W-9 when one was added. */
export async function renderQuotePdf(data: QuotePdfData): Promise<Buffer> {
  const rendered = await drawW9s(data.deputies);
  return renderToBuffer(
    <Document language="en-US" title={`Quote for detail #${data.deputies[0].page.job.number}`}>
      <CoverPage d={data} />
      {keyedByContent(rendered, (r) => r.deputy.page.payee.email).flatMap(({ key, item: { deputy, note, w9Pages } }) => [
        <InvoicePage key={key} d={deputy.page} quote={{ w9: note }} />,
        ...keyedByContent(w9Pages, () => "w9").map((p) => <W9Page key={`${key} ${p.key}`} image={p.item} />),
      ])}
    </Document>,
  );
}
