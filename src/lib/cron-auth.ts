import { createHash, timingSafeEqual } from "node:crypto";

/** Constant-time comparison (hashed first so both sides have the same length). */
function sameSecret(given: string, expected: string): boolean {
  const h = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(h(given), h(expected));
}

/**
 * A cron call's authentication: `Authorization: Bearer CRON_SECRET`. Always false when
 * CRON_SECRET is unset, so the cron routes refuse everything until it is configured.
 */
export function cronAuthorized(request: Request, secret: string | undefined): boolean {
  return !!secret && sameSecret(request.headers.get("authorization") ?? "", `Bearer ${secret}`);
}

/**
 * The Mac publisher's authentication (scripts/publisher.ts): `Authorization: Bearer
 * PUBLISHER_TOKEN`. Always false when PUBLISHER_TOKEN is unset.
 */
export function publisherAuthorized(request: Request, token: string | null): boolean {
  return !!token && sameSecret(request.headers.get("authorization") ?? "", `Bearer ${token}`);
}
