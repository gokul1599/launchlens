import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import {
  SandboxWorkerFailureSchema,
  SsrfValidationError,
  createAbortError,
} from "@launchlens/shared";
import { mapScanError } from "../../apps/worker/src/run-single-scan.ts";

describe("run-single-scan mapScanError diagnostics", () => {
  it("preserves generic unexpected Error name and message without stack trace and caps at 500 chars", () => {
    const err = new TypeError(`Unexpected failure ${"x".repeat(600)}\n    at foo (bar.ts:1:1)`);
    const mapped = mapScanError(err);

    assert.equal(mapped.code, "SCAN_FAILED");
    assert.ok(mapped.message.startsWith("TypeError: Unexpected failure "));
    assert.equal(mapped.message.length, 500);
    assert.equal(mapped.message.includes("at foo"), false);
    assert.equal(
      SandboxWorkerFailureSchema.safeParse({ ok: false, error: mapped }).success,
      true,
    );
  });

  it("preserves Playwright navigation errors while stripping query strings and fragments", () => {
    const err = new Error(
      "page.goto: net::ERR_HTTP2_PROTOCOL_ERROR at https://www.google.com/search?q=secret&token=123#section\nCall log:\n  - navigating to ...",
    );
    const mapped = mapScanError(err);

    assert.equal(mapped.code, "SCAN_FAILED");
    assert.equal(
      mapped.message,
      "Error: page.goto: net::ERR_HTTP2_PROTOCOL_ERROR at https://www.google.com/search",
    );
    assert.equal(mapped.message.includes("secret"), false);
    assert.equal(mapped.message.includes("section"), false);
    assert.equal(mapped.message.includes("Call log"), false);
  });

  it("preserves DNS resolution failure diagnostics", () => {
    const err = new Error("getaddrinfo ENOTFOUND broken.example.test");
    const mapped = mapScanError(err);
    assert.equal(mapped.code, "SCAN_FAILED");
    assert.equal(mapped.message, "Error: getaddrinfo ENOTFOUND broken.example.test");
  });

  it("preserves connection failure diagnostics", () => {
    const err = new Error("connect ECONNRESET 216.198.79.67:443");
    const mapped = mapScanError(err);
    assert.equal(mapped.code, "SCAN_FAILED");
    assert.equal(mapped.message, "Error: connect ECONNRESET 216.198.79.67:443");
  });

  it("maps TimeoutError to SCAN_TIMEOUT", () => {
    const err = createAbortError("Timed out", "TimeoutError");
    const mapped = mapScanError(err);
    assert.equal(mapped.code, "SCAN_TIMEOUT");
    assert.equal(mapped.message, "The scan exceeded its configured time limit.");
  });

  it("redacts database URLs, tokens, env vars, credentials, headers, and URL queries", () => {
    const err = new Error(
      "Failed with postgres://user:pass@db.neon.tech/neondb?sslmode=require Bearer abc.def.ghi vcp_12345 DATABASE_URL=secret Cookie: session=xyz https://user:pw@site.example/cb?code=secret#frag",
    );
    const mapped = mapScanError(err);

    assert.equal(mapped.code, "SCAN_FAILED");
    assert.equal(mapped.message.includes("pass@"), false);
    assert.equal(mapped.message.includes("abc.def.ghi"), false);
    assert.equal(mapped.message.includes("vcp_12345"), false);
    assert.equal(mapped.message.includes("DATABASE_URL=secret"), false);
    assert.equal(mapped.message.includes("session=xyz"), false);
    assert.equal(mapped.message.includes("code=secret"), false);
    assert.equal(mapped.message.includes("#frag"), false);
    assert.ok(mapped.message.includes("[REDACTED_DATABASE_URL]"));
    assert.ok(mapped.message.includes("Bearer [REDACTED]"));
    assert.ok(mapped.message.includes("[REDACTED_TOKEN]"));
  });

  it("preserves existing SSRF, cancellation, and input error codes", () => {
    assert.equal(
      mapScanError(new SsrfValidationError("BLOCKED_HOST", "Blocked")).code,
      "BLOCKED_HOST",
    );
    assert.equal(
      mapScanError(createAbortError("Cancelled", "AbortError")).code,
      "SCAN_CANCELLED",
    );
    assert.equal(mapScanError(new SyntaxError("Bad JSON")).code, "SCAN_INPUT_INVALID");
    assert.equal(
      mapScanError(z.object({ a: z.string() }).safeParse({}).error).code,
      "SCAN_INPUT_INVALID",
    );
    assert.equal(mapScanError(new Error("SCAN_INPUT_INVALID")).code, "SCAN_INPUT_INVALID");
    assert.equal(
      mapScanError(new Error("SCAN_INPUT_TOO_LARGE")).code,
      "SCAN_INPUT_TOO_LARGE",
    );
  });

  it("handles unknown non-Error values safely", () => {
    for (const val of ["raw string secret", { token: "secret" }, null, 42]) {
      const mapped = mapScanError(val);
      assert.equal(mapped.code, "SCAN_FAILED");
      assert.equal(mapped.message, "Unexpected non-error failure during website scan.");
    }
  });
});
