"use client";

import { useState } from "react";
import { AddressField, addressValue, pinWire, type AddressValue } from "@/ui/components/AddressField";
import { FormField, Input, Select } from "@/ui/components/FormField";
import type { NewLocationWire } from "./detail-input";

export type LocationOption = { id: string; name: string; address: string | null };
export type LocationValue = { locationId: string; newLocation: NewLocationWire | null };

const NEW = "new";

/**
 * "Location" as a dropdown of the vendor's active locations plus "Add a new location", which asks for the name and
 * the address with its map pin, as the vendor's profile does. A new location is saved to the vendor when the form
 * saves. Drawn as grid items: the select, then the new location's fields across the whole row.
 */
export function LocationFields({ vendorId, locations, value, onChange }: Readonly<{ vendorId: string; locations: LocationOption[]; value: LocationValue; onChange: (v: LocationValue) => void }>) {
  // The address field's own state (lookup, suggestion, pin); the form keeps what goes on the wire.
  const [address, setAddress] = useState<AddressValue>(() => addressValue(value.newLocation?.address ?? ""));
  const n = value.newLocation;
  const choose = (id: string) => {
    if (id !== NEW) return onChange({ locationId: id, newLocation: null });
    setAddress(addressValue(""));
    onChange({ locationId: "", newLocation: { name: "", address: "" } });
  };
  const changeAddress = (v: AddressValue) => {
    setAddress(v);
    const pin = pinWire(v);
    onChange({ locationId: "", newLocation: { name: n?.name ?? "", address: v.address, ...(pin === undefined ? {} : { pin }) } });
  };
  return (
    <>
      <FormField label="Location" hint={vendorId && locations.length === 0 && !n ? "This vendor has no locations yet." : undefined}>
        <Select value={n ? NEW : value.locationId} onChange={(e) => choose(e.target.value)} disabled={!vendorId}>
          <option value="">No set location</option>
          {locations.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
              {l.address ? `, ${l.address}` : ""}
            </option>
          ))}
          <option value={NEW}>Add a new location</option>
        </Select>
      </FormField>
      {n ? (
        <div className="col-span-full flex flex-col gap-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField label="Location name">
              <Input value={n.name} onChange={(e) => onChange({ locationId: "", newLocation: { ...n, name: e.target.value } })} required maxLength={200} autoComplete="off" />
            </FormField>
          </div>
          <AddressField label="Address" hint="Optional. Street, city and ZIP. Used for the map pin." value={address} onChange={changeAddress} pin />
          <p className="m-0 text-xs text-muted">Saved to the vendor&apos;s locations for future details.</p>
        </div>
      ) : null}
    </>
  );
}
