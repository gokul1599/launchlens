import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  buildScrubbedEvent,
  captureServerException,
  isSentryEnabled,
  parseSentryDsn,
  parseStackFrames,
  scrubHeaders,
  scrubSensitiveString,
  scrubUrl,
  serializeSentryEnvelope,
} from "../../apps/web/src/lib/observability.ts";

describe("Observability / Sentry Envelope Reporter", () => {
  it("stays disabled when SENTRY_DSN is missing or invalid and uses envelope endpoint", async () => {
    assert.equal(isSentryEnabled({}), false);
    assert.equal(parseSentryDsn(""), null);
    assert.equal(parseSentryDsn("not-a-url"), null);
    assert.equal(parseSentryDsn("https://key@sentry.io/not-a-number"), null);

    const parsed = parseSentryDsn("https://abc123@o1.ingest.de.sentry.io/42");
    assert.deepEqual(parsed, {
      publicKey: "abc123",
      projectId: "42",
      endpointUrl: "https://o1.ingest.de.sentry.io/api/42/envelope/",
    });

    const res = await captureServerException(new Error("boom"), undefined, { env: {} });
    assert.deepEqual(res, { sent: false });
  });

  it("is Edge-runtime compatible (no node:crypto import)", async () => {
    const source = await readFile(path.resolve("apps/web/src/lib/observability.ts"), "utf8");
    assert.doesNotMatch(source, /from\s+["']node:/);
    assert.match(source, /globalThis\.crypto\.randomUUID/);
  });

  it("scrubs Authorization/Cookie headers, token query params, DB URLs, and API keys", () => {
    const cleanedHeaders = scrubHeaders({
      authorization: "Bearer secret-tok",
      Cookie: "session=abc",
      "X-Cron-Secret": "cron-123",
      "user-agent": "LaunchLens/1.1",
    });
    assert.deepEqual(cleanedHeaders, { "user-agent": "LaunchLens/1.1" });

    assert.equal(
      scrubUrl("https://launchlens-web.vercel.app/scans/1?token=cap_secret&page=2"),
      "https://launchlens-web.vercel.app/scans/1?token=%5BREDACTED%5D&page=2",
    );

    const msg = scrubSensitiveString(
      "connect postgres://user:pass@host/db Bearer abc.def gsk_realkey123 ?token=xyz",
    );
    assert.doesNotMatch(msg, /user:pass|abc\.def|realkey123|xyz/);
    assert.match(msg, /\[REDACTED\]/);
  });

  it("extracts and sanitizes stack frames and handles missing/malformed stacks safely", () => {
    const stack = [
      "Error: failure",
      "    at handleScan (file:///app/route.ts?token=top_secret:10:5)",
      "    at /app/node_modules/pg/index.js:42:9",
      "    at postgres://u:p@db/launchlens:1:1",
      "    malformed line",
    ].join("\n");

    const frames = parseStackFrames(stack);
    assert.equal(frames.length, 3);
    // Ordered oldest -> newest
    assert.equal(frames[2]?.function, "handleScan");
    assert.equal(frames[2]?.lineno, 10);
    assert.equal(frames[2]?.colno, 5);
    assert.equal(frames[2]?.in_app, true);
    assert.doesNotMatch(JSON.stringify(frames), /top_secret|u:p@db/);
    assert.equal(frames[1]?.in_app, false);

    assert.deepEqual(parseStackFrames(undefined), []);
    assert.deepEqual(parseStackFrames("not a real stack trace"), []);
  });

  it("serializes a valid Sentry envelope with exact content type and never throws on network errors", async () => {
    let capturedContentType = "";
    let sentBody = "";
    const ok = await captureServerException(
      new Error("DB error postgres://u:p@h/db"),
      { tags: { route: "/api/scans" } },
      {
        env: { SENTRY_DSN: "https://pub@o1.ingest.sentry.io/99", VERCEL_ENV: "production" },
        fetchImpl: async (url, init) => {
          assert.equal(String(url), "https://o1.ingest.sentry.io/api/99/envelope/");
          const h = init?.headers as Record<string, string>;
          capturedContentType = h["Content-Type"] ?? "";
          assert.match(h["X-Sentry-Auth"] ?? "", /sentry_key=pub/);
          sentBody = String(init?.body ?? "");
          return new Response("{}", { status: 200 });
        },
      },
    );
    assert.equal(ok.sent, true);
    assert.ok(ok.eventId);
    assert.equal(capturedContentType, "application/x-sentry-envelope");
    assert.doesNotMatch(sentBody, /u:p@h/);

    const lines = sentBody.trimEnd().split("\n");
    assert.equal(lines.length, 3);
    const envHeader = JSON.parse(lines[0]!) as { event_id: string; sent_at: string };
    const itemHeader = JSON.parse(lines[1]!) as { type: string; content_type: string; length: number };
    const payload = lines[2]!;
    assert.equal(envHeader.event_id, ok.eventId);
    assert.equal(itemHeader.type, "event");
    assert.equal(itemHeader.content_type, "application/json");
    assert.equal(itemHeader.length, new TextEncoder().encode(payload).byteLength);

    const parsedEvent = JSON.parse(payload) as { exception: { values: Array<{ type: string; stacktrace?: { frames: unknown[] } }> } };
    assert.equal(parsedEvent.exception.values[0]?.type, "Error");
    assert.ok((parsedEvent.exception.values[0]?.stacktrace?.frames.length ?? 0) > 0);

    // Also confirm serializeSentryEnvelope matches buildScrubbedEvent
    const manualEnv = serializeSentryEnvelope(buildScrubbedEvent(new Error("test")));
    assert.equal(manualEnv.trimEnd().split("\n").length, 3);

    // Network failure and non-2xx fail safely
    const failNet = await captureServerException(
      new Error("network down"),
      undefined,
      {
        env: { SENTRY_DSN: "https://pub@o1.ingest.sentry.io/99" },
        fetchImpl: async () => {
          throw new Error("socket hang up");
        },
      },
    );
    assert.deepEqual(failNet, { sent: false });

    const failStatus = await captureServerException(
      new Error("rate limited"),
      undefined,
      {
        env: { SENTRY_DSN: "https://pub@o1.ingest.sentry.io/99" },
        fetchImpl: async () => new Response("too many", { status: 429 }),
      },
    );
    assert.deepEqual(failStatus, { sent: false });
  });
});
