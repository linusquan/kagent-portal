import { lstat, readdir, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";

/**
 * Lab-only view of files the agent uploaded on the host.
 *
 * The receiver writes `<PORTAL_ARTIFACT_ROOT>/<agent name>/<contextId>/<filename>`.
 * The agent name has no namespace. The directory is the A2A contextId already
 * stored on the session. Unset root means the feature is off.
 *
 * Names are a single path segment. The resolved real path has to stay inside
 * the root, so a symlink or a `..` segment cannot be read.
 */

export type SessionFile = {
  name: string;
  size: number;
  mtime: string;
  mediaType: string;
};

export type SessionFileBytes = {
  name: string;
  mediaType: string;
  bytes: Buffer;
};

const MEDIA: Record<string, string> = {
  html: "text/html",
  htm: "text/html",
  css: "text/css",
  js: "text/javascript",
  mjs: "text/javascript",
  json: "application/json",
  txt: "text/plain",
  md: "text/markdown",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  pdf: "application/pdf",
  csv: "text/csv",
};

export function artifactRoot(): string | null {
  const value = process.env.PORTAL_ARTIFACT_ROOT?.trim();
  return value ? value : null;
}

export function mediaTypeFor(name: string): string {
  const ext = path.extname(name).slice(1).toLowerCase();
  return MEDIA[ext] ?? "application/octet-stream";
}

/** One path segment. Rejects separators, `..`, and empty names. */
export function safeSegment(value: string): boolean {
  if (!value || value.length > 240) return false;
  if (value === "." || value === "..") return false;
  if (value.includes("\0") || value.includes("/") || value.includes("\\")) return false;
  return path.basename(value) === value;
}

function staysInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  if (!rel || path.isAbsolute(rel)) return false;
  return !rel.split(path.sep).includes("..");
}

async function realRoot(): Promise<string | null> {
  const configured = artifactRoot();
  if (!configured) return null;
  try {
    const info = await stat(configured);
    if (!info.isDirectory()) return null;
    return await realpath(configured);
  } catch {
    return null;
  }
}

/** Resolved directory `<root>/<agent>/<contextId>`, or null when it would leave the root. */
export function sessionArtifactDir(root: string, agentName: string, contextId: string): string | null {
  if (!safeSegment(agentName) || !safeSegment(contextId)) return null;
  const base = path.resolve(root);
  const dir = path.resolve(base, agentName, contextId);
  if (!staysInside(base, dir)) return null;
  return dir;
}

export function sessionArtifactFile(
  root: string,
  agentName: string,
  contextId: string,
  name: string,
): string | null {
  if (!safeSegment(name)) return null;
  const dir = sessionArtifactDir(root, agentName, contextId);
  if (!dir) return null;
  const file = path.resolve(dir, name);
  if (!staysInside(dir, file)) return null;
  return file;
}

async function realFile(agentName: string, contextId: string, name: string): Promise<string | null> {
  const root = await realRoot();
  if (!root) return null;
  const candidate = sessionArtifactFile(root, agentName, contextId, name);
  if (!candidate) return null;
  try {
    const info = await lstat(candidate);
    if (!info.isFile() && !info.isSymbolicLink()) return null;
    const real = await realpath(candidate);
    if (!staysInside(root, real)) return null;
    const target = await stat(real);
    if (!target.isFile()) return null;
    return real;
  } catch {
    return null;
  }
}

export async function listSessionFiles(agentName: string, contextId: string | null): Promise<SessionFile[]> {
  if (!contextId) return [];
  const root = await realRoot();
  if (!root) return [];
  const dir = sessionArtifactDir(root, agentName, contextId);
  if (!dir) return [];
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const files: SessionFile[] = [];
  for (const name of names) {
    const real = await realFile(agentName, contextId, name);
    if (!real) continue;
    try {
      const info = await stat(real);
      if (!info.isFile()) continue;
      files.push({
        name,
        size: info.size,
        mtime: info.mtime.toISOString(),
        mediaType: mediaTypeFor(name),
      });
    } catch {
      continue;
    }
  }
  files.sort((a, b) => (a.mtime < b.mtime ? -1 : a.mtime > b.mtime ? 1 : a.name.localeCompare(b.name)));
  return files;
}

type OwnedSession = { agent: { name: string }; contextId: string | null } | null | undefined;

/** `no-session` when the caller does not own the session. The route resolves the user first. */
export async function filesForSession(session: OwnedSession): Promise<SessionFile[] | "no-session"> {
  if (!session) return "no-session";
  return listSessionFiles(session.agent.name, session.contextId);
}

export async function bytesForSession(
  session: OwnedSession,
  name: string,
): Promise<SessionFileBytes | "no-session" | "no-file"> {
  if (!session) return "no-session";
  if (!session.contextId) return "no-file";
  const real = await realFile(session.agent.name, session.contextId, name);
  if (!real) return "no-file";
  try {
    const bytes = await readFile(real);
    return { name, mediaType: mediaTypeFor(name), bytes };
  } catch {
    return "no-file";
  }
}
