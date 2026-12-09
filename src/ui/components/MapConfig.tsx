"use client";

import { createContext, useContext, type ReactNode } from "react";
import type { MapConfig } from "@/domain/settings/map-provider";
import { Notice } from "./Notice";

export type { MapConfig } from "@/domain/settings/map-provider";

const Ctx = createContext<MapConfig | null>(null);

/** The agency's map provider, tiles and default center from settings, for every map in the signed-in app. */
export function MapConfigProvider({ value, children }: Readonly<{ value: MapConfig; children: ReactNode }>) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useMapConfig(): MapConfig | null {
  return useContext(Ctx);
}

const RUNTIME_FAILURE = "Google Maps did not load here (the key may have been refused, or Google could not be reached), so this map uses OpenStreetMap. Saving is not affected. An admin can check the key under Management, Settings, Map.";

/**
 * For coordinators and admins only: why a map shows OpenStreetMap although Google is chosen (no key, a key that
 * cannot be read, a key Google refused). Nobody else sees it; their map just works.
 */
export function MapFallbackNotice({ config, failed }: Readonly<{ config: MapConfig | null; failed: boolean }>) {
  if (!config?.staff) return null;
  const text = config.warning ?? (failed ? RUNTIME_FAILURE : null);
  return text ? (
    <output className="block">
      <Notice tone="warning" as="div">
        {text}
      </Notice>
    </output>
  ) : null;
}
