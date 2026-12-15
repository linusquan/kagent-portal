import { resolveUserId } from "@/src/lib/identity";
import { agentEndpoint, kagentHeaders } from "@/src/lib/kagent";
import { getSession, saveSession } from "@/src/lib/store";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const userId = resolveUserId(request);
  const body = (await request.json().catch(() => ({}))) as { sessionId?: string };
  if (!body.sessionId) return Response.json({ error: "Missing session." }, { status: 400 });
  const session = await getSession(userId, body.sessionId);
  if (!session) return Response.json({ error: "Session not found" }, { status: 404 });
  if (!session.taskId) return Response.json({ ok: true, skipped: true });

  const response = await fetch(agentEndpoint(session.agent), {
    method: "POST",
    headers: kagentHeaders(userId, { "Content-Type": "application/json" }),
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: crypto.randomUUID(),
      method: "CancelTask",
      params: { id: session.taskId },
    }),
  });
  const payload = await response.json().catch(() => null);
  session.state = "canceled";
  const last = session.messages.at(-1);
  if (last?.role === "assistant" && (last.state === "working" || last.state === "submitted")) {
    last.state = "canceled";
  }
  await saveSession(userId, session);
  return Response.json({ ok: response.ok, payload });
}
