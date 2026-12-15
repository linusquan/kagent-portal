import { resolveUserId } from "@/src/lib/identity";
import { deleteSession, getSession } from "@/src/lib/store";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Params) {
  const { id } = await params;
  const session = await getSession(resolveUserId(request), id);
  if (!session) return Response.json({ error: "Session not found" }, { status: 404 });
  return Response.json({ session });
}

export async function DELETE(request: Request, { params }: Params) {
  const { id } = await params;
  const removed = await deleteSession(resolveUserId(request), id);
  if (!removed) return Response.json({ error: "Session not found" }, { status: 404 });
  return new Response(null, { status: 204 });
}
