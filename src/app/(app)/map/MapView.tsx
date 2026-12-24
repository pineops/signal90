"use client";

import { useMemo, useState } from "react";
import { ButtonLink } from "@/ui/components/Button";
import { Card } from "@/ui/components/Card";
import { MapsLink } from "@/ui/components/MapsLink";
import Link from "next/link";
import { PayLabel, payRangeText } from "@/ui/components/PayLabel";
import type { MapPin } from "@/ui/components/pin-groups";
import { PinsMap } from "../_personnel/PinsMap";

export type MapJob = {
  id: string;
  number: number;
  vendorName: string;
  title: string;
  when: string;
  /** What the dot's spoken name starts with: the date and start time, "Dec 14, 7:45a". */
  pinLabel: string;
  where: string;
  address: string | null;
  lat: number;
  lng: number;
  totalCents: number;
  rateCents: number;
  upTo: { totalCents: number; rateCents: number };
  safety: boolean;
  /** Held by a coordinator: shown so staff and people on it know why it takes no sign-ups. */
  held: boolean;
};

/** The map and what was chosen on it: one detail's card, or a list of the details that share a place. */
export function MapView({ jobs, center }: Readonly<{ jobs: MapJob[]; center: { lat: number; lng: number; zoom: number } }>) {
  const [chosen, setChosen] = useState<string[]>([]);
  const pins: MapPin[] = useMemo(
    () => jobs.map((j) => ({ id: j.id, lat: j.lat, lng: j.lng, label: j.pinLabel, name: `${j.pinLabel}. ${j.vendorName}, ${j.when}, ${payRangeText(j, j.upTo)}${j.held ? ", held" : ""}` })),
    [jobs],
  );
  const picked = jobs.filter((j) => chosen.includes(j.id));
  const job = picked.length === 1 ? picked[0] : null;
  return (
    <div className="flex flex-col gap-3">
      <PinsMap pins={pins} label="Map of details" onSelect={setChosen} center={center} className="h-[55vh] min-h-80" wheel="page" />
      <div className="flex flex-col gap-3" data-testid="map-choice">
      <output className="block" aria-live="polite">
        {job ? (
          <Card tone="accent">
            <div className="flex items-start justify-between gap-3">
              <span className="flex flex-col">
                <b>{job.vendorName}</b>
                <span className="text-sm text-muted">{job.title}</span>
              </span>
              <PayLabel totalCents={job.totalCents} rateCents={job.rateCents} upTo={job.upTo} />
            </div>
            <p className="m-0 text-sm text-muted">
              {job.when}. {job.where}
              {job.safety ? " Officer safety information on the detail." : ""}
              {job.held ? " Held: no new sign-ups for now." : ""}
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <ButtonLink href={`/jobs/${job.number}`}>View detail</ButtonLink>
              <MapsLink address={job.address} lat={job.lat} lng={job.lng} />
            </div>
          </Card>
        ) : (
          <p className="m-0 text-sm text-muted">
            {picked.length > 1 ? `${picked.length} details at this place, listed below.` : "Choose a dot to see the detail. A number is that many details close together: choose it to zoom in."}
          </p>
        )}
      </output>
      {picked.length > 1 ? (
        <Card tone="accent">
          <ul aria-label="Details at this place" className="m-0 flex max-h-96 list-none flex-col divide-y divide-line overflow-y-auto p-0">
            {picked.map((j) => (
              <li key={j.id} className="flex items-start justify-between gap-3 py-2">
                <span className="flex min-w-0 flex-col">
                  <Link href={`/jobs/${j.number}`} className="font-semibold text-link underline">
                    {j.vendorName}, {j.when}
                  </Link>
                  <span className="text-sm text-muted">
                    {j.title}
                    {j.held ? ". Held: no new sign-ups for now." : ""}
                  </span>
                </span>
                <PayLabel totalCents={j.totalCents} rateCents={j.rateCents} upTo={j.upTo} />
              </li>
            ))}
          </ul>
          <MapsLink address={picked[0].address} lat={picked[0].lat} lng={picked[0].lng} />
        </Card>
      ) : null}
      </div>
    </div>
  );
}
