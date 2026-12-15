import { resolveUserId } from "@/src/lib/identity";
import { createSession, listSessions } from "@/src/lib/store";
import type { AgentRef, SessionSummary } from "@/src/lib/types";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const userId = resolveUserId(request);
  const sessions = await listSessions(userId);
  const summaries: SessionSummary[] = sessions.map(({ messages, ...session }) => ({
    ...session,
    messageCount: messages.length,
  }));
  return Response.json({ sessions: summaries });
}

export async function POST(request: Request) {
  const userId = resolveUserId(request);
  const body = (await request.json().catch(() => ({}))) as { agent?: Partial<AgentRef> };
  const namespace = body.agent?.namespace?.trim();
  const name = body.agent?.name?.trim();
  if (!namespace || !name) {
    return Response.json({ error: "Choose an agent." }, { status: 400 });
  }
  const session = await createSession({ userId, agent: { namespace, name } });
  return Response.json({ session });
}
