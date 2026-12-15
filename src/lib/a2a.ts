/**
 * kagent 1.0 A2A (HTTP JSON-RPC) types and pure helpers.
 *
 * Shapes follow the controller docs and the A2A v1 proto JSON mapping:
 * PascalCase methods, ROLE_* enums, TASK_STATE_* enums, and Part as a flat
 * oneof (`text` | `raw` | `url` | `data`) plus `filename` and `mediaType`.
 * Streaming is SSE: each `data:` line is a JSON-RPC response whose `result`
 * is a StreamResponse (`task` | `message` | `statusUpdate` | `artifactUpdate`).
 */

export const HITL_EXTENSION = "https://kagent.dev/extensions/hitl/v1";
export const A2A_VERSION = "1.0";

export type Part = {
  text?: string;
  /** Base64 file bytes. JSON encoding of the proto `raw` field. */
  raw?: string;
  url?: string;
  data?: unknown;
  filename?: string;
  mediaType?: string;
  metadata?: Record<string, unknown>;
};

export type Message = {
  messageId?: string;
  contextId?: string;
  taskId?: string;
  role?: string;
  parts?: Part[];
  metadata?: Record<string, unknown>;
  extensions?: string[];
};

export type TaskStatus = {
  state?: string;
  message?: Message;
  timestamp?: string;
};

export type Artifact = {
  artifactId?: string;
  name?: string;
  description?: string;
  parts?: Part[];
  metadata?: Record<string, unknown>;
};

export type Task = {
  id?: string;
  contextId?: string;
  status?: TaskStatus;
  artifacts?: Artifact[];
  history?: Message[];
  metadata?: Record<string, unknown>;
};

export type StatusUpdate = {
  taskId?: string;
  contextId?: string;
  status?: TaskStatus;
  final?: boolean;
  metadata?: Record<string, unknown>;
};

export type ArtifactUpdate = {
  taskId?: string;
  contextId?: string;
  artifact?: Artifact;
  append?: boolean;
  lastChunk?: boolean;
  metadata?: Record<string, unknown>;
};

export type StreamResult = {
  task?: Task;
  message?: Message;
  statusUpdate?: StatusUpdate;
  artifactUpdate?: ArtifactUpdate;
};

export type JsonRpcResponse = {
  jsonrpc?: string;
  id?: string | number | null;
  result?: StreamResult | Task | Message;
  error?: { code?: number; message?: string; data?: unknown };
};

export type HitlTool = {
  id: string;
  call_id?: string;
  name: string;
  args?: Record<string, unknown>;
};

export type ToolApprovalRequest = {
  type: "tool_approval_request";
  hint?: string;
  tools: HitlTool[];
  nested?: {
    subagent_name?: string;
    task_id?: string;
    context_id?: string;
    tools?: HitlTool[];
  } | null;
};

export type AskUserQuestion = {
  question: string;
  choices?: string[];
  multiple?: boolean;
};

export type AskUserRequest = {
  type: "ask_user_request";
  id: string;
  questions: AskUserQuestion[];
  hint?: string;
  nested?: { subagent_name?: string } | null;
};

export type HitlRequest = ToolApprovalRequest | AskUserRequest;

export type ToolApprovalResponse = {
  type: "tool_approval_response";
  approvals: Array<{
    id: string;
    approved: boolean;
    rejection_reason?: string;
  }>;
};

export type AskUserResponse = {
  type: "ask_user_response";
  id: string;
  answers: Array<{ answer: string[] }>;
};

export type HitlResponse = ToolApprovalResponse | AskUserResponse;

/** Canonical task state, without the TASK_STATE_ prefix. */
export type TaskStateName =
  | "submitted"
  | "working"
  | "completed"
  | "failed"
  | "canceled"
  | "rejected"
  | "input-required"
  | "auth-required"
  | "unknown";

export function normalizeState(state: string | undefined): TaskStateName {
  if (!state) return "unknown";
  const bare = state
    .trim()
    .toLowerCase()
    .replace(/^task_state_/, "")
    .replace(/_/g, "-");
  switch (bare) {
    case "submitted":
    case "working":
    case "completed":
    case "failed":
    case "canceled":
    case "cancelled":
    case "rejected":
    case "input-required":
    case "auth-required":
    case "unknown":
      return bare === "cancelled" ? "canceled" : bare;
    default:
      return "unknown";
  }
}

export function isPausedState(state: TaskStateName): boolean {
  return state === "input-required" || state === "auth-required";
}

export function partText(part: Part | undefined): string {
  return typeof part?.text === "string" ? part.text : "";
}

export function isThought(part: Part): boolean {
  const flag = part.metadata?.["kagent.dev/a2a/thought"];
  return flag === true || flag === "true";
}

export function joinText(parts: Part[] | undefined, skipThought = true): string {
  if (!parts?.length) return "";
  return parts
    .filter((part) => (skipThought ? !isThought(part) : true))
    .map((part) => partText(part))
    .join("");
}

export type HtmlArtifact = {
  id: string;
  title: string;
  html: string;
  partial: boolean;
};

/** Pull ```html fences out of assistant text. An unclosed fence is partial. */
export function extractHtmlArtifacts(text: string): HtmlArtifact[] {
  const fence = /```(?:html|HTML)\s*\r?\n?([\s\S]*?)```/g;
  const found: HtmlArtifact[] = [];
  let match: RegExpExecArray | null;
  let index = 0;
  let closedUpTo = 0;
  while ((match = fence.exec(text)) !== null) {
    const html = match[1] ?? "";
    found.push({
      id: `html-${index}`,
      title: htmlTitle(html) ?? `HTML ${index + 1}`,
      html,
      partial: false,
    });
    closedUpTo = match.index + match[0].length;
    index += 1;
  }
  const rest = text.slice(closedUpTo);
  const open = /```(?:html|HTML)\s*\r?\n?([\s\S]*)$/.exec(rest);
  if (open) {
    const html = open[1] ?? "";
    found.push({
      id: `html-${index}`,
      title: htmlTitle(html) ?? `HTML ${index + 1}`,
      html,
      partial: true,
    });
  }
  return found;
}

function htmlTitle(html: string): string | undefined {
  const titled = /<title>([^<]+)<\/title>/i.exec(html);
  const value = titled?.[1]?.trim();
  return value || undefined;
}

export type FileArtifact = {
  id: string;
  filename: string;
  mediaType: string;
  /** data: URL for raw bytes, or the remote url. */
  href: string;
  source: "raw" | "url";
};

export function fileArtifactsFromParts(parts: Part[] | undefined): FileArtifact[] {
  if (!parts?.length) return [];
  const files: FileArtifact[] = [];
  for (const part of parts) {
    const filename = part.filename || "file";
    const mediaType = part.mediaType || "application/octet-stream";
    const id = `file-${files.length}-${filename}`;
    if (typeof part.raw === "string" && part.raw.length > 0) {
      files.push({
        id,
        filename,
        mediaType,
        href: `data:${mediaType};base64,${part.raw}`,
        source: "raw",
      });
    } else if (typeof part.url === "string" && part.url.length > 0) {
      files.push({
        id,
        filename,
        mediaType,
        href: part.url,
        source: "url",
      });
    }
  }
  return files;
}

export function isImageMedia(mediaType: string): boolean {
  return mediaType.startsWith("image/");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asTools(value: unknown): HitlTool[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const tools: HitlTool[] = [];
  for (const item of value) {
    if (!isRecord(item) || typeof item.id !== "string" || typeof item.name !== "string") {
      return undefined;
    }
    tools.push({
      id: item.id,
      call_id: typeof item.call_id === "string" ? item.call_id : undefined,
      name: item.name,
      args: isRecord(item.args) ? item.args : {},
    });
  }
  return tools;
}

/** Read a HITL request off a status message. Returns undefined when absent. */
export function readHitlRequest(message: Message | undefined): HitlRequest | undefined {
  const payload = message?.metadata?.[HITL_EXTENSION];
  if (!isRecord(payload) || typeof payload.type !== "string") return undefined;
  if (payload.type === "tool_approval_request") {
    const nested = isRecord(payload.nested) ? payload.nested : undefined;
    const tools = asTools(nested?.tools) ?? asTools(payload.tools);
    if (!tools) return undefined;
    return {
      type: "tool_approval_request",
      hint: typeof payload.hint === "string" ? payload.hint : undefined,
      tools,
      nested: nested
        ? {
            subagent_name:
              typeof nested.subagent_name === "string" ? nested.subagent_name : undefined,
            task_id: typeof nested.task_id === "string" ? nested.task_id : undefined,
            context_id: typeof nested.context_id === "string" ? nested.context_id : undefined,
            tools: asTools(nested.tools),
          }
        : undefined,
    };
  }
  if (payload.type === "ask_user_request") {
    if (typeof payload.id !== "string" || !Array.isArray(payload.questions)) return undefined;
    const questions: AskUserQuestion[] = [];
    for (const item of payload.questions) {
      if (!isRecord(item) || typeof item.question !== "string") return undefined;
      questions.push({
        question: item.question,
        choices: Array.isArray(item.choices)
          ? item.choices.filter((choice): choice is string => typeof choice === "string")
          : undefined,
        multiple: item.multiple === true,
      });
    }
    return {
      type: "ask_user_request",
      id: payload.id,
      questions,
      hint: typeof payload.hint === "string" ? payload.hint : undefined,
    };
  }
  return undefined;
}

export type TurnSnapshot = {
  contextId?: string;
  taskId?: string;
  state: TaskStateName;
  /** Visible assistant text, artifacts concatenated in arrival order. */
  text: string;
  /** Reasoning parts, kept out of `text`. */
  thought: string;
  parts: Part[];
  statusText: string;
  hitl?: HitlRequest;
  error?: string;
};

type ArtifactBuf = { order: number; name?: string; parts: Part[] };

export function emptyTurn(): TurnSnapshot {
  return { state: "unknown", text: "", thought: "", parts: [], statusText: "" };
}

/**
 * Fold one JSON-RPC stream result into the turn.
 * Chunks that share an artifactId append. kagent documents that behavior
 * explicitly; the A2A `append` flag is honored when it is set.
 */
export function applyStreamResult(turn: TurnSnapshot, result: StreamResult | undefined): TurnSnapshot {
  if (!result) return turn;
  const next: TurnSnapshot = { ...turn, parts: [...turn.parts] };
  const buffers = new Map<string, ArtifactBuf>();
  // Rebuild buffers from the flat part list is lossy, so the accumulator
  // keeps artifact buffers on the function via a side map stored on the turn.
  const hidden = (next as TurnSnapshot & { __artifacts?: Map<string, ArtifactBuf> }).__artifacts;
  const artifacts = hidden ?? new Map<string, ArtifactBuf>();
  (next as TurnSnapshot & { __artifacts?: Map<string, ArtifactBuf> }).__artifacts = artifacts;

  const noteIds = (contextId?: string, taskId?: string) => {
    if (contextId) next.contextId = contextId;
    if (taskId) next.taskId = taskId;
  };

  if (result.task) {
    noteIds(result.task.contextId, result.task.id);
    if (result.task.status?.state) next.state = normalizeState(result.task.status.state);
    absorbStatusMessage(next, result.task.status?.message);
    if (result.task.artifacts) {
      for (const artifact of result.task.artifacts) {
        mergeArtifact(artifacts, artifact, false);
      }
    }
  }
  if (result.message) {
    noteIds(result.message.contextId, result.message.taskId);
    absorbStatusMessage(next, result.message);
  }
  if (result.statusUpdate) {
    noteIds(result.statusUpdate.contextId, result.statusUpdate.taskId);
    if (result.statusUpdate.status?.state) {
      next.state = normalizeState(result.statusUpdate.status.state);
    }
    absorbStatusMessage(next, result.statusUpdate.status?.message);
  }
  if (result.artifactUpdate) {
    noteIds(result.artifactUpdate.contextId, result.artifactUpdate.taskId);
    const append =
      result.artifactUpdate.append === true ||
      (result.artifactUpdate.append !== false &&
        artifacts.has(result.artifactUpdate.artifact?.artifactId || ""));
    mergeArtifact(artifacts, result.artifactUpdate.artifact, append);
  }

  const ordered = [...artifacts.values()].sort((a, b) => a.order - b.order);
  const parts = ordered.flatMap((artifact) => artifact.parts);
  next.parts = parts;
  next.text = joinText(parts, true);
  next.thought = parts.filter(isThought).map(partText).join("");
  return publicTurn(next);
}

function publicTurn(turn: TurnSnapshot): TurnSnapshot {
  const artifacts = (turn as TurnSnapshot & { __artifacts?: Map<string, ArtifactBuf> }).__artifacts;
  const copy = { ...turn };
  if (artifacts) {
    (copy as TurnSnapshot & { __artifacts?: Map<string, ArtifactBuf> }).__artifacts = artifacts;
  }
  return copy;
}

function absorbStatusMessage(turn: TurnSnapshot, message: Message | undefined) {
  if (!message) return;
  const text = joinText(message.parts, true).trim();
  if (text) turn.statusText = text;
  const hitl = readHitlRequest(message);
  if (hitl) turn.hitl = hitl;
}

function mergeArtifact(artifacts: Map<string, ArtifactBuf>, artifact: Artifact | undefined, append: boolean) {
  if (!artifact) return;
  const id = artifact.artifactId || `anon-${artifacts.size}`;
  const incoming = artifact.parts ?? [];
  const existing = artifacts.get(id);
  if (!existing || !append) {
    artifacts.set(id, {
      order: existing?.order ?? artifacts.size,
      name: artifact.name ?? existing?.name,
      parts: incoming.map(clonePart),
    });
    return;
  }
  const parts = existing.parts.map(clonePart);
  for (const part of incoming) {
    const last = parts[parts.length - 1];
    if (last && typeof part.text === "string" && typeof last.text === "string" && !part.raw && !part.url) {
      parts[parts.length - 1] = { ...last, text: last.text + part.text };
    } else {
      parts.push(clonePart(part));
    }
  }
  existing.parts = parts;
  if (artifact.name) existing.name = artifact.name;
}

function clonePart(part: Part): Part {
  return { ...part, metadata: part.metadata ? { ...part.metadata } : undefined };
}

/** Split an SSE byte stream into JSON-RPC responses. `rest` is an incomplete frame. */
export function parseSseBuffer(buffer: string): { messages: JsonRpcResponse[]; rest: string } {
  const normalized = buffer.replace(/\r\n/g, "\n");
  const frames = normalized.split("\n\n");
  const rest = frames.pop() ?? "";
  const messages: JsonRpcResponse[] = [];
  for (const frame of frames) {
    const data = frame
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (!data || data === "[DONE]") continue;
    try {
      messages.push(JSON.parse(data) as JsonRpcResponse);
    } catch {
      messages.push({ error: { message: "Invalid SSE data" } });
    }
  }
  return { messages, rest };
}

export function resultOf(message: JsonRpcResponse): StreamResult | undefined {
  const result = message.result;
  if (!result || typeof result !== "object") return undefined;
  if ("task" in result || "statusUpdate" in result || "artifactUpdate" in result || "message" in result) {
    return result as StreamResult;
  }
  return undefined;
}

/** Apply every complete SSE frame in `buffer` and return the leftover fragment. */
export function consumeSse(turn: TurnSnapshot, buffer: string): { turn: TurnSnapshot; rest: string } {
  const { messages, rest } = parseSseBuffer(buffer);
  let next = turn;
  for (const message of messages) {
    if (message.error) {
      next = {
        ...next,
        error: message.error.message || `JSON-RPC error ${message.error.code ?? ""}`.trim(),
        state: next.state === "unknown" ? "failed" : next.state,
      };
      continue;
    }
    next = applyStreamResult(next, resultOf(message));
  }
  return { turn: next, rest };
}

export type OutboundMessage = {
  text: string;
  contextId?: string;
  taskId?: string;
  hitl?: HitlResponse;
};

/** Build the A2A message kagent expects. HITL answers declare the extension. */
export function buildUserMessage(input: OutboundMessage): Message {
  const text =
    input.text.trim() ||
    (input.hitl?.type === "tool_approval_response"
      ? input.hitl.approvals.every((item) => item.approved)
        ? "Approved"
        : "Rejected"
      : input.hitl?.type === "ask_user_response"
        ? input.hitl.answers.flatMap((item) => item.answer).join(", ")
        : "");
  const message: Message = {
    messageId: crypto.randomUUID(),
    role: "ROLE_USER",
    parts: [{ text }],
  };
  if (input.contextId) message.contextId = input.contextId;
  if (input.taskId) message.taskId = input.taskId;
  if (input.hitl) {
    message.extensions = [HITL_EXTENSION];
    message.metadata = { [HITL_EXTENSION]: input.hitl };
  } else {
    // Request the extension on ordinary turns so a later pause is answerable.
    message.extensions = [HITL_EXTENSION];
  }
  return message;
}

/** Drop the in-memory artifact map so the snapshot can be stored as JSON. */
export function snapshotTurn(turn: TurnSnapshot): TurnSnapshot {
  return {
    contextId: turn.contextId,
    taskId: turn.taskId,
    state: turn.state,
    text: turn.text,
    thought: turn.thought,
    parts: turn.parts,
    statusText: turn.statusText,
    hitl: turn.hitl,
    error: turn.error,
  };
}

/** Read a byte stream of SSE frames into one turn. */
export async function readSseStream(
  stream: ReadableStream<Uint8Array>,
  onUpdate?: (turn: TurnSnapshot) => void,
): Promise<TurnSnapshot> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  let turn = emptyTurn();
  const publish = () => onUpdate?.(snapshotTurn(turn));
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    pending += decoder.decode(value, { stream: true });
    const consumed = consumeSse(turn, pending);
    turn = consumed.turn;
    pending = consumed.rest;
    publish();
  }
  pending += decoder.decode();
  if (pending.trim()) {
    const consumed = consumeSse(turn, pending.endsWith("\n\n") ? pending : `${pending}\n\n`);
    turn = consumed.turn;
    publish();
  }
  return snapshotTurn(turn);
}

export function buildSendBody(message: Message, id: string = crypto.randomUUID()) {
  return {
    jsonrpc: "2.0" as const,
    id,
    method: "SendStreamingMessage" as const,
    params: { message },
  };
}
