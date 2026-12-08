/**
 * The detector registry (RFC #454 § 4.2). A plain module for now: phase 2
 * makes it a root service that platform plugins register into, as metering
 * sources and payment providers do, so a later detector is a plugin and
 * changes no route.
 */
import { batteryCharge } from "./detectors/battery-charge";
import { batteryVoltage } from "./detectors/battery-voltage";
import { gatewayOffline } from "./detectors/gateway-offline";
import { gridOutage } from "./detectors/grid-outage";
import type { Detector } from "./types";

/** The detectors that ship, in build order. */
export const BUNDLED_DETECTORS = {
  "gateway-offline": gatewayOffline,
  "grid-outage": gridOutage,
  "battery-charge": batteryCharge,
  "battery-voltage": batteryVoltage,
} as const;

export type BundledDetectorName = keyof typeof BUNDLED_DETECTORS;

export class DetectorRegistry {
  private readonly detectors = new Map<string, Detector<unknown>>();

  /** Adds a detector; the returned function removes it again. */
  register<P>(detector: Detector<P>): () => void {
    if (this.detectors.has(detector.name)) {
      throw new Error(`Detector "${detector.name}" is already registered`);
    }
    this.detectors.set(detector.name, detector as Detector<unknown>);
    // Removes only this registration: a detector registered under the name
    // since (a plugin reloaded) stays.
    return () => {
      if (this.detectors.get(detector.name) === detector) this.detectors.delete(detector.name);
    };
  }

  /** The detector of that name, or undefined: a stored rule may name one no longer installed. */
  resolve(name: string): Detector<unknown> | undefined {
    return this.detectors.get(name);
  }

  list(): Detector<unknown>[] {
    return [...this.detectors.values()];
  }
}

/** A registry holding the bundled detectors. */
export function createDetectorRegistry(): DetectorRegistry {
  const registry = new DetectorRegistry();
  for (const detector of Object.values(BUNDLED_DETECTORS)) registry.register(detector);
  return registry;
}
