import { fetchAgentCard } from "@/src/lib/kagent";
import { resolveUserId } from "@/src/lib/identity";
import { addExtraAgent, configuredAgents, listExtraAgents } from "@/src/lib/store";
import type { AgentRef, ListedAgent } from "@/src/lib/types";

export const dynamic = "force-dynamic";

const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

function dedupe(agents: AgentRef[]): AgentRef[] {
  const seen = new Set<string>();
  const unique: AgentRef[] = [];
  for (const agent of agents) {
    const key = `${agent.namespace}/${agent.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(agent);
  }
  return unique;
}

async function withCards(agents: AgentRef[], userId: string): Promise<ListedAgent[]> {
  return Promise.all(
    agents.map(async (agent) => {
      try {
        const card = (await fetchAgentCard(agent, userId)) as ListedAgent["card"];
        return { ...agent, card, error: null };
      } catch (error) {
        return {
          ...agent,
          card: null,
          error: error instanceof Error ? error.message : "Card request failed",
        };
      }
    }),
  );
}

export async function GET(request: Request) {
  const userId = resolveUserId(request);
  const agents = dedupe([...configuredAgents(), ...(await listExtraAgents(userId))]);
  return Response.json({ userId, agents: await withCards(agents, userId) });
}

export async function POST(request: Request) {
  const userId = resolveUserId(request);
  const body = (await request.json().catch(() => ({}))) as Partial<AgentRef>;
  const namespace = body.namespace?.trim() ?? "";
  const name = body.name?.trim() ?? "";
  if (!NAME.test(namespace) || !NAME.test(name)) {
    return Response.json({ error: "Namespace and name must be plain identifiers." }, { status: 400 });
  }
  await addExtraAgent(userId, { namespace, name });
  const agents = dedupe([...configuredAgents(), ...(await listExtraAgents(userId))]);
  return Response.json({ userId, agents: await withCards(agents, userId) });
}
