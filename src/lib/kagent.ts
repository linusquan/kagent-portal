import { A2A_VERSION, HITL_EXTENSION } from "./a2a";
import type { AgentRef } from "./types";

/** Base URL of the kagent controller, or of the mock server. */
export function kagentUrl(): string {
  return (process.env.KAGENT_URL || "http://127.0.0.1:8787").replace(/\/$/, "");
}

export function agentEndpoint(agent: AgentRef): string {
  return `${kagentUrl()}/agents/${encodeURIComponent(agent.namespace)}/${encodeURIComponent(agent.name)}`;
}

/**
 * Headers for every kagent call. `userId` comes from the identity seam.
 * The browser's own headers are not copied through.
 */
export function kagentHeaders(userId: string, extra?: HeadersInit): Headers {
  const headers = new Headers(extra);
  headers.set("A2A-Version", A2A_VERSION);
  headers.set("A2A-Extensions", HITL_EXTENSION);
  headers.set("X-User-Id", userId);
  return headers;
}

export async function fetchAgentCard(agent: AgentRef, userId: string): Promise<unknown> {
  const response = await fetch(`${agentEndpoint(agent)}/.well-known/agent-card.json`, {
    headers: kagentHeaders(userId),
    cache: "no-store",
  });
  if (!response.ok) {
    throw new Error(`Card request failed (${response.status})`);
  }
  return response.json();
}
