import { resolveUserId, userCookieHeader } from "@/src/lib/identity";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return Response.json({ userId: resolveUserId(request) });
}

/** Dev login stub. Sets the cookie the identity seam reads. */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { userId?: string };
  const userId = body.userId?.trim();
  if (!userId || userId.length > 200) {
    return Response.json({ error: "Enter a user id." }, { status: 400 });
  }
  return Response.json(
    { userId },
    { headers: { "Set-Cookie": userCookieHeader(userId) } },
  );
}
