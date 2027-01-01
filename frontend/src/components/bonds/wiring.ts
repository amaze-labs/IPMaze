import { QueryClient } from "@tanstack/react-query";

import { CHOICES_KEY } from "@/components/common/useChoices";

/**
 * Invalidate every query touched by a bond/link change, so both the appliance
 * editor and the host editor refresh after any wiring operation.
 * `["appliance"]` is a prefix of `["appliance", id]`, so a single invalidate
 * covers all per-appliance detail queries.
 */
export function invalidateWiring(qc: QueryClient): void {
  for (const key of [
    ["appliances"],
    ["appliance"],
    ["appliance-links"],
    ["hosts"],
    ["interfaces"],
    ["bonds"],
    // A bond device row / interface carries an address: usage + address lists.
    ["networks"],
    // …and the site overview aggregates both (allocation, a host's site).
    ["sites"],
    // …and what the open pickers offer.
    CHOICES_KEY,
  ]) {
    qc.invalidateQueries({ queryKey: key });
  }
}
