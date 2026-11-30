import { describe, expect, it } from "vitest";
import { analyze } from "../src/lib/identify/analyze";
import { categoriesForDevice, categoryCounts, isGenericChipVendor } from "../src/lib/identify/categories";
import { flagsForDevice } from "../src/lib/identify/identify";
import { vendorForMac } from "../src/lib/identify/oui";
import { buildDemoFiles } from "../src/demo/mission";
import { ingestFiles } from "../src/lib/recon/ingest";

function facts(mac: string, extras: Partial<Parameters<typeof flagsForDevice>[0]> = {}) {
  return flagsForDevice({
    mac,
    probeSsids: [],
    deauthCount: 0,
    loggedTypes: ["access-point"],
    rawTypes: [],
    recordIbeacon: null,
    ...extras,
  });
}

describe("device categories", () => {
  it("maps Blink, Nest, and Dropcam OUIs and Blink/Eufy SSIDs to camera/doorbell", () => {
    expect(categoriesForDevice({ flags: facts("70:AD:43:10:20:10"), randomized: false, vendor: vendorForMac("70:AD:43:10:20:10") }).map((chip) => chip.id)).toEqual(["camera"]);
    expect(facts("64:16:66:10:20:11").some((flag) => flag.ruleId === "nest-oui" && flag.confidence === "medium")).toBe(true);
    expect(facts("30:8C:FB:10:20:12").some((flag) => flag.ruleId === "dropcam-oui" && flag.confidence === "high")).toBe(true);

    const blinkSsid = facts("AA:BB:CC:00:00:20", { probeSsids: ["BLINK-12AB"], loggedTypes: ["station", "probe"] });
    expect(blinkSsid.map((flag) => flag.ruleId)).toContain("blink-ssid");
    expect(categoriesForDevice({ flags: blinkSsid, randomized: false, vendor: null }).map((chip) => chip.label)).toContain("camera/doorbell");

    const eufy = facts("AA:BB:CC:00:00:21", { probeSsids: ["OCEAN_E9A5FC"], loggedTypes: ["station", "probe"] });
    expect(eufy.map((flag) => flag.ruleId)).toContain("eufy-ssid");
    expect(categoriesForDevice({ flags: eufy, randomized: false, vendor: null })[0]?.label).toBe("camera/doorbell");
  });

  it("does not treat Google, Amazon, Espressif, or Realtek OUIs as a device category", () => {
    const google = "60:70:6C:10:20:01";
    const amazon = "84:28:59:10:20:01";
    const espressif = "24:0A:C4:10:20:0C";
    const realtek = "00:E0:4C:10:20:01";
    expect(vendorForMac(google)).toBe("Google, Inc.");
    expect(vendorForMac(amazon)).toBe("Amazon Technologies Inc.");
    expect(vendorForMac(espressif)).toMatch(/^Espressif/);
    expect(vendorForMac(realtek)).toMatch(/REALTEK SEMICONDUCTOR/i);
    expect(isGenericChipVendor(vendorForMac(espressif))).toBe(true);
    expect(isGenericChipVendor(vendorForMac(realtek))).toBe(true);
    expect(isGenericChipVendor(vendorForMac(google))).toBe(false);

    for (const mac of [google, amazon, espressif, realtek]) {
      const flags = facts(mac);
      const chips = categoriesForDevice({ flags, randomized: false, vendor: vendorForMac(mac) });
      expect(flags.map((flag) => flag.category).filter((category) => category !== "privacy" && category !== "activity")).toEqual([]);
      expect(chips).toEqual([]);
    }
  });

  it("labels a randomized MAC with no other hit as randomized, can't identify, but keeps Flipper as a hacking tool", () => {
    const unknownMac = "02:11:22:10:20:0E";
    const unknownFlags = facts(unknownMac, { loggedTypes: ["access-point"] });
    expect(categoriesForDevice({ flags: unknownFlags, randomized: true, vendor: null })).toEqual([
      { id: "randomized", label: "randomized, can't identify", confidence: "medium" },
    ]);

    const flipperFlags = flagsForDevice({
      mac: "02:F1:19:00:00:02",
      probeSsids: [],
      deauthCount: 0,
      loggedTypes: ["ble"],
      rawTypes: [],
      recordIbeacon: null,
      context: {
        mac: "02:F1:19:00:00:02",
        companyIds: [],
        serviceUuids: ["00003082-0000-1000-8000-00805f9b34fb"],
        announcedSsids: [],
      },
    });
    const chips = categoriesForDevice({ flags: flipperFlags, randomized: true, vendor: null });
    expect(chips.map((chip) => chip.label)).toEqual(["hacking tool"]);
    expect(chips.map((chip) => chip.label)).not.toContain("randomized, can't identify");
  });

  it("summarizes demo devices by category", () => {
    const ingested = ingestFiles(buildDemoFiles());
    const analysis = analyze(ingested.missions[0]!.mission);
    const counts = Object.fromEntries(categoryCounts(analysis.devices).map((entry) => [entry.id, entry.count]));
    expect(counts.camera).toBeGreaterThanOrEqual(8);
    expect(counts.alpr).toBeGreaterThanOrEqual(1);
    expect(counts.wearable).toBeGreaterThanOrEqual(1);
    expect(counts.hacking).toBeGreaterThanOrEqual(1);
    expect(counts.tracker).toBeGreaterThanOrEqual(1);
    expect(counts.randomized).toBeGreaterThanOrEqual(1);
    expect(analysis.devices.find((device) => device.mac === "70:AD:43:10:20:10")?.categories[0]?.label).toBe("camera/doorbell");
    expect(analysis.devices.find((device) => device.mac === "02:11:22:10:20:0E")?.categories[0]?.label).toBe("randomized, can't identify");
    expect(analysis.devices.find((device) => device.mac === "24:0A:C4:10:20:0C")?.categories).toEqual([]);
  });
});
