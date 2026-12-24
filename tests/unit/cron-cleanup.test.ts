import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { verifyCronBearerToken } from "../../apps/web/src/lib/cron-auth.ts";

describe("Cron Retention Cleanup Authentication", () => {
  it("fails closed with 503 when CRON_SECRET is not configured", () => {
    const res = verifyCronBearerToken("Bearer anything", undefined);
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.status, 503);

    const blank = verifyCronBearerToken("Bearer anything", "   ");
    assert.equal(blank.ok, false);
    if (!blank.ok) assert.equal(blank.status, 503);
  });

  it("rejects missing, non-Bearer, or wrong tokens with 401", () => {
    const secret = "super-strong-cron-secret-12345";
    for (const bad of [null, "", secret, `Basic ${secret}`, "Bearer wrong", `Bearer ${secret}x`]) {
      const res = verifyCronBearerToken(bad, secret);
      assert.equal(res.ok, false);
      if (!res.ok) assert.equal(res.status, 401);
    }
  });

  it("accepts exact matching Bearer secret", () => {
    const secret = "super-strong-cron-secret-12345";
    const res = verifyCronBearerToken(`Bearer ${secret}`, secret);
    assert.deepEqual(res, { ok: true });
  });
});
