"use client";

import {
  AssistantRuntimeProvider,
  useExternalStoreRuntime,
  type AppendMessage,
  type ThreadMessageLike,
} from "@assistant-ui/react";
import { MenuIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  extractHtmlArtifacts,
  fileArtifactsFromParts,
  isPausedState,
  readSseStream,
  type HitlResponse,
  type TurnSnapshot,
} from "@/src/lib/a2a";
import type { SessionFile } from "@/src/lib/artifacts";
import type { Skill } from "@/src/lib/skills";
import type { ListedAgent, SessionSummary, StoredMessage, StoredSession } from "@/src/lib/types";
import { ApprovalBar } from "./approval-bar";
import { ArtifactPanel, type PanelItem } from "./artifact-panel";
import { Thread } from "./thread";

function textOf(message: AppendMessage): string {
  return message.content
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("")
    .trim();
}

function toThreadMessage(message: StoredMessage): ThreadMessageLike {
  const running = message.state === "working" || message.state === "submitted";
  const visible = message.text || message.statusText || message.error || "";
  const content: ThreadMessageLike["content"] = [
    ...(message.thought ? [{ type: "reasoning" as const, text: message.thought }] : []),
    { type: "text" as const, text: visible },
  ];
  return {
    id: message.id,
    role: message.role,
    content,
    createdAt: new Date(message.createdAt),
    status:
      message.role !== "assistant"
        ? undefined
        : running
          ? { type: "running" }
          : message.state === "failed"
            ? { type: "incomplete", reason: "error", error: message.error ?? "The turn failed" }
            : message.state === "canceled"
              ? { type: "incomplete", reason: "cancelled" }
              : { type: "complete", reason: "stop" },
  };
}

function applySnapshot(message: StoredMessage, turn: TurnSnapshot): StoredMessage {
  return {
    ...message,
    text: turn.text,
    thought: turn.thought || undefined,
    parts: turn.parts,
    statusText: turn.statusText || undefined,
    state: turn.state,
    hitl: turn.hitl,
    taskId: turn.taskId,
    error: turn.error,
  };
}

type DiskFile = SessionFile & { html?: string };

function panelItems(messages: StoredMessage[], sessionId: string | null, files: DiskFile[]): PanelItem[] {
  const items: PanelItem[] = [];
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const artifact of extractHtmlArtifacts(message.text)) {
      items.push({
        kind: "html",
        id: `${message.id}:${artifact.id}`,
        title: artifact.title,
        html: artifact.html,
        partial: artifact.partial,
      });
    }
    for (const file of fileArtifactsFromParts(message.parts)) {
      items.push({
        kind: "file",
        id: `${message.id}:${file.id}`,
        title: file.filename,
        file,
      });
    }
  }
  if (!sessionId) return items;
  const ordered = [...files].sort((a, b) => (a.mtime < b.mtime ? -1 : a.mtime > b.mtime ? 1 : a.name.localeCompare(b.name)));
  for (const file of ordered) {
    const id = `disk:${file.name}`;
    if (file.html != null) {
      items.push({ kind: "html", id, title: file.name, html: file.html, partial: false });
      continue;
    }
    const href = `/api/sessions/${sessionId}/files/${encodeURIComponent(file.name)}`;
    items.push({
      kind: "file",
      id,
      title: file.name,
      file: { id, filename: file.name, mediaType: file.mediaType, href, source: "url" },
    });
  }
  return items;
}

async function fetchSessionFiles(sessionId: string): Promise<DiskFile[]> {
  const response = await fetch(`/api/sessions/${sessionId}/files`);
  if (!response.ok) return [];
  const body = (await response.json()) as { files?: SessionFile[] };
  const files = body.files ?? [];
  return Promise.all(
    files.map(async (file) => {
      const html = file.mediaType === "text/html" || /\.html?$/i.test(file.name);
      if (!html) return file;
      const raw = await fetch(`/api/sessions/${sessionId}/files/${encodeURIComponent(file.name)}`);
      if (!raw.ok) return file;
      return { ...file, html: await raw.text() };
    }),
  );
}

function suggestionsFor(agent: { name?: string } | undefined) {
  if (agent?.name === "cluster-operator") {
    return [
      { title: "Delete a file", label: "asks for approval", prompt: "Delete the obsolete file" },
      { title: "Which environment?", label: "asks you to choose", prompt: "Which environment should I use?" },
    ];
  }
  return [
    { title: "Draw a banana", label: "in HTML", prompt: "Draw a banana in HTML" },
    { title: "Upload a banana", label: "saves a file", prompt: "upload a banana" },
  ];
}

function ago(iso: string): string {
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

export function Portal() {
  const [userId, setUserId] = useState("dev@localhost");
  const [draftUser, setDraftUser] = useState("");
  const [agents, setAgents] = useState<ListedAgent[]>([]);
  const [agentKey, setAgentKey] = useState("");
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [session, setSession] = useState<StoredSession | null>(null);
  const [messages, setMessages] = useState<StoredMessage[]>([]);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const [selectedArtifact, setSelectedArtifact] = useState<string | null>(null);
  const [namespaceDraft, setNamespaceDraft] = useState("kagent");
  const [nameDraft, setNameDraft] = useState("");
  const [diskFiles, setDiskFiles] = useState<DiskFile[]>([]);
  const [skills, setSkills] = useState<Skill[]>([]);
  const sessionRef = useRef<StoredSession | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const filesSeenRef = useRef<Map<string, string>>(new Map());
  sessionRef.current = session;

  const loadAgents = useCallback(async () => {
    const response = await fetch("/api/agents");
    const body = (await response.json()) as { userId: string; agents: ListedAgent[] };
    setUserId(body.userId);
    setDraftUser(body.userId);
    setAgents(body.agents);
    setAgentKey((current) => current || (body.agents[0] ? `${body.agents[0].namespace}/${body.agents[0].name}` : ""));
  }, []);

  const loadSessions = useCallback(async () => {
    const response = await fetch("/api/sessions");
    const body = (await response.json()) as { sessions: SessionSummary[] };
    setSessions(body.sessions);
  }, []);

  useEffect(() => {
    loadAgents().catch((reason: unknown) => setError(String(reason)));
    loadSessions().catch((reason: unknown) => setError(String(reason)));
  }, [loadAgents, loadSessions]);

  const openSession = useCallback(async (id: string) => {
    const response = await fetch(`/api/sessions/${id}`);
    if (!response.ok) return;
    const body = (await response.json()) as { session: StoredSession };
    const files = await fetchSessionFiles(id);
    filesSeenRef.current = new Map(files.map((file) => [file.name, file.mtime]));
    setSession(body.session);
    setMessages(body.session.messages);
    setDiskFiles(files);
    setAgentKey(`${body.session.agent.namespace}/${body.session.agent.name}`);
    setSidebarOpen(false);
  }, []);

  const picked = agents.find((agent) => `${agent.namespace}/${agent.name}` === agentKey) ?? agents[0];
  const skillAgent = session?.agent ?? picked;
  const skillKey = skillAgent ? `${skillAgent.namespace}/${skillAgent.name}` : "";

  useEffect(() => {
    if (!skillKey) {
      setSkills([]);
      return;
    }
    const slash = skillKey.indexOf("/");
    const namespace = skillKey.slice(0, slash);
    const name = skillKey.slice(slash + 1);
    let cancel = false;
    fetch(`/api/agents/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/skills`)
      .then(async (response) => {
        if (!response.ok) throw new Error(await response.text());
        return response.json() as Promise<{ skills?: Skill[] }>;
      })
      .then((body) => {
        if (!cancel) setSkills(Array.isArray(body.skills) ? body.skills : []);
      })
      .catch(() => {
        if (!cancel) setSkills([]);
      });
    return () => {
      cancel = true;
    };
  }, [skillKey]);

  const createChat = useCallback(async (agent: ListedAgent) => {
    const response = await fetch("/api/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agent: { namespace: agent.namespace, name: agent.name } }),
    });
    const body = (await response.json()) as { session?: StoredSession; error?: string };
    if (!response.ok || !body.session) throw new Error(body.error || "Could not start a chat");
    setSession(body.session);
    sessionRef.current = body.session;
    setMessages([]);
    setDiskFiles([]);
    filesSeenRef.current = new Map();
    await loadSessions();
    return body.session;
  }, [loadSessions]);

  const items = useMemo(() => panelItems(messages, session?.id ?? null, diskFiles), [messages, session?.id, diskFiles]);
  const latestId = items.at(-1)?.id ?? null;
  useEffect(() => {
    if (!latestId) {
      setPanelOpen(false);
      setSelectedArtifact(null);
      return;
    }
    setSelectedArtifact(latestId);
    setPanelOpen(true);
  }, [latestId]);

  const send = useCallback(async (text: string, hitl?: HitlResponse) => {
    setError(null);
    const existing = sessionRef.current;
    let current = existing;
    if (!current) {
      const agent = agents.find((item) => `${item.namespace}/${item.name}` === agentKey) ?? agents[0];
      if (!agent) {
        setError("Add an agent first.");
        return;
      }
      current = await createChat(agent);
    }

    const now = new Date().toISOString();
    const assistantId = crypto.randomUUID();
    const spoken = text.trim();
    const userMessage: StoredMessage = { id: crypto.randomUUID(), role: "user", text: spoken, createdAt: now };
    const assistantMessage: StoredMessage = {
      id: assistantId,
      role: "assistant",
      text: "",
      createdAt: now,
      state: "working",
    };
    if (existing) {
      setMessages((prev) => [...prev, userMessage, assistantMessage]);
    } else {
      setMessages([userMessage, assistantMessage]);
    }
    setRunning(true);
    const controller = new AbortController();
    abortRef.current = controller;
    let accepted = false;
    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: current.id, text: spoken, hitl }),
        signal: controller.signal,
      });
      if (!response.ok || !response.body) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || `Request failed (${response.status})`);
      }
      accepted = true;
      await readSseStream(response.body, (turn) => {
        setMessages((prev) => prev.map((message) => (message.id === assistantId ? applySnapshot(message, turn) : message)));
        if (turn.contextId || turn.taskId || turn.state !== "unknown") {
          setSession((prev) =>
            prev
              ? {
                  ...prev,
                  contextId: turn.contextId ?? prev.contextId,
                  taskId: turn.taskId ?? prev.taskId,
                  state: turn.state !== "unknown" ? turn.state : prev.state,
                }
              : prev,
          );
        }
      });
    } catch (reason) {
      if (!(reason instanceof DOMException && reason.name === "AbortError")) {
        const message = reason instanceof Error ? reason.message : "The turn failed";
        setError(message);
        if (!existing && !accepted) {
          await fetch(`/api/sessions/${current.id}`, { method: "DELETE" }).catch(() => undefined);
          if (sessionRef.current?.id === current.id) {
            sessionRef.current = null;
            setSession(null);
            setMessages([]);
          }
        } else {
          setMessages((prev) =>
            prev.map((item) =>
              item.id === assistantId ? { ...item, state: "failed", error: message } : item,
            ),
          );
        }
      }
    } finally {
      setRunning(false);
      abortRef.current = null;
      const fresh = sessionRef.current ? await fetch(`/api/sessions/${current.id}`) : null;
      if (fresh?.ok) {
        const body = (await fresh.json()) as { session: StoredSession };
        setSession(body.session);
        setMessages(body.session.messages);
      }
      await loadSessions();
      const files = await fetchSessionFiles(current.id);
      const previous = filesSeenRef.current;
      filesSeenRef.current = new Map(files.map((file) => [file.name, file.mtime]));
      setDiskFiles(files);
      const arrived = files.some((file) => previous.get(file.name) !== file.mtime);
      const newest = [...files].sort((a, b) => (a.mtime < b.mtime ? 1 : a.mtime > b.mtime ? -1 : 0))[0];
      if (arrived && newest) {
        setSelectedArtifact(`disk:${newest.name}`);
        setPanelOpen(true);
      }
    }
  }, [agentKey, agents, createChat, loadSessions]);

  const onNew = useCallback(async (message: AppendMessage) => {
    await send(textOf(message));
  }, [send]);

  const onCancel = useCallback(async () => {
    const current = sessionRef.current;
    if (current) {
      await fetch("/api/cancel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: current.id }),
      }).catch(() => undefined);
    }
    abortRef.current?.abort();
  }, []);

  const last = messages.at(-1);
  const paused = last?.role === "assistant" && isPausedState(last.state ?? "unknown");
  const runtime = useExternalStoreRuntime({
    messages,
    isRunning: running,
    isSendDisabled: Boolean(paused) && !running,
    convertMessage: toThreadMessage,
    onNew,
    onCancel,
  });

  const activeAgent = session
    ? agents.find((agent) => agent.namespace === session.agent.namespace && agent.name === session.agent.name)
    : picked;
  const cardName = activeAgent?.card?.name || activeAgent?.name || "No agent";
  const cardDescription = activeAgent?.card?.description || activeAgent?.error || "The agent card has not loaded.";

  return (
    <div className="shell" data-panel={panelOpen ? "open" : "closed"}>
      <aside className="sidebar" data-open={sidebarOpen ? "true" : "false"}>
        <div className="flex items-baseline justify-between px-4 pt-4 pb-2">
          <div>
            <p className="font-serif text-2xl leading-none tracking-tight">portal</p>
            <p className="text-muted-foreground mt-1 text-[11px] tracking-[0.16em] uppercase">kagent</p>
          </div>
          <button
            type="button"
            onClick={() => {
              if (!picked) return;
              createChat(picked).catch((reason: unknown) => setError(String(reason)));
            }}
            className="border-border hover:bg-muted inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs"
          >
            <PlusIcon className="size-3.5" />
            New
          </button>
        </div>

        <label className="block px-4 py-2">
          <span className="text-muted-foreground text-[11px] tracking-[0.14em] uppercase">Agent</span>
          <select
            value={agentKey}
            onChange={(event) => setAgentKey(event.target.value)}
            className="border-border mt-1 w-full rounded-lg border bg-transparent px-2 py-1.5 text-sm"
            aria-label="Agent"
          >
            {agents.map((agent) => (
              <option key={`${agent.namespace}/${agent.name}`} value={`${agent.namespace}/${agent.name}`}>
                {(agent.card?.name || agent.name) + (agent.error ? " (unreachable)" : "")}
              </option>
            ))}
          </select>
          <span className="text-muted-foreground mt-1 block text-xs leading-snug">{cardDescription}</span>
        </label>

        <form
          className="flex gap-1 px-4 pb-2"
          onSubmit={(event) => {
            event.preventDefault();
            fetch("/api/agents", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ namespace: namespaceDraft, name: nameDraft }),
            })
              .then(async (response) => {
                const body = (await response.json()) as { agents?: ListedAgent[]; error?: string };
                if (!response.ok) throw new Error(body.error || "Could not add the agent");
                setAgents(body.agents ?? []);
                setAgentKey(`${namespaceDraft}/${nameDraft}`);
                setNameDraft("");
              })
              .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)));
          }}
        >
          <input
            value={namespaceDraft}
            onChange={(event) => setNamespaceDraft(event.target.value)}
            aria-label="Namespace"
            className="border-border w-20 rounded-md border bg-transparent px-2 py-1 text-xs"
          />
          <input
            value={nameDraft}
            onChange={(event) => setNameDraft(event.target.value)}
            placeholder="agent name"
            aria-label="Agent name"
            className="border-border min-w-0 flex-1 rounded-md border bg-transparent px-2 py-1 text-xs"
          />
          <button type="submit" className="text-xs underline">
            Add
          </button>
        </form>

        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
          {sessions.length === 0 && (
            <p className="text-muted-foreground px-2 py-3 text-xs">No chats for this user yet.</p>
          )}
          {sessions.map((item) => (
            <div key={item.id} className={`group flex items-center rounded-lg ${session?.id === item.id ? "bg-muted" : "hover:bg-muted/70"}`}>
              <button type="button" onClick={() => openSession(item.id)} className="min-w-0 flex-1 px-2 py-2 text-left">
                <span className="block truncate text-sm">{item.title}</span>
                <span className="text-muted-foreground block truncate text-[11px]">
                  {item.agent.namespace}/{item.agent.name} · {ago(item.updatedAt)}
                  {item.contextId ? "" : " · new"}
                </span>
              </button>
              <button
                type="button"
                aria-label={`Delete ${item.title}`}
                onClick={() => {
                  fetch(`/api/sessions/${item.id}`, { method: "DELETE" }).then(() => {
                    if (session?.id === item.id) {
                      setSession(null);
                      setMessages([]);
                      setDiskFiles([]);
                      filesSeenRef.current = new Map();
                    }
                    loadSessions();
                  });
                }}
                className="text-muted-foreground hover:text-foreground mr-1 hidden size-7 place-items-center rounded-md group-hover:grid"
              >
                <Trash2Icon className="size-3.5" />
              </button>
            </div>
          ))}
        </div>

        <form
          className="border-border border-t px-4 py-3"
          onSubmit={(event) => {
            event.preventDefault();
            fetch("/api/me", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ userId: draftUser }),
            })
              .then(async (response) => {
                const body = (await response.json()) as { userId?: string; error?: string };
                if (!response.ok || !body.userId) throw new Error(body.error || "Could not set the user");
                setUserId(body.userId);
                setSession(null);
                setMessages([]);
                setDiskFiles([]);
                filesSeenRef.current = new Map();
                await loadAgents();
                await loadSessions();
              })
              .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)));
          }}
        >
          <span className="text-muted-foreground text-[11px] tracking-[0.14em] uppercase">You</span>
          <div className="mt-1 flex gap-1">
            <input
              value={draftUser}
              onChange={(event) => setDraftUser(event.target.value)}
              aria-label="User id"
              className="border-border min-w-0 flex-1 rounded-md border bg-transparent px-2 py-1 text-xs"
            />
            <button type="submit" className="text-xs underline">
              Use
            </button>
          </div>
          <p className="text-muted-foreground mt-1 pb-1 text-[11px] leading-snug">
            Dev login. The server sends this id to kagent as X-User-Id.
          </p>
        </form>
      </aside>

      <section className="thread-col">
        <header className="flex h-14 shrink-0 items-center gap-2 border-b border-[var(--border)] px-3">
          <button
            type="button"
            className="menu-button hover:bg-muted size-8 place-items-center rounded-md"
            aria-label="Open sessions"
            onClick={() => setSidebarOpen((open) => !open)}
          >
            <MenuIcon className="size-4" />
          </button>
          <div className="min-w-0">
            <p className="truncate text-sm font-medium">{cardName}</p>
            <p className="text-muted-foreground truncate text-xs">
              {session?.agent ? `${session.agent.namespace}/${session.agent.name}` : "No chat open"}
              {session?.contextId ? ` · ${session.contextId.slice(0, 8)}` : ""}
              {session?.state ? ` · ${session.state}` : ""}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setPanelOpen((open) => !open)}
            className="border-border hover:bg-muted ml-auto rounded-full border px-2.5 py-1 text-xs"
          >
            {panelOpen ? "Hide artifact" : "Artifact"}
          </button>
        </header>
        {error && (
          <p className="bg-primary/10 text-primary mx-4 mt-3 rounded-lg px-3 py-2 text-sm" role="alert">
            {error}
          </p>
        )}
        <div className="min-h-0 flex-1">
          <AssistantRuntimeProvider runtime={runtime}>
            <Thread
              skills={skills}
              suggestions={suggestionsFor(session?.agent ?? picked)}
              onSuggest={(prompt) => {
                send(prompt).catch((reason: unknown) => setError(String(reason)));
              }}
              notice={
                paused ? (
                  <ApprovalBar
                    request={last?.hitl}
                    statusText={last?.statusText}
                    state={last?.state ?? "input-required"}
                    busy={running}
                    onSubmit={(response, text) => {
                      send(text, response).catch((reason: unknown) => setError(String(reason)));
                    }}
                  />
                ) : null
              }
            />
          </AssistantRuntimeProvider>
        </div>
      </section>

      {panelOpen && (
        <ArtifactPanel
          items={items}
          selectedId={selectedArtifact}
          onSelect={setSelectedArtifact}
          onClose={() => setPanelOpen(false)}
        />
      )}
      {sidebarOpen && (
        <button
          type="button"
          aria-label="Close sessions"
          className="scrim bg-black/20"
          onClick={() => setSidebarOpen(false)}
        />
      )}
    </div>
  );
}
