import type { HitlRequest, Part, TaskStateName } from "./a2a";

export type AgentRef = { namespace: string; name: string };

export type StoredMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
  thought?: string;
  parts?: Part[];
  statusText?: string;
  state?: TaskStateName;
  hitl?: HitlRequest;
  taskId?: string;
  error?: string;
  createdAt: string;
};

export type StoredSession = {
  id: string;
  userId: string;
  contextId: string | null;
  agent: AgentRef;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: StoredMessage[];
  taskId?: string;
  state?: TaskStateName;
};

export type AgentCard = {
  name?: string;
  description?: string;
  version?: string;
  capabilities?: { streaming?: boolean };
};

export type ListedAgent = AgentRef & {
  card: AgentCard | null;
  error: string | null;
};

export type SessionSummary = Omit<StoredSession, "messages"> & { messageCount: number };
