import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  SANDBOX_RESULT_PREFIX,
  SandboxProtocolError,
  SandboxStderrProgressParser,
  SandboxStdoutParser,
  redactSensitiveText,
  validateSandboxWorkerReport,
  type ScanReport,
} from "@launchlens/shared";

function makeValidReport(): ScanReport {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    targetUrl: "https://example.com",
    normalizedUrl: "https://example.com/",
    createdAt: "2026-12-19T00:00:00.000Z",
    scannerVersion: "0.1.0",
    overallScore: 95,
    summary: {
      totalFindings: 0,
      pagesScanned: 1,
      highestPriorityCount: 0,
      findingCounts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
      headline: "No critical or high-severity issues detected across assessed checks.",
    },
    categoryScores: [
      {
        category: "seo",
        score: 100,
        assessed: true,
        findingCounts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
      },
    ],
    pages: [
      {
        url: "https://example.com/",
        title: "Example Domain",
        statusCode: 200,
        performanceMetrics: null,
        loadTimeMs: 120,
      },
    ],
    findings: [],
    unassessedChecks: [],
    metadata: {
      durationMs: 250,
      aiUsed: false,
      measurementDisclaimer: "Laboratory metrics only.",
    },
  };
}

describe("SandboxStdoutParser", () => {
  it("parses valid success result across partial chunks and ignores noise", () => {
    const parser = new SandboxStdoutParser();
    const payload = `${SANDBOX_RESULT_PREFIX}${JSON.stringify({
      ok: true,
      report: makeValidReport(),
    })}`;

    parser.push("debug line 1\n");
    parser.push(payload.slice(0, 40));
    parser.push(payload.slice(40, 120));
    parser.push(`${payload.slice(120)}\ntrailing noise\n`);

    const envelope = parser.finish();
    const validated = validateSandboxWorkerReport(envelope, 0);
    assert.equal(validated.ok, true);
    if (validated.ok) {
      assert.equal(validated.report.normalizedUrl, "https://example.com/");
    }
  });

  it("parses valid worker failure envelope", () => {
    const parser = new SandboxStdoutParser();
    parser.push(
      `${SANDBOX_RESULT_PREFIX}${JSON.stringify({
        ok: false,
        error: { code: "SCAN_TIMEOUT", message: "The scan exceeded its configured time limit." },
      })}\n`,
    );

    const envelope = parser.finish();
    const validated = validateSandboxWorkerReport(envelope, 1);
    assert.deepEqual(validated, {
      ok: false,
      code: "SCAN_TIMEOUT",
      message: "The scan exceeded its configured time limit.",
    });
  });

  it("rejects ok:true result when exit code is nonzero", () => {
    const parser = new SandboxStdoutParser();
    parser.push(
      `${SANDBOX_RESULT_PREFIX}${JSON.stringify({ ok: true, report: makeValidReport() })}\n`,
    );
    const envelope = parser.finish();
    const validated = validateSandboxWorkerReport(envelope, 1);
    assert.equal(validated.ok, false);
    if (!validated.ok) {
      assert.equal(validated.code, "SANDBOX_NONZERO_EXIT");
    }
  });

  it("rejects malformed JSON", () => {
    const parser = new SandboxStdoutParser();
    assert.throws(
      () => parser.push(`${SANDBOX_RESULT_PREFIX}{broken json\n`),
      (err: unknown) =>
        err instanceof SandboxProtocolError && err.code === "PROTOCOL_INVALID_JSON",
    );
  });

  it("rejects missing LAUNCHLENS_RESULT", () => {
    const parser = new SandboxStdoutParser();
    parser.push("unrelated stdout\n");
    assert.throws(
      () => parser.finish(),
      (err: unknown) =>
        err instanceof SandboxProtocolError && err.code === "PROTOCOL_MISSING_RESULT",
    );
  });

  it("rejects duplicate LAUNCHLENS_RESULT records", () => {
    const parser = new SandboxStdoutParser();
    const line = `${SANDBOX_RESULT_PREFIX}${JSON.stringify({
      ok: false,
      error: { code: "SCAN_FAILED", message: "err" },
    })}\n`;
    parser.push(line);
    assert.throws(
      () => parser.push(line),
      (err: unknown) =>
        err instanceof SandboxProtocolError && err.code === "PROTOCOL_DUPLICATE_RESULT",
    );
  });

  it("rejects oversized stdout lines", () => {
    const parser = new SandboxStdoutParser(128);
    assert.throws(
      () => parser.push("x".repeat(256)),
      (err: unknown) =>
        err instanceof SandboxProtocolError && err.code === "PROTOCOL_LINE_TOO_LONG",
    );
  });

  it("rejects invalid report schema", () => {
    const parser = new SandboxStdoutParser();
    assert.throws(
      () =>
        parser.push(
          `${SANDBOX_RESULT_PREFIX}${JSON.stringify({ ok: true, report: { invalid: true } })}\n`,
        ),
      (err: unknown) =>
        err instanceof SandboxProtocolError && err.code === "PROTOCOL_INVALID_SCHEMA",
    );
  });
});

describe("SandboxStderrProgressParser", () => {
  it("parses partial and multiple progress events and ignores invalid lines", () => {
    const events: Array<{ stage: string; message: string }> = [];
    const parser = new SandboxStderrProgressParser({
      onProgress: (ev) => events.push({ stage: ev.stage, message: ev.message }),
    });

    parser.push('{"type":"progress","stage":"valid');
    parser.push('ating","message":"Checking URL..."}\n');
    parser.push("{invalid json}\n");
    parser.push('{"type":"other","stage":"x"}\n');
    parser.push('{"type":"progress","stage":"scanning_page","message":"Scanning https://user:secret@example.com"}\n');
    const retained = parser.finish();

    assert.equal(events.length, 2);
    assert.equal(events[0]?.stage, "validating");
    assert.equal(events[1]?.message, "Scanning https://[REDACTED]@example.com");
    assert.equal(retained.length, 2);
  });

  it("truncates oversized stderr lines and redacts secrets", () => {
    const parser = new SandboxStderrProgressParser({ maxLineBytes: 120, maxRetainedLines: 3 });
    parser.push("postgresql://admin:pass@db.example.com/neondb?sslmode=require\n");
    parser.push("Authorization: Bearer super_secret_token_123\n");
    parser.push("vcp_secret_token_value\n");
    parser.push("y".repeat(300) + "\n");
    const retained = parser.finish();

    assert.equal(retained.length, 3);
    assert.equal(retained[0], "Authorization: Bearer [REDACTED]");
    assert.equal(retained[1], "[REDACTED_TOKEN]");
    assert.ok(retained[2]?.endsWith("...[truncated]"));
    assert.equal(
      redactSensitiveText("postgresql://u:p@host/db"),
      "[REDACTED_DATABASE_URL]",
    );
  });
});
