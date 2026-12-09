import Image from "next/image";
import { containSize, logoSlot, type LogoPlace } from "@/lib/logo-fit";

export type AgencyLogoData = { fileId: string; width: number; height: number; transparent: boolean };

const PLATE: Record<Exclude<LogoPlace, "pdf">, string> = {
  signIn: "rounded-2xl border border-line p-2.5",
  header: "rounded-sm p-0.5",
};

/**
 * The agency logo in its slot: the square slot for round, square and tall logos, the wider one for logos about
 * 1.3:1 and wider. Always contained, never cropped or stretched. It sits on a white tile by day and at night
 * (owner, 2026-12-05): a white-backed logo blends into it with no seam, and dark artwork on a transparent logo
 * stays readable on the dark surface. The agency's name is printed beside it,
 * so the image itself is decorative unless `alt` names it (where the logo is shown on its own).
 */
export function AgencyLogo({ logo, place, alt = "" }: Readonly<{ logo: AgencyLogoData; place: Exclude<LogoPlace, "pdf">; alt?: string }>) {
  const slot = logoSlot(place, logo.width, logo.height);
  const size = containSize(logo.width, logo.height, slot);
  return (
    <span data-logo-shape={slot.shape} className={`inline-flex shrink-0 items-center justify-center bg-logo-plate ${PLATE[place]}`}>
      <Image src={`/api/v1/agency/logo?v=${logo.fileId}`} alt={alt} width={size.width} height={size.height} unoptimized priority={place === "signIn"} className="block object-contain" style={{ width: size.width, height: size.height }} />
    </span>
  );
}
