/**
 * The only place the portal decides who the caller is.
 *
 * Dev: the `portal_user` cookie from the login stub, otherwise PORTAL_USER_ID.
 * Later: a trusted proxy (OIDC / Entra ID) that has already verified the
 * credential. Read that verified identity here and nowhere else. Do not trust
 * an X-User-Id header on the browser request — the browser never talks to
 * kagent. The BFF sets X-User-Id on the upstream call from the value returned
 * here.
 */

export const USER_COOKIE = "portal_user";

export function readCookie(request: Request, name: string): string | undefined {
  const header = request.headers.get("cookie");
  if (!header) return undefined;
  const pattern = new RegExp(`(?:^|;\\s*)${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}=([^;]*)`);
  const match = pattern.exec(header);
  if (!match?.[1]) return undefined;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

export function resolveUserId(request: Request): string {
  const fromCookie = readCookie(request, USER_COOKIE)?.trim();
  if (fromCookie) return fromCookie;
  const fromEnv = process.env.PORTAL_USER_ID?.trim();
  if (fromEnv) return fromEnv;
  return "dev@localhost";
}

export function userCookieHeader(userId: string): string {
  const safe = encodeURIComponent(userId.trim());
  return `${USER_COOKIE}=${safe}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`;
}
