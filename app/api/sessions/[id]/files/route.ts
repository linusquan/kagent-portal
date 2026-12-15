import { filesForSession } from "@/src/lib/artifacts";
import { resolveUserId } from "@/src/lib/identity";
import { getSession } from "@/src/lib/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Params = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Params) {
  const { id } = await params;
  const session = await getSession(resolveUserId(request), id);
  const files = await filesForSession(session);
  if (files === "no-session") return Response.json({ error: "Session not found" }, { status: 404 });
  return Response.json({ files });
}
