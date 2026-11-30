import { unzipSync } from "fflate";
import { hasMagic, parseMission, parseRadioContext } from "./parse";
import { OBS_MAGIC, PROBE_MAGIC, REL_MAGIC, type Mission } from "./types";

export interface IngestFile {
  path: string;
  data: Uint8Array;
}

export interface LoadedMission {
  name: string;
  mission: Mission;
  paths: string[];
  pcap: string[];
}

export interface IngestResult {
  missions: LoadedMission[];
  errors: string[];
}

interface Classified {
  sessions: IngestFile[];
  observations: IngestFile[];
  probes: IngestFile[];
  relationships: IngestFile[];
  contexts: IngestFile[];
  pcaps: IngestFile[];
}

const TEXT = new TextDecoder("utf-8", { fatal: false });
const MAX_UNZIPPED = 80 * 1024 * 1024;

export function ingestFiles(files: IngestFile[]): IngestResult {
  const normalized = files
    .map((file) => ({ path: normalizePath(file.path), data: file.data }))
    .filter((file) => file.path && !file.path.split("/").some((part) => part === ".." || part === "__MACOSX" || part === ".DS_Store"));

  const groups = new Map<string, IngestFile[]>();
  for (const file of normalized) {
    const directory = parentPath(file.path);
    const list = groups.get(directory);
    if (list) list.push(file);
    else groups.set(directory, [file]);
  }

  const missions: LoadedMission[] = [];
  const errors: string[] = [];
  for (const [directory, siblings] of groups) {
    const classified = classifyFiles(siblings);
    if (!hasMissionFiles(classified)) continue;

    const sessions = preferredSessions(classified.sessions);
    if (sessions.length > 1) {
      for (const session of sessions) {
        const loaded = loadOne(directory, siblings, classified, session);
        if (loaded.ok) missions.push(loaded.mission);
        else errors.push(loaded.error);
      }
      continue;
    }

    if (classified.observations.length > 1 && sessions.length === 0) {
      for (const observations of classified.observations) {
        const loaded = loadOne(directory, siblings, { ...classified, observations: [observations], probes: [], relationships: [] }, undefined, observations);
        if (loaded.ok) {
          if (classified.probes.length > 0 || classified.relationships.length > 0) {
            loaded.mission.mission.warnings.push({
              code: "empty-log",
              message: "This folder has several observation logs and no session.json, so probe and relationship files were skipped.",
            });
          }
          missions.push(loaded.mission);
        } else errors.push(loaded.error);
      }
      continue;
    }

    const loaded = loadOne(directory, siblings, classified, sessions[0]);
    if (loaded.ok) missions.push(loaded.mission);
    else errors.push(loaded.error);
  }

  if (missions.length === 0 && errors.length === 0) {
    errors.push("No recon mission files found. Choose the mission folder, its files, or a zip of that folder.");
  }
  return { missions, errors };
}

export function filesFromZip(bytes: Uint8Array): IngestFile[] {
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(bytes);
  } catch {
    throw new Error("That zip could not be read.");
  }
  let total = 0;
  const files: IngestFile[] = [];
  for (const [path, data] of Object.entries(entries)) {
    if (path.endsWith("/")) continue;
    total += data.length;
    if (total > MAX_UNZIPPED) throw new Error("That zip expands past 80 MB, so it was not opened.");
    files.push({ path, data });
  }
  return files;
}

function loadOne(
  directory: string,
  siblings: IngestFile[],
  classified: Classified,
  session?: IngestFile,
  observationsOverride?: IngestFile,
): { ok: true; mission: LoadedMission } | { ok: false; error: string } {
  const name = directory ? basename(directory) : "mission";
  let manifest: Record<string, unknown> = {};
  let sessionJson: string | undefined;
  if (session) {
    try {
      const parsed: unknown = JSON.parse(TEXT.decode(session.data));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return { ok: false, error: `${name}: session.json must be a JSON object` };
      }
      manifest = parsed as Record<string, unknown>;
      sessionJson = TEXT.decode(session.data);
    } catch (error) {
      return { ok: false, error: `${name}: invalid session.json (${error instanceof Error ? error.message : String(error)})` };
    }
  }

  const obsName = typeof manifest.observations === "string" ? manifest.observations : "obs.rlog";
  const probeName = typeof manifest.probes === "string" ? manifest.probes : "probes.rlog";
  const relName = typeof manifest.relationships === "string" ? manifest.relationships : "relations.rlog";
  const observations = observationsOverride ?? pickLog(siblings, classified.observations, obsName);
  const probes = pickLog(siblings, classified.probes, probeName);
  const relationships = pickLog(siblings, classified.relationships, relName);
  const contextFile = classified.contexts[0] ?? siblings.find((file) => basename(file.path).toLowerCase() === "radio-context.json");
  let contexts = undefined;
  if (contextFile) {
    const parsed = parseRadioContext(TEXT.decode(contextFile.data));
    if (parsed.error) return { ok: false, error: `${name}: ${parsed.error}` };
    contexts = parsed.contexts;
  }

  const parsed = parseMission({
    sessionJson,
    observations: observations?.data,
    probes: probes?.data,
    relationships: relationships?.data,
    contexts,
  });
  if (!parsed.ok) return { ok: false, error: `${name}: ${parsed.error}` };

  const capture = typeof parsed.mission.manifest.capture === "string" ? parsed.mission.manifest.capture : typeof manifest.capture === "string" ? manifest.capture : "";
  const pcap = siblings.filter((file) => isPcap(file, capture)).map((file) => basename(file.path));
  if (!session && pcap.length > 0 && parsed.mission.manifest.capture === "") {
    parsed.mission.manifest.capture = pcap[0];
  }

  return {
    ok: true,
    mission: {
      name,
      mission: parsed.mission,
      paths: siblings.map((file) => file.path),
      pcap,
    },
  };
}

function classifyFiles(files: IngestFile[]): Classified {
  const classified: Classified = { sessions: [], observations: [], probes: [], relationships: [], contexts: [], pcaps: [] };
  const used = new Set<IngestFile>();

  for (const file of files) {
    const base = basename(file.path).toLowerCase();
    if (base === "session.json") {
      classified.sessions.push(file);
      used.add(file);
    } else if (base === "radio-context.json") {
      classified.contexts.push(file);
      used.add(file);
    }
  }

  for (const file of files) {
    if (used.has(file)) continue;
    if (hasMagic(file.data, OBS_MAGIC)) {
      classified.observations.push(file);
      used.add(file);
    } else if (hasMagic(file.data, PROBE_MAGIC)) {
      classified.probes.push(file);
      used.add(file);
    } else if (hasMagic(file.data, REL_MAGIC)) {
      classified.relationships.push(file);
      used.add(file);
    }
  }

  for (const file of files) {
    if (used.has(file)) continue;
    const base = basename(file.path).toLowerCase();
    if (base === "obs.rlog" || base === "observations.rlog") {
      classified.observations.push(file);
      used.add(file);
    } else if (base === "probes.rlog") {
      classified.probes.push(file);
      used.add(file);
    } else if (base === "relations.rlog" || base === "relationships.rlog") {
      classified.relationships.push(file);
      used.add(file);
    }
  }

  for (const file of files) {
    if (used.has(file)) continue;
    if (isPcap(file, "")) {
      classified.pcaps.push(file);
      used.add(file);
    } else if (looksLikeSession(file.data)) {
      classified.sessions.push(file);
      used.add(file);
    }
  }

  return classified;
}

function hasMissionFiles(classified: Classified): boolean {
  return (
    classified.sessions.length > 0 ||
    classified.observations.length > 0 ||
    classified.probes.length > 0 ||
    classified.relationships.length > 0
  );
}

function preferredSessions(sessions: IngestFile[]): IngestFile[] {
  const named = sessions.filter((file) => basename(file.path).toLowerCase() === "session.json");
  return named.length > 0 ? named : sessions;
}

function pickLog(siblings: IngestFile[], classified: IngestFile[], name: string): IngestFile | undefined {
  return findSibling(siblings, name) ?? (classified.length === 1 ? classified[0] : findSibling(classified, name) ?? classified[0]);
}

function isPcap(file: IngestFile, capturePath: string): boolean {
  const base = basename(file.path).toLowerCase();
  if (base.endsWith(".pcap") || base.endsWith(".pcapng")) return true;
  if (base === "ap_sta_0.pcap") return true;
  if (!capturePath) return false;
  return base === basename(normalizePath(capturePath)).toLowerCase();
}

function looksLikeSession(data: Uint8Array): boolean {
  try {
    const parsed: unknown = JSON.parse(TEXT.decode(data));
    return !!parsed && typeof parsed === "object" && !Array.isArray(parsed) && (parsed as { schema?: unknown }).schema === 1;
  } catch {
    return false;
  }
}

function findSibling(files: IngestFile[], name: string): IngestFile | undefined {
  const exact = files.find((file) => basename(file.path) === name);
  if (exact) return exact;
  const lower = name.toLowerCase();
  return files.find((file) => basename(file.path).toLowerCase() === lower);
}

function normalizePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.?\//, "").replace(/\/+/g, "/");
}

function basename(path: string): string {
  const parts = path.split("/");
  return parts[parts.length - 1] ?? path;
}

function parentPath(path: string): string {
  const parts = path.split("/");
  parts.pop();
  return parts.join("/");
}
