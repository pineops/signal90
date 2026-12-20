"use client";

import { useMemo } from "react";
import type { MapPin } from "../../_personnel/LeafletMap";
import { PinsMap } from "../../_personnel/PinsMap";

/** A small map with one pin for an officer safety address, on the agency's map provider. */
export function SafetyMap({ pin }: Readonly<{ pin: MapPin }>) {
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the pin is redrawn only when its place changes
  const pins = useMemo(() => [pin], [pin.id, pin.lat, pin.lng]);
  const center = useMemo(() => ({ lat: pin.lat, lng: pin.lng, zoom: 15 }), [pin.lat, pin.lng]);
  return <PinsMap pins={pins} label={pin.name} className="h-70 md:h-96" zoom={15} center={center} />;
}
