import {
  buildSendBody,
  buildUserMessage,
  consumeSse,
  emptyTurn,
  snapshotTurn,
  type HitlResponse,
  type TurnSnapshot,
} from "@/src/lib/a2a";
import { resolveUserId } from "@/src/lib/identity";
import { agentEndpoint, kagentHeaders } from "@/src/lib/kagent";
import { skillsForAgent } from "@/src/lib/skill-source";
import { slashCommand, unknownSkillError } from "@/src/lib/skills";
import { getSession, saveSession } from "@/src/lib/store";
import type { StoredMessage, StoredSession } from "@/src/lib/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type ChatBody = {
  sessionId?: string;
  text?: string;
  hitl?: HitlResponse;
};

function applyTurn(session: StoredSession, assistant: StoredMessage, turn: TurnSnapshot) {
  const snap = snapshotTurn(turn);
  assistant.text = snap.text;
  assistant.thought = snap.thought || undefined;
  assistant.parts = snap.parts;
  assistant.statusText = snap.statusText || undefined;
  assistant.state = snap.state;
  assistant.hitl = snap.hitl;
  assistant.taskId = snap.taskId;
  assistant.error = snap.error;
  if (snap.contextId) session.contextId = snap.contextId;
  if (snap.taskId) session.taskId = snap.taskId;
  if (snap.state !== "unknown") session.state = snap.state;
}

export async function POST(request: Request) {
  const userId = resolveUserId(request);
  const body = (await request.json().catch(() => ({}))) as ChatBody;
  if (!body.sessionId) return Response.json({ error: "Missing session." }, { status: 400 });

  const session = await getSession(userId, body.sessionId);
  if (!session) return Response.json({ error: "Session not found" }, { status: 404 });

  const message = buildUserMessage({
    text: body.text ?? "",
    contextId: session.contextId ?? undefined,
    taskId: body.hitl ? session.taskId : undefined,
    hitl: body.hitl,
  });
  const spoken = message.parts?.[0]?.text ?? "";
  if (!spoken && !body.hitl) {
    return Response.json({ error: "Write a message first." }, { status: 400 });
  }
  if (spoken && slashCommand(spoken)) {
    const skills = await skillsForAgent(session.agent);
    const rejected = unknownSkillError(spoken, skills, `${session.agent.namespace}/${session.agent.name}`);
    if (rejected) return Response.json({ error: rejected }, { status: 400 });
  }

  const now = new Date().toISOString();
  session.messages.push({
    id: message.messageId ?? crypto.randomUUID(),
    role: "user",
    text: spoken,
    createdAt: now,
  });
  if (session.title === "New chat" && spoken) {
    session.title = spoken.slice(0, 72);
  }
  const assistant: StoredMessage = {
    id: crypto.randomUUID(),
    role: "assistant",
    text: "",
    createdAt: now,
    state: "working",
  };
  session.messages.push(assistant);
  await saveSession(userId, session);

  let upstream: Response;
  try {
    upstream = await fetch(agentEndpoint(session.agent), {
      method: "POST",
      headers: kagentHeaders(userId, {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      }),
      body: JSON.stringify(buildSendBody(message)),
      signal: request.signal,
    });
  } catch (error) {
    assistant.state = "failed";
    assistant.error = error instanceof Error ? error.message : "Could not reach kagent";
    await saveSession(userId, session);
    return Response.json({ error: assistant.error }, { status: 502 });
  }

  if (!upstream.ok || !upstream.body) {
    assistant.state = "failed";
    assistant.error = (await upstream.text()) || `kagent returned ${upstream.status}`;
    await saveSession(userId, session);
    return Response.json({ error: assistant.error }, { status: 502 });
  }

  const reader = upstream.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  let turn = emptyTurn();

  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          pending += decoder.decode();
          if (pending.trim()) {
            const consumed = consumeSse(turn, pending.endsWith("\n\n") ? pending : `${pending}\n\n`);
            turn = consumed.turn;
          }
          applyTurn(session, assistant, turn);
          await saveSession(userId, session);
          controller.close();
          return;
        }
        controller.enqueue(value);
        pending += decoder.decode(value, { stream: true });
        const consumed = consumeSse(turn, pending);
        turn = consumed.turn;
        pending = consumed.rest;
        applyTurn(session, assistant, turn);
        await saveSession(userId, session);
      } catch (error) {
        if (request.signal.aborted) {
          assistant.state = assistant.state === "working" ? "canceled" : assistant.state;
          await saveSession(userId, session);
          controller.close();
          return;
        }
        assistant.state = "failed";
        assistant.error = error instanceof Error ? error.message : "Stream failed";
        await saveSession(userId, session);
        controller.error(error);
      }
    },
    cancel() {
      reader.cancel().catch(() => undefined);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
