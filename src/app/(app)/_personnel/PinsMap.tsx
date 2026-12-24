"use client";

import { GooglePinsMap, useGoogleMaps } from "@/ui/components/GoogleMap";
import { MapFallbackNotice, useMapConfig } from "@/ui/components/MapConfig";
import type { MapPin } from "@/ui/components/pin-groups";
import { LeafletMap } from "./LeafletMap";

type Props = Readonly<{
  pins: MapPin[];
  label: string;
  onSelect?: (ids: string[]) => void;
  className?: string;
  zoom?: number;
  center: { lat: number; lng: number; zoom: number };
  wheel?: "page" | "guarded";
}>;

/**
 * A map of pins on the agency's provider: Google when it is chosen and loads, else OpenStreetMap (with a note for
 * staff saying why). Same pins, same selection, same wheel rule either way.
 */
export function PinsMap({ pins, label, onSelect, className = "h-80", zoom = 13, center, wheel = "guarded" }: Props) {
  const config = useMapConfig();
  const google = useGoogleMaps(config);
  if (google.state === "ready" && google.maps) {
    return <GooglePinsMap maps={google.maps} pins={pins} label={label} onSelect={onSelect} className={className} zoom={zoom} center={center} wheel={wheel} />;
  }
  if (google.state === "loading") {
    // The same box, so the page does not jump when the map arrives.
    return <section aria-label={label} aria-busy="true" className={`ed-map w-full rounded-xl border border-line md:rounded-2xl ${className}`} />;
  }
  return (
    <div className="flex flex-col gap-2">
      <MapFallbackNotice config={config} failed={google.state === "failed"} />
      <LeafletMap tileUrl={config?.tileUrl ?? ""} attribution={config?.attribution ?? ""} pins={pins} label={label} onSelect={onSelect} className={className} zoom={zoom} center={center} wheel={wheel} />
    </div>
  );
}
