import crypto from "node:crypto";

export function verifyCronBearerToken(
  authHeader: string | null,
  expectedSecret: string | undefined,
): { ok: true } | { ok: false; status: 401 | 503; error: string } {
  if (!expectedSecret || expectedSecret.trim().length === 0) {
    return {
      ok: false,
      status: 503,
      error: "Retention cleanup endpoint is not configured.",
    };
  }
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return {
      ok: false,
      status: 401,
      error: "Unauthorized.",
    };
  }
  const provided = authHeader.slice("Bearer ".length);
  const expectedBuf = Buffer.from(expectedSecret, "utf8");
  const providedBuf = Buffer.from(provided, "utf8");
  if (
    expectedBuf.length !== providedBuf.length ||
    !crypto.timingSafeEqual(expectedBuf, providedBuf)
  ) {
    return {
      ok: false,
      status: 401,
      error: "Unauthorized.",
    };
  }
  return { ok: true };
}
