import { describe, expect, it } from "vitest";
import { observationLog, probeLog, relationshipLog, type RawObservation } from "../src/lib/recon/binary";
import { ingestFiles, type IngestFile } from "../src/lib/recon/ingest";
import { parseMission } from "../src/lib/recon/parse";

const AP: RawObservation = {
  elapsedMs: 1500,
  latitudeE6: 0,
  longitudeE6: 0,
  mac: "AA:BB:CC:00:00:01",
  rssi: -40,
  channel: 6,
  type: "a",
};
const BLE: RawObservation = {
  elapsedMs: 25_000,
  latitudeE6: 0,
  longitudeE6: 0,
  mac: "02:BE:AC:00:00:01",
  rssi: -70,
  channel: 0,
  type: "b",
};

const encoder = new TextEncoder();

function session(overrides: Record<string, unknown> = {}): Uint8Array {
  return encoder.encode(
    JSON.stringify({
      schema: 1,
      state: "complete",
      mode: "wifi",
      start_ms: 10,
      duration_ms: 1500,
      ap: 1,
      station: 0,
      ble: 0,
      ibeacon: 0,
      probe: 0,
      repeat: 0,
      deauth: 0,
      dropped: 0,
      gps_fix: false,
      observations: "obs.rlog",
      probes: "probes.rlog",
      relationships: "relations.rlog",
      capture: "/recon/m0006/ap_sta_0.pcap",
      ...overrides,
    }),
  );
}

function files(entries: Record<string, Uint8Array>): IngestFile[] {
  return Object.entries(entries).map(([path, data]) => ({ path, data }));
}

describe("empty and header-only logs", () => {
  it("loads a mission whose relations.rlog is 0 bytes", () => {
    const result = ingestFiles(
      files({
        "m0006/session.json": session(),
        "m0006/obs.rlog": observationLog([AP]),
        "m0006/probes.rlog": probeLog([]),
        "m0006/relations.rlog": new Uint8Array(0),
        "m0006/ap_sta_0.pcap": new Uint8Array([0xd4, 0xc3, 0xb2, 0xa1]),
      }),
    );
    expect(result.errors).toEqual([]);
    expect(result.missions).toHaveLength(1);
    expect(result.missions[0]?.name).toBe("m0006");
    expect(result.missions[0]?.mission.observations).toHaveLength(1);
    expect(result.missions[0]?.mission.relationships).toEqual([]);
    expect(result.missions[0]?.pcap).toEqual(["ap_sta_0.pcap"]);
    expect(result.missions[0]?.mission.manifest.mode).toBe("wifi");
    expect(result.missions[0]?.mission.warnings.some((warning) => warning.message.includes("REL1"))).toBe(false);
  });

  it("treats a 0-byte probes.rlog and a header-only relations.rlog as empty", () => {
    const result = ingestFiles(
      files({
        "m0001/session.json": session({ capture: "" }),
        "m0001/obs.rlog": observationLog([AP]),
        "m0001/probes.rlog": new Uint8Array(0),
        "m0001/relations.rlog": relationshipLog([]),
      }),
    );
    expect(result.errors).toEqual([]);
    expect(result.missions[0]?.mission.observations).toHaveLength(1);
    expect(result.missions[0]?.mission.relationships).toEqual([]);
  });

  it("loads an empty obs.rlog with zero observations and a soft notice", () => {
    const emptyFile = ingestFiles(
      files({
        "m0002/session.json": session({ mode: "ble", ap: 0, duration_ms: 0, capture: "" }),
        "m0002/obs.rlog": new Uint8Array(0),
      }),
    );
    expect(emptyFile.errors).toEqual([]);
    expect(emptyFile.missions[0]?.mission.observations).toEqual([]);
    expect(emptyFile.missions[0]?.mission.warnings.map((warning) => warning.code)).toContain("empty-log");
    expect(emptyFile.missions[0]?.mission.warnings[0]?.message).toMatch(/no observations/i);

    const headerOnly = parseMission({
      sessionJson: new TextDecoder().decode(session({ capture: "" })),
      observations: observationLog([]),
    });
    expect(headerOnly.ok).toBe(true);
    if (!headerOnly.ok) return;
    expect(headerOnly.mission.observations).toEqual([]);
    expect(headerOnly.mission.warnings.map((warning) => warning.code)).toContain("empty-log");
  });

  it("still rejects a relationships file that is neither empty nor REL1", () => {
    const result = ingestFiles(
      files({
        "m0003/session.json": session({ capture: "" }),
        "m0003/obs.rlog": observationLog([AP]),
        "m0003/relations.rlog": new Uint8Array([1, 2, 3, 4]),
      }),
    );
    expect(result.missions).toEqual([]);
    expect(result.errors.join(" ")).toMatch(/not a REL1 relationship log/);
  });
});

describe("missing session.json and magic-byte names", () => {
  it("builds a placeholder session from the logs and warns", () => {
    const result = ingestFiles(
      files({
        "m0008/obs.rlog": observationLog([BLE]),
        "m0008/probes.rlog": new Uint8Array(0),
        "m0008/relations.rlog": new Uint8Array(0),
      }),
    );
    expect(result.errors).toEqual([]);
    expect(result.missions).toHaveLength(1);
    const loaded = result.missions[0];
    expect(loaded?.name).toBe("m0008");
    expect(loaded?.mission.warnings.map((warning) => warning.code)).toContain("missing-session");
    expect(loaded?.mission.manifest.schema).toBe(1);
    expect(loaded?.mission.manifest.mode).toBe("ble");
    expect(loaded?.mission.manifest.duration_ms).toBe(25_000);
    expect(loaded?.mission.manifest.ble).toBe(1);
    expect(loaded?.mission.observations).toHaveLength(1);
  });

  it("identifies hash-named logs by RCN1/PRB1/REL1 magic and a schema-1 JSON session", () => {
    const result = ingestFiles(
      files({
        "uploads/a1b2c3d4": observationLog([AP]),
        "uploads/e5f6a7b8": probeLog([]),
        "uploads/c9d0e1f2": relationshipLog([]),
        "uploads/0199sess": session({ mode: "wifi", capture: "/recon/m0001/ap_sta_0.pcap" }),
        "uploads/ap_sta_0.pcap": new Uint8Array([0, 1, 2, 3]),
      }),
    );
    expect(result.errors).toEqual([]);
    expect(result.missions).toHaveLength(1);
    expect(result.missions[0]?.mission.observations).toHaveLength(1);
    expect(result.missions[0]?.mission.manifest.mode).toBe("wifi");
    expect(result.missions[0]?.pcap).toEqual(["ap_sta_0.pcap"]);
  });

  it("loads two mission folders from one selection", () => {
    const result = ingestFiles(
      files({
        "recon/m0001/session.json": session({ mode: "wifi", capture: "/recon/m0001/ap_sta_0.pcap" }),
        "recon/m0001/obs.rlog": observationLog([AP]),
        "recon/m0001/relations.rlog": new Uint8Array(0),
        "recon/m0001/ap_sta_0.pcap": new Uint8Array([1]),
        "recon/m0004/session.json": session({ mode: "ble", capture: "", ap: 0, ble: 1, duration_ms: 25_000 }),
        "recon/m0004/obs.rlog": observationLog([BLE]),
      }),
    );
    expect(result.errors).toEqual([]);
    expect(result.missions.map((mission) => mission.name).sort()).toEqual(["m0001", "m0004"]);
    expect(result.missions.find((mission) => mission.name === "m0001")?.pcap).toEqual(["ap_sta_0.pcap"]);
    expect(result.missions.find((mission) => mission.name === "m0004")?.mission.manifest.mode).toBe("ble");
  });
});
