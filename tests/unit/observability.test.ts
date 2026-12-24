import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildScrubbedEvent,
  captureServerException,
  isSentryEnabled,
  parseSentryDsn,
  scrubHeaders,
  scrubSensitiveString,
  scrubUrl,
} from "../../apps/web/src/lib/observability.ts";

describe("Observability / Sentry Reporter", () => {
  it("stays disabled when SENTRY_DSN is missing or invalid", async () => {
    assert.equal(isSentryEnabled({}), false);
    assert.equal(parseSentryDsn(""), null);
    assert.equal(parseSentryDsn("not-a-url"), null);
    assert.equal(parseSentryDsn("https://key@sentry.io/not-a-number"), null);

    const parsed = parseSentryDsn("https://abc123@o1.ingest.sentry.io/42");
    assert.deepEqual(parsed, {
      publicKey: "abc123",
      projectId: "42",
      endpointUrl: "https://o1.ingest.sentry.io/api/42/store/",
    });

    const res = await captureServerException(new Error("boom"), undefined, { env: {} });
    assert.deepEqual(res, { sent: false });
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

    const event = buildScrubbedEvent(new Error("Failed with Bearer secret999"), {
      request: {
        url: "https://example.com/api?token=secret123",
        method: "GET",
        headers: { Authorization: "Bearer nope", Cookie: "sid=1", accept: "application/json" },
      },
    });
    assert.doesNotMatch(JSON.stringify(event), /secret999|secret123|nope|sid=1/);
    assert.deepEqual(event.request?.headers, { accept: "application/json" });
  });

  it("sends scrubbed events when DSN is configured and never throws on network errors", async () => {
    let sentBody = "";
    const ok = await captureServerException(
      new Error("DB error postgres://u:p@h/db"),
      { tags: { route: "/api/scans" } },
      {
        env: { SENTRY_DSN: "https://pub@o1.ingest.sentry.io/99", VERCEL_ENV: "production" },
        fetchImpl: async (url, init) => {
          assert.equal(String(url), "https://o1.ingest.sentry.io/api/99/store/");
          sentBody = String(init?.body ?? "");
          return new Response("{}", { status: 200 });
        },
      },
    );
    assert.equal(ok.sent, true);
    assert.ok(ok.eventId);
    assert.doesNotMatch(sentBody, /u:p@h/);

    const failSafe = await captureServerException(
      new Error("network down"),
      undefined,
      {
        env: { SENTRY_DSN: "https://pub@o1.ingest.sentry.io/99" },
        fetchImpl: async () => {
          throw new Error("socket hang up");
        },
      },
    );
    assert.deepEqual(failSafe, { sent: false });
  });
});
