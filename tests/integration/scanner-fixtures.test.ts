import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { ScanNavigationError, runWebsiteScan } from "@launchlens/scanner";
import { runBrokenLinksAudit, runPerformanceAudit } from "@launchlens/audit-engines";

let server: Server;
let baseUrl: string;
const activeSlowTimers = new Set<ReturnType<typeof setTimeout>>();
let onSlowRequestHit: (() => void) | null = null;

before(async () => {
  server = createServer((req, res) => {
    const url = req.url ?? "/";
    if (url === "/healthy") {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "strict-origin-when-cross-origin",
        "Permissions-Policy": "camera=()",
        "Content-Security-Policy": "default-src 'self'",
      });
      res.end(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Healthy Fixture Page</title>
  <meta name="description" content="A healthy fixture page for LaunchLens tests." />
  <link rel="canonical" href="${baseUrl}/healthy" />
  <meta property="og:title" content="Healthy Fixture" />
  <meta property="og:description" content="Healthy description" />
  <meta property="og:image" content="${baseUrl}/ok.png" />
</head>
<body>
  <main>
    <h1>Welcome</h1>
    <img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="Pixel" width="10" height="10" />
    <label for="email">Email</label>
    <input id="email" type="email" />
  </main>
</body>
</html>`);
      return;
    }

    if (url === "/broken") {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Set-Cookie": "session_id=abc123; Path=/",
      });
      res.end(`<!DOCTYPE html>
<html>
<head>
  <script type="application/ld+json">{ invalid json }</script>
</head>
<body>
  <div style="width: 1200px; height: 20px;">Wide overflow block</div>
  <div style="width: 200px; overflow-x: hidden;"><span style="display:inline-block;width:500px;">Clipped text</span></div>
  <img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" />
  <input type="text" />
  <a href="/does-not-exist">Broken Link</a>
  <a href="/loop-a">Loop Link</a>
  <a href="/rate-limited">Rate Limited Link</a>
  <a href="/redir-1">Redirect Chain Link</a>
</body>
</html>`);
      return;
    }

    if (url === "/loop-a") {
      res.writeHead(302, { Location: "/loop-b" });
      res.end();
      return;
    }

    if (url === "/loop-b") {
      res.writeHead(302, { Location: "/loop-a" });
      res.end();
      return;
    }

    if (url === "/rate-limited") {
      res.writeHead(429, { "Content-Type": "text/plain" });
      res.end("Too Many Requests");
      return;
    }

    if (url === "/redir-1") {
      res.writeHead(302, { Location: "/redir-2" });
      res.end();
      return;
    }
    if (url === "/redir-2") {
      res.writeHead(302, { Location: "/redir-3" });
      res.end();
      return;
    }
    if (url === "/redir-3") {
      res.writeHead(302, { Location: "/healthy" });
      res.end();
      return;
    }

    if (url === "/malformed") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<html><body><h1>Unclosed tag<div><p>Malformed markup");
      return;
    }

    if (url === "/server-error") {
      res.writeHead(500, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<html><head><title>Error</title></head><body><h1>500 Internal Server Error</h1></body></html>");
      return;
    }

    if (url === "/slow") {
      onSlowRequestHit?.();
      const timer = setTimeout(() => {
        activeSlowTimers.delete(timer);
        if (!res.writableEnded) {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          res.end("<html><head><title>Slow</title></head><body><h1>Eventually loaded</h1></body></html>");
        }
      }, 15_000);
      activeSlowTimers.add(timer);
      req.on("close", () => {
        clearTimeout(timer);
        activeSlowTimers.delete(timer);
      });
      return;
    }

    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Not Found");
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Failed to bind fixture server");
  }
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  for (const timer of activeSlowTimers) {
    clearTimeout(timer);
  }
  activeSlowTimers.clear();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("Scanner Integration (Fixture Sites)", () => {
  it("scans a healthy fixture page with high score and minimal findings", async () => {
    const report = await runWebsiteScan({
      url: `${baseUrl}/healthy`,
      config: {
        maxPages: 1,
        runLighthouse: false,
        allowPrivateNetwork: true,
      },
    });

    assert.equal(report.summary.pagesScanned, 1);
    assert.equal(
      report.findings.some((f) => f.ruleId === "a11y-image-alt"),
      false,
    );
    assert.equal(
      report.findings.some((f) => f.ruleId === "seo-missing-title"),
      false,
    );
    assert.equal(
      report.findings.some((f) => f.ruleId === "mobile-horizontal-overflow"),
      false,
    );
  });

  it("detects alt text, form label, lang, SEO, overflow, broken link, redirect loop, and security issues", async () => {
    const report = await runWebsiteScan({
      url: `${baseUrl}/broken`,
      config: {
        maxPages: 1,
        runLighthouse: false,
        allowPrivateNetwork: true,
      },
    });

    const ruleIds = new Set(report.findings.map((f) => f.ruleId));
    assert.equal(ruleIds.has("a11y-image-alt"), true);
    assert.equal(ruleIds.has("a11y-form-label"), true);
    assert.equal(ruleIds.has("a11y-html-lang"), true);
    assert.equal(ruleIds.has("seo-missing-title"), true);
    assert.equal(ruleIds.has("seo-missing-meta-description"), true);
    assert.equal(ruleIds.has("seo-invalid-structured-data"), true);
    assert.equal(ruleIds.has("seo-missing-image-alt"), true);
    assert.equal(ruleIds.has("mobile-missing-viewport"), true);
    assert.equal(ruleIds.has("mobile-horizontal-overflow"), true);
    assert.equal(ruleIds.has("mobile-clipped-content"), true);
    assert.equal(ruleIds.has("links-broken-internal"), true);
    assert.equal(ruleIds.has("links-redirect-chain"), true);
    assert.equal(ruleIds.has("links-inconclusive"), true);
    assert.equal(ruleIds.has("sec-no-https"), true);
    assert.equal(ruleIds.has("sec-missing-csp"), true);
    assert.equal(ruleIds.has("sec-weak-cookie-attributes"), true);
  });

  it("handles malformed HTML with HTTP 200 without crashing", async () => {
    const malformedReport = await runWebsiteScan({
      url: `${baseUrl}/malformed`,
      config: { maxPages: 1, runLighthouse: false, allowPrivateNetwork: true },
    });
    assert.equal(malformedReport.summary.pagesScanned, 1);
    assert.equal(malformedReport.pages[0]?.statusCode, 200);
  });

  it("rejects root HTTP 500 error pages with ScanNavigationError instead of auditing them", async () => {
    await assert.rejects(
      () =>
        runWebsiteScan({
          url: `${baseUrl}/server-error`,
          config: { maxPages: 1, runLighthouse: false, allowPrivateNetwork: true },
        }),
      (err: unknown) =>
        err instanceof ScanNavigationError &&
        err.statusCode === 500 &&
        /could not complete this audit/i.test(err.message) &&
        /HTTP 500 Internal Server Error/i.test(err.message) &&
        /scores and findings are unavailable/i.test(err.message),
    );
  });

  it("cancels an active page scan promptly and preserves the cancellation reason", async () => {
    const controller = new AbortController();
    const expectedReason = new Error("User cancelled active scan");
    expectedReason.name = "AbortError";

    let cancelTimer: ReturnType<typeof setTimeout> | undefined;
    let enteredScanningPage = false;

    onSlowRequestHit = () => {
      if (enteredScanningPage && !controller.signal.aborted) {
        cancelTimer = setTimeout(() => {
          controller.abort(expectedReason);
        }, 100);
      }
    };

    const startedAt = Date.now();
    try {
      await assert.rejects(
        () =>
          runWebsiteScan({
            url: `${baseUrl}/slow`,
            config: {
              maxPages: 1,
              timeoutMs: 20_000,
              runLighthouse: false,
              allowPrivateNetwork: true,
            },
            signal: controller.signal,
            onProgress: (event) => {
              if (event.stage === "scanning_page") {
                enteredScanningPage = true;
              }
            },
          }),
        (err: unknown) => {
          assert.equal(err, expectedReason);
          return true;
        },
      );
      const elapsedMs = Date.now() - startedAt;
      assert.equal(enteredScanningPage, true);
      assert.ok(
        elapsedMs < 10_000,
        `Expected cancellation well before 15000ms delay, took ${elapsedMs}ms`,
      );
    } finally {
      onSlowRequestHit = null;
      if (cancelTimer) clearTimeout(cancelTimer);
    }
  });

  it("propagates overall scan cancellation in broken-link audit without converting to links-inconclusive", async () => {
    const controller = new AbortController();
    const timeoutReason = new Error("Overall scan timed out during link check");
    timeoutReason.name = "TimeoutError";

    const cancelTimer = setTimeout(() => {
      controller.abort(timeoutReason);
    }, 100);

    try {
      await assert.rejects(
        () =>
          runBrokenLinksAudit({
            pageUrl: `${baseUrl}/healthy`,
            links: [`${baseUrl}/slow`],
            allowPrivateNetwork: true,
            timeoutMs: 10_000,
            signal: controller.signal,
          }),
        (err: unknown) => {
          assert.equal(err, timeoutReason);
          return true;
        },
      );
    } finally {
      clearTimeout(cancelTimer);
    }
  });

  it("propagates cancellation reason from runPerformanceAudit instead of returning inconclusive error", async () => {
    const controller = new AbortController();
    const cancelReason = new Error("Cancelled before Lighthouse");
    cancelReason.name = "AbortError";
    controller.abort(cancelReason);

    await assert.rejects(
      () => runPerformanceAudit(`${baseUrl}/healthy`, 10_000, controller.signal),
      (err: unknown) => {
        assert.equal(err, cancelReason);
        return true;
      },
    );
  });
});
