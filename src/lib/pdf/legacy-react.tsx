/** @jsxRuntime automatic */
/** @jsxImportSource react */
import { Image, StyleSheet, Text, View } from "@react-pdf/renderer";
import { currentMode } from "@/db/client";
import { pdfLogoBox, type AgencyHeaderData } from "./invoice-pdf";

/**
 * The react-pdf pieces the documents not yet moved to the tagged module still use (batch cover, reports, audit record,
 * manual). Deleted with the last of them.
 */

const s = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", marginBottom: 24 },
  logo: { marginRight: 14, objectFit: "contain" },
  agencyName: { fontSize: 15, fontFamily: "Helvetica-Bold" },
  muted: { color: "#444444", marginTop: 2 },
});

function logoSource(logo: { bytes: Buffer; mimeType: string }) {
  const format = logo.mimeType === "image/png" ? "png" : "jpg";
  return { data: logo.bytes, format } as const;
}

/** Logo, agency name and Sheriff. */
export function AgencyHeader({ agency }: Readonly<{ agency: AgencyHeaderData }>) {
  return (
    <View style={s.header}>
      {/* react-pdf Image is a PDF primitive, not an HTML img. */}
      {/* eslint-disable-next-line jsx-a11y/alt-text */}
      {agency.logo ? <Image style={[s.logo, pdfLogoBox(agency.logo)]} src={logoSource(agency.logo)} /> : null}
      <View>
        <Text style={s.agencyName}>{agency.name}</Text>
        {agency.sheriffName ? <Text style={s.muted}>{`Sheriff ${agency.sheriffName}`}</Text> : null}
        {agency.address ? <Text style={s.muted}>{agency.address}</Text> : null}
        {agency.phone ? <Text style={s.muted}>{agency.phone}</Text> : null}
        {agency.website ? <Text style={s.muted}>{agency.website}</Text> : null}
      </View>
    </View>
  );
}

/** The band at the top of every page of every PDF made in training mode. Nothing outside training shows it. */
export function TrainingMark() {
  if (currentMode() !== "training") return null;
  return (
    <View fixed style={{ backgroundColor: "#fdecc8", borderColor: "#b45309", borderWidth: 1, borderStyle: "solid", padding: 4, marginBottom: 8 }}>
      <Text style={{ fontSize: 10, fontFamily: "Helvetica-Bold", color: "#7c2d12", textAlign: "center" }}>TRAINING: practice data only. This is not a real record.</Text>
    </View>
  );
}
