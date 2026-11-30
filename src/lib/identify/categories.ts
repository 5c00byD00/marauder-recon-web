import type { Flag } from "./identify";
import type { Category, Confidence } from "./rules";

export const IDENTIFYING_CATEGORIES: readonly Category[] = ["alpr", "camera", "wearable", "hacking", "tracker", "beacon"];

export const CATEGORY_LABELS: Record<string, string> = {
  alpr: "ALPR",
  camera: "camera/doorbell",
  wearable: "smart glasses",
  hacking: "hacking tool",
  tracker: "tracker",
  beacon: "beacon",
  privacy: "randomized",
  activity: "activity",
  randomized: "randomized, can't identify",
};

/** OUIs that name a silicon vendor, not a finished product. Never promote these to a device category. */
const GENERIC_CHIP_VENDORS = [/^Espressif(\s|$)/i, /^REALTEK SEMICONDUCTOR/i, /Realtek Semiconductor/i];

export function isGenericChipVendor(vendor: string | null | undefined): boolean {
  if (!vendor) return false;
  return GENERIC_CHIP_VENDORS.some((pattern) => pattern.test(vendor));
}

const RANK: Record<Confidence, number> = { high: 3, medium: 2, low: 1 };

export interface CategoryChip {
  id: string;
  label: string;
  confidence: Confidence | null;
  ruleId?: string;
}

export function categoriesForDevice(device: { flags: Flag[]; randomized: boolean; vendor: string | null }): CategoryChip[] {
  const best = new Map<string, CategoryChip>();
  for (const flag of device.flags) {
    if (!IDENTIFYING_CATEGORIES.includes(flag.category)) continue;
    const current = best.get(flag.category);
    if (!current || RANK[flag.confidence] > RANK[current.confidence ?? "low"]) {
      best.set(flag.category, {
        id: flag.category,
        label: CATEGORY_LABELS[flag.category] ?? flag.category,
        confidence: flag.confidence,
        ruleId: flag.ruleId,
      });
    }
  }
  const chips = [...best.values()].sort((left, right) => left.label.localeCompare(right.label));
  if (chips.length > 0) return chips;
  if (device.randomized) {
    return [{ id: "randomized", label: "randomized, can't identify", confidence: "medium" }];
  }
  // An Espressif or Realtek OUI alone is not a category.
  if (isGenericChipVendor(device.vendor)) return [];
  return [];
}

export function categoryCounts(devices: Array<{ flags: Flag[]; randomized: boolean; vendor: string | null }>): Array<{ id: string; label: string; count: number }> {
  const counts = new Map<string, { label: string; count: number }>();
  for (const device of devices) {
    for (const chip of categoriesForDevice(device)) {
      const entry = counts.get(chip.id) ?? { label: chip.label, count: 0 };
      entry.count += 1;
      counts.set(chip.id, entry);
    }
  }
  return [...counts.entries()]
    .map(([id, entry]) => ({ id, ...entry }))
    .sort((left, right) => right.count - left.count || left.label.localeCompare(right.label));
}
