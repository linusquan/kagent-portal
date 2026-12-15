import { bytesForSession } from "@/src/lib/artifacts";
import { resolveUserId } from "@/src/lib/identity";
import { getSession } from "@/src/lib/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Params = { params: Promise<{ id: string; name: string }> };

export async function GET(request: Request, { params }: Params) {
  const { id, name } = await params;
  const session = await getSession(resolveUserId(request), id);
  const opened = await bytesForSession(session, name);
  if (opened === "no-session") return Response.json({ error: "Session not found" }, { status: 404 });
  if (opened === "no-file") return Response.json({ error: "File not found" }, { status: 404 });
  const inline = opened.mediaType.startsWith("image/");
  return new Response(new Uint8Array(opened.bytes), {
    headers: {
      "Content-Type": opened.mediaType,
      "Content-Length": String(opened.bytes.length),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${opened.name.replace(/["\r\n]/g, "")}"`,
    },
  });
}
