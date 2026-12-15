import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { AgentRef, StoredMessage, StoredSession } from "./types";

export type { AgentRef, StoredMessage, StoredSession };

/**
 * Portal-owned session index. kagent owns the conversation (contextId is the
 * Session id). This file only remembers, per user, which sessions to show
 * and a display transcript so reopening a chat does not depend on ListTasks.
 */

type Database = {
  sessions: StoredSession[];
  extraAgents: Array<AgentRef & { userId: string }>;
};

function dataFile(): string {
  return path.resolve(process.env.PORTAL_DATA || path.join(process.cwd(), "data", "portal.json"));
}

function readDb(): Database {
  try {
    const parsed = JSON.parse(readFileSync(dataFile(), "utf8")) as Database;
    return {
      sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
      extraAgents: Array.isArray(parsed.extraAgents) ? parsed.extraAgents : [],
    };
  } catch {
    return { sessions: [], extraAgents: [] };
  }
}

function writeDb(db: Database) {
  const file = dataFile();
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(db, null, 2));
  renameSync(tmp, file);
}

let chain: Promise<unknown> = Promise.resolve();

function update<T>(fn: (db: Database) => T): Promise<T> {
  const run = chain.then(() => {
    const db = readDb();
    const result = fn(db);
    writeDb(db);
    return result;
  });
  chain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export function listSessions(userId: string): Promise<StoredSession[]> {
  return update((db) =>
    db.sessions
      .filter((session) => session.userId === userId)
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1)),
  );
}

export function getSession(userId: string, id: string): Promise<StoredSession | undefined> {
  return update((db) => db.sessions.find((session) => session.userId === userId && session.id === id));
}

export function createSession(input: {
  userId: string;
  agent: AgentRef;
  title?: string;
}): Promise<StoredSession> {
  return update((db) => {
    const now = new Date().toISOString();
    const session: StoredSession = {
      id: crypto.randomUUID(),
      userId: input.userId,
      contextId: null,
      agent: input.agent,
      title: input.title?.trim() || "New chat",
      createdAt: now,
      updatedAt: now,
      messages: [],
    };
    db.sessions.push(session);
    return session;
  });
}

export function deleteSession(userId: string, id: string): Promise<boolean> {
  return update((db) => {
    const before = db.sessions.length;
    db.sessions = db.sessions.filter((session) => !(session.userId === userId && session.id === id));
    return db.sessions.length !== before;
  });
}

export function saveSession(userId: string, session: StoredSession): Promise<StoredSession | undefined> {
  return update((db) => {
    const index = db.sessions.findIndex((item) => item.userId === userId && item.id === session.id);
    if (index < 0) return undefined;
    const next = { ...session, userId, updatedAt: new Date().toISOString() };
    db.sessions[index] = next;
    return next;
  });
}

export function listExtraAgents(userId: string): Promise<AgentRef[]> {
  return update((db) =>
    db.extraAgents
      .filter((agent) => agent.userId === userId)
      .map(({ namespace, name }) => ({ namespace, name })),
  );
}

export function addExtraAgent(userId: string, agent: AgentRef): Promise<AgentRef> {
  return update((db) => {
    const exists = db.extraAgents.some(
      (item) => item.userId === userId && item.namespace === agent.namespace && item.name === agent.name,
    );
    if (!exists) db.extraAgents.push({ userId, ...agent });
    return agent;
  });
}

export function configuredAgents(): AgentRef[] {
  const raw = process.env.PORTAL_AGENTS || "kagent/banana-artist,kagent/cluster-operator";
  const agents: AgentRef[] = [];
  for (const entry of raw.split(",")) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const slash = trimmed.indexOf("/");
    if (slash <= 0 || slash === trimmed.length - 1) continue;
    agents.push({
      namespace: trimmed.slice(0, slash),
      name: trimmed.slice(slash + 1),
    });
  }
  return agents;
}
