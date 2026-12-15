import { skillsForAgent } from "@/src/lib/skill-source";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

type Params = { params: Promise<{ ns: string; name: string }> };

export async function GET(_request: Request, { params }: Params) {
  const { ns, name } = await params;
  if (!NAME.test(ns) || !NAME.test(name)) {
    return Response.json({ error: "Invalid agent name." }, { status: 400 });
  }
  const skills = await skillsForAgent({ namespace: ns, name });
  return Response.json({ skills });
}
