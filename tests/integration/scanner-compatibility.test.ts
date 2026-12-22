import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { Page, Route } from "playwright";
import {
  ScanNavigationError,
  createScanRouteHandler,
  runWebsiteScan,
} from "@launchlens/scanner";
import { SsrfValidationError } from "@launchlens/shared";

let server: Server;
let baseUrl: string;

const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

before(async () => {
  server = createServer((req, res) => {
    const reqUrl = req.url ?? "/";

    if (reqUrl === "/heavy-hub") {
      const imgs = Array.from(
        { length: 25 },
        (_, i) => `<img src="/img-${i}.png" alt="img ${i}" />`,
      ).join("");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!DOCTYPE html>
<html lang="en">
<head><title>Heavy Hub</title><meta name="description" content="Heavy hub page." /><meta name="viewport" content="width=device-width, initial-scale=1" /></head>
<body>
  <main>
    <h1>Heavy Hub</h1>
    ${imgs}
    <a href="/page-2">Page 2</a>
    <a href="/restricted-sub">Restricted Subpage</a>
    <a href="/pdf-doc">PDF Doc</a>
    <a href="/page-2#dup">Duplicate Fragment</a>
  </main>
</body>
</html>`);
      return;
    }

    if (reqUrl === "/fail-fanout") {
      const links = Array.from(
        { length: 8 },
        (_, i) => `<a href="/fail-sub-${i}">Fail ${i}</a>`,
      ).join("");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!DOCTYPE html>
<html lang="en">
<head><title>Fail Fanout</title><meta name="description" content="Links to failing pages." /><meta name="viewport" content="width=device-width, initial-scale=1" /></head>
<body><main><h1>Fail Fanout</h1>${links}</main></body>
</html>`);
      return;
    }

    if (reqUrl.startsWith("/fail-sub-")) {
      res.writeHead(403, { "Content-Type": "text/plain" });
      res.end("Forbidden");
      return;
    }

    if (reqUrl === "/mixed-fail-then-ok") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!DOCTYPE html>
<html lang="en">
<head><title>Mixed Hub</title><meta name="description" content="Mixed hub." /><meta name="viewport" content="width=device-width, initial-scale=1" /></head>
<body>
  <main>
    <h1>Mixed Hub</h1>
    <a href="/fail-sub-a">Fail A</a>
    <a href="/fail-sub-b">Fail B</a>
    <a href="/page-2">Good Page</a>
    <a href="/spa-sub">Extra Unattempted</a>
  </main>
</body>
</html>`);
      return;
    }

    if (reqUrl === "/iframe-hub") {
      const iframes = Array.from(
        { length: 12 },
        (_, i) => `<iframe title="Frame ${i}" src="/iframe-doc-${i}"></iframe>`,
      ).join("");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!DOCTYPE html>
<html lang="en">
<head><title>Iframe Hub</title><meta name="description" content="Many iframes." /><meta name="viewport" content="width=device-width, initial-scale=1" /></head>
<body>
  <main>
    <h1>Iframe Hub</h1>
    ${iframes}
    <a href="/page-2">Page 2</a>
  </main>
</body>
</html>`);
      return;
    }

    if (reqUrl.startsWith("/iframe-doc-")) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<!DOCTYPE html><html lang='en'><head><title>Frame</title></head><body>ok</body></html>");
      return;
    }

    if (reqUrl.startsWith("/img-redir-")) {
      const id = reqUrl.replace("/img-redir-", "");
      res.writeHead(302, { Location: `/img-${id}.png` });
      res.end();
      return;
    }

    if (reqUrl.startsWith("/img-")) {
      res.writeHead(200, { "Content-Type": "image/png" });
      res.end(ONE_PIXEL_PNG);
      return;
    }

    if (reqUrl === "/subresource-redir-hub") {
      const imgs = Array.from(
        { length: 6 },
        (_, i) => `<img src="/img-redir-${i}" alt="redir ${i}" />`,
      ).join("");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!DOCTYPE html>
<html lang="en">
<head><title>Subresource Redirects</title><meta name="description" content="Redirected images." /><meta name="viewport" content="width=device-width, initial-scale=1" /></head>
<body><main><h1>Subresource Redirects</h1>${imgs}<a href="/page-2">Next</a></main></body>
</html>`);
      return;
    }

    if (reqUrl === "/page-2") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!DOCTYPE html>
<html lang="en">
<head><title>Page Two</title><meta name="description" content="Second page." /><meta name="viewport" content="width=device-width, initial-scale=1" /></head>
<body><main><h1>Page Two</h1><a href="/heavy-hub">Back Home</a></main></body>
</html>`);
      return;
    }

    if (reqUrl === "/restricted-sub") {
      res.writeHead(403, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<html><head><title>Access Denied</title></head><body><h1>403 Forbidden</h1></body></html>");
      return;
    }

    if (reqUrl === "/unauthorized-home") {
      res.writeHead(401, { "Content-Type": "text/plain" });
      res.end("Unauthorized");
      return;
    }

    if (reqUrl === "/forbidden-plain-home") {
      res.writeHead(403, { "Content-Type": "text/plain" });
      res.end("Forbidden");
      return;
    }

    if (reqUrl === "/pdf-doc") {
      res.writeHead(200, { "Content-Type": "application/pdf" });
      res.end("%PDF-1.4 mock");
      return;
    }

    if (reqUrl === "/spa-sub") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!DOCTYPE html>
<html lang="en">
<head><title>SPA Sub</title><meta name="description" content="SPA sub page." /><meta name="viewport" content="width=device-width, initial-scale=1" /></head>
<body><main><h1>SPA Sub</h1><a href="/spa-hydrated">Back</a></main></body>
</html>`);
      return;
    }

    if (reqUrl === "/spa-hydrated") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!DOCTYPE html>
<html lang="en">
<head><title>SPA App</title><meta name="description" content="SPA page." /><meta name="viewport" content="width=device-width, initial-scale=1" /></head>
<body>
  <div id="root"></div>
  <script>
    setTimeout(() => {
      document.getElementById("root").innerHTML = "<main><h1>Hydrated SPA</h1><a href='/spa-sub'>Next</a></main>";
    }, 80);
  </script>
</body>
</html>`);
      return;
    }

    if (reqUrl === "/captcha-home") {
      res.writeHead(403, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<html><head><title>Robot Check</title></head><body><h1>Verify you are human - CAPTCHA</h1></body></html>");
      return;
    }

    if (reqUrl === "/captcha-200") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<html><head><title>Just a moment...</title></head><body><p>Please verify you are human (cf-challenge)</p></body></html>");
      return;
    }

    if (reqUrl === "/rate-limited-home") {
      res.writeHead(429, { "Content-Type": "text/plain" });
      res.end("Too Many Requests");
      return;
    }

    if (reqUrl === "/redir-start") {
      res.writeHead(302, { Location: "/spa-sub" });
      res.end();
      return;
    }

    if (reqUrl.startsWith("/chain-12-")) {
      const n = Number.parseInt(reqUrl.replace("/chain-12-", ""), 10);
      if (n < 12) {
        res.writeHead(302, { Location: `/chain-12-${n + 1}` });
      } else {
        res.writeHead(302, { Location: "/page-2" });
      }
      res.end();
      return;
    }

    if (reqUrl.startsWith("/chain-22-")) {
      const n = Number.parseInt(reqUrl.replace("/chain-22-", ""), 10);
      if (n < 22) {
        res.writeHead(302, { Location: `/chain-22-${n + 1}` });
      } else {
        res.writeHead(302, { Location: "/page-2" });
      }
      res.end();
      return;
    }

    if (reqUrl === "/loop-a") {
      res.writeHead(302, { Location: "/loop-b" });
      res.end();
      return;
    }

    if (reqUrl === "/loop-b") {
      res.writeHead(302, { Location: "/loop-a" });
      res.end();
      return;
    }

    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Not Found");
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Failed to bind server");
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("Scanner Compatibility & Resilience (Fixtures)", () => {
  it("enforces strict maxPages crawl-attempt limit even when secondary pages fail", async () => {
    const report = await runWebsiteScan({
      url: `${baseUrl}/fail-fanout`,
      config: {
        maxPages: 3,
        runLighthouse: false,
        allowPrivateNetwork: true,
      },
    });

    assert.equal(report.outcome, "COMPLETED_WITH_WARNINGS");
    assert.equal(report.summary.pagesAttempted, 3);
    assert.equal(report.summary.pagesScanned, 1);
    assert.equal(report.summary.pagesFailed, 2);
    assert.equal(report.summary.pagesSkipped, 6);
    assert.match(report.summary.headline, /encountered 2 failed pages/);
    assert.match(report.summary.headline, /left 6 discovered pages unattempted/);
  });

  it("respects strict maxPages when multiple pages fail before another succeeds", async () => {
    const report = await runWebsiteScan({
      url: `${baseUrl}/mixed-fail-then-ok`,
      config: {
        maxPages: 4,
        runLighthouse: false,
        allowPrivateNetwork: true,
      },
    });

    assert.equal(report.summary.pagesAttempted, 4);
    assert.equal(report.summary.pagesScanned, 2);
    assert.equal(report.summary.pagesFailed, 2);
    // /spa-sub from /mixed-fail-then-ok plus /heavy-hub discovered on /page-2
    assert.equal(report.summary.pagesSkipped, 2);
  });

  it("isolates subresource budget exhaustion so secondary page navigations still succeed and skips restricted/non-HTML subpages", async () => {
    const report = await runWebsiteScan({
      url: `${baseUrl}/heavy-hub`,
      config: {
        maxPages: 4,
        maxRequests: 20,
        runLighthouse: false,
        allowPrivateNetwork: true,
      },
    });

    assert.equal(report.outcome, "COMPLETED_WITH_WARNINGS");
    assert.ok(report.summary.pagesScanned >= 2, "Expected /heavy-hub and /page-2 to be scanned");
    assert.ok((report.metadata.requestBudget?.exhaustedSubresources ?? 0) > 0);
    assert.equal(report.metadata.requestBudget?.exhaustedDocuments, 0);
    assert.equal(report.summary.pagesAttempted, 4);
    assert.ok(
      report.failedPages?.some(
        (fp) => fp.classification === "target_restricted" || fp.classification === "unsupported_content",
      ),
    );
  });

  it("isolates iframe navigations from the main-frame document budget", async () => {
    const report = await runWebsiteScan({
      url: `${baseUrl}/iframe-hub`,
      config: {
        maxPages: 2,
        maxRequests: 30,
        runLighthouse: false,
        allowPrivateNetwork: true,
      },
    });

    assert.equal(report.summary.pagesScanned, 2);
    assert.equal(report.metadata.requestBudget?.exhaustedDocuments, 0);
    assert.ok((report.metadata.requestBudget?.nonMainDocumentCount ?? 0) >= 10);
  });

  it("keeps subresource redirects out of the main-frame redirect budget", async () => {
    const report = await runWebsiteScan({
      url: `${baseUrl}/subresource-redir-hub`,
      config: {
        maxPages: 2,
        maxRequests: 30,
        runLighthouse: false,
        allowPrivateNetwork: true,
      },
    });

    assert.equal(report.summary.pagesScanned, 2);
    assert.equal(report.metadata.requestBudget?.redirectCount, 0);

    // Direct unit check on route handler for Playwright redirectedFrom() subresources
    const handler = createScanRouteHandler({
      allowPrivateNetwork: true,
      maxRequests: 20,
      maxRedirectRequests: 0,
    });
    const fakePage = {} as Page;
    const prevReq = {
      url: () => `${baseUrl}/img-redir-0`,
      redirectedFrom: () => null,
    };
    const fakeSubresourceRedirectRoute = {
      request: () => ({
        url: () => `${baseUrl}/img-0.png`,
        isNavigationRequest: () => false,
        redirectedFrom: () => prevReq,
        frame: () => ({ parentFrame: () => null, page: () => fakePage }),
      }),
      abort: async () => undefined,
      continue: async () => undefined,
    } as unknown as Route;

    await handler(fakeSubresourceRedirectRoute);
    assert.equal(handler.getStats().redirectCount, 0);
    assert.equal(handler.getStats().exhaustedRedirects, 0);
    assert.equal(handler.getStats().subresourceCount, 1);
    assert.equal(handler.getStats().subresourceRedirectCount, 1);
  });

  it("allows legitimate 12-hop redirect chains, rejects >20-hop chains separately from loops", async () => {
    const longValid = await runWebsiteScan({
      url: `${baseUrl}/chain-12-1`,
      config: {
        maxPages: 1,
        runLighthouse: false,
        allowPrivateNetwork: true,
      },
    });
    assert.equal(longValid.summary.pagesScanned, 1);
    assert.equal(longValid.metadata.requestBudget?.redirectLoopsBlocked, 0);

    await assert.rejects(
      () =>
        runWebsiteScan({
          url: `${baseUrl}/chain-22-1`,
          config: { maxPages: 1, runLighthouse: false, allowPrivateNetwork: true },
        }),
      (err: unknown) =>
        err instanceof ScanNavigationError && err.classification === "redirect_chain_too_long",
    );

    await assert.rejects(
      () =>
        runWebsiteScan({
          url: `${baseUrl}/loop-a`,
          config: { maxPages: 1, runLighthouse: false, allowPrivateNetwork: true },
        }),
      (err: unknown) =>
        err instanceof ScanNavigationError && err.classification === "redirect_loop",
    );
  });

  it("does not allow a subresource SSRF block to contaminate navigation block-reason state", async () => {
    const handler = createScanRouteHandler({
      allowPrivateNetwork: false,
      maxRequests: 20,
    });
    const fakePage = {} as Page;
    const fakeSubresourceRoute = {
      request: () => ({
        url: () => "http://127.0.0.1:9999/secret.png",
        isNavigationRequest: () => false,
        redirectedFrom: () => null,
        frame: () => ({ parentFrame: () => null, page: () => fakePage }),
      }),
      abort: async () => undefined,
      continue: async () => undefined,
    } as unknown as Route;

    await handler(fakeSubresourceRoute);
    assert.equal(handler.getStats().blockedSsrf, 1);
    assert.equal(handler.getBlockReason(fakePage), null);
    assert.equal(handler.getLastBlockReason(), null);
  });

  it("isolates accessibility and mobile audit failures without discarding loaded pages", async () => {
    const a11yReport = await runWebsiteScan({
      url: `${baseUrl}/page-2`,
      config: { maxPages: 1, runLighthouse: false, allowPrivateNetwork: true },
      _hooks: {
        runAccessibilityAudit: async () => {
          throw new Error("Simulated axe-core crash");
        },
      },
    });

    assert.equal(a11yReport.summary.pagesScanned, 1);
    assert.equal(a11yReport.summary.pagesFailed, 0);
    assert.equal(a11yReport.summary.auditFailures, 1);
    assert.equal(a11yReport.outcome, "COMPLETED_WITH_WARNINGS");
    assert.ok(
      a11yReport.unassessedChecks.some((c) => c.category === "accessibility" && /Simulated axe-core/.test(c.reason)),
    );
    const a11yCat = a11yReport.categoryScores.find((c) => c.category === "accessibility");
    const seoCat = a11yReport.categoryScores.find((c) => c.category === "seo");
    assert.equal(a11yCat?.assessed, false);
    assert.equal(seoCat?.assessed, true);

    const mobileReport = await runWebsiteScan({
      url: `${baseUrl}/page-2`,
      config: { maxPages: 1, runLighthouse: false, allowPrivateNetwork: true },
      _hooks: {
        runMobileAudit: async () => {
          throw new Error("Simulated mobile viewport crash");
        },
      },
    });

    assert.equal(mobileReport.summary.pagesScanned, 1);
    assert.equal(mobileReport.summary.pagesFailed, 0);
    assert.equal(mobileReport.summary.auditFailures, 1);
    assert.equal(
      mobileReport.categoryScores.find((c) => c.category === "mobile")?.assessed,
      false,
    );
  });

  it("continues crawling when secondary page creation fails", async () => {
    let calls = 0;
    const report = await runWebsiteScan({
      url: `${baseUrl}/mixed-fail-then-ok`,
      config: { maxPages: 3, runLighthouse: false, allowPrivateNetwork: true },
      _hooks: {
        createPage: async (ctx) => {
          calls += 1;
          if (calls === 2) {
            throw new Error("Simulated newPage failure");
          }
          return ctx.newPage();
        },
      },
    });

    assert.equal(report.summary.pagesAttempted, 3);
    assert.equal(report.summary.pagesScanned, 1);
    assert.equal(report.summary.pagesFailed, 2);
    assert.ok(report.failedPages?.some((fp) => fp.classification === "page_creation_failed"));
  });

  it("handles hydrated SPA content and redirects without duplicate crawling", async () => {
    const report = await runWebsiteScan({
      url: `${baseUrl}/spa-hydrated`,
      config: {
        maxPages: 3,
        runLighthouse: false,
        allowPrivateNetwork: true,
      },
    });

    assert.equal(report.summary.pagesScanned, 2);
    assert.equal(report.pages[0]?.title, "SPA App");

    const redirReport = await runWebsiteScan({
      url: `${baseUrl}/redir-start`,
      config: {
        maxPages: 3,
        runLighthouse: false,
        allowPrivateNetwork: true,
      },
    });
    assert.equal(redirReport.summary.pagesScanned, 2);
  });

  it("classifies 401, 403 text/plain, 429 text/plain, CAPTCHA 403, and CAPTCHA 200 accurately", async () => {
    for (const [path, expected] of [
      ["/unauthorized-home", "target_restricted"],
      ["/forbidden-plain-home", "target_restricted"],
      ["/rate-limited-home", "rate_limited"],
      ["/captcha-home", "captcha_challenge"],
      ["/captcha-200", "captcha_challenge"],
    ] as const) {
      await assert.rejects(
        () =>
          runWebsiteScan({
            url: `${baseUrl}${path}`,
            config: { maxPages: 1, runLighthouse: false, allowPrivateNetwork: true },
          }),
        (err: unknown) => err instanceof ScanNavigationError && err.classification === expected,
      );
    }
  });

  it("isolates subresource redirect loops and excessive chains from main-frame navigation redirect stats", async () => {
    const handler = createScanRouteHandler({
      allowPrivateNetwork: true,
      maxRequests: 20,
      maxRedirectRequests: 5,
      maxRedirectHops: 20,
    });
    const fakePage = {} as Page;

    const buildChain = (urls: string[]) => {
      let current: { url: () => string; redirectedFrom: () => unknown } | null = null;
      for (const u of urls) {
        const prev = current;
        current = { url: () => u, redirectedFrom: () => prev };
      }
      return current!;
    };

    const makeSubRoute = (chain: ReturnType<typeof buildChain>) =>
      ({
        request: () => ({
          ...chain,
          isNavigationRequest: () => false,
          frame: () => ({ parentFrame: () => null, page: () => fakePage }),
        }),
        abort: async () => undefined,
        continue: async () => undefined,
      }) as unknown as Route;

    // 1. Long but permitted subresource redirect (12 hops)
    const okUrls = Array.from({ length: 13 }, (_, i) => `${baseUrl}/img-hop-${i}`);
    await handler(makeSubRoute(buildChain(okUrls)));
    assert.equal(handler.getStats().subresourceRedirectCount, 1);
    assert.equal(handler.getStats().redirectCount, 0);
    assert.equal(handler.getStats().subresourceRedirectChainTooLongBlocked, 0);

    // 2. Excessive subresource redirect chain (22 hops)
    const tooLongUrls = Array.from({ length: 23 }, (_, i) => `${baseUrl}/img-long-${i}`);
    await handler(makeSubRoute(buildChain(tooLongUrls)));
    assert.equal(handler.getStats().subresourceRedirectChainTooLongBlocked, 1);
    assert.equal(handler.getStats().redirectChainTooLongBlocked, 0);
    assert.equal(handler.getStats().exhaustedRedirects, 0);
    assert.equal(handler.getBlockReason(fakePage), null);

    // 3. Subresource redirect loop (A -> B -> A)
    const loopUrls = [`${baseUrl}/img-a`, `${baseUrl}/img-b`, `${baseUrl}/img-a`];
    await handler(makeSubRoute(buildChain(loopUrls)));
    assert.equal(handler.getStats().subresourceRedirectLoopsBlocked, 1);
    assert.equal(handler.getStats().redirectLoopsBlocked, 0);
    assert.equal(handler.getStats().exhaustedRedirects, 0);
    assert.equal(handler.getBlockReason(fakePage), null);

    // 4. Legitimate main-frame navigation still succeeds afterward
    const mainNav = {
      request: () => ({
        url: () => `${baseUrl}/page-2`,
        isNavigationRequest: () => true,
        redirectedFrom: () => null,
        frame: () => ({ parentFrame: () => null, page: () => fakePage }),
      }),
      abort: async () => undefined,
      continue: async () => undefined,
    } as unknown as Route;
    await handler(mainNav);
    assert.equal(handler.getStats().documentCount, 1);
    assert.equal(handler.getStats().exhaustedDocuments, 0);
  });

  it("isolates response.allHeaders() and page.content() failures from navigation failures", async () => {
    // response.allHeaders() failure
    const headersFailReport = await runWebsiteScan({
      url: `${baseUrl}/page-2`,
      config: { maxPages: 1, runLighthouse: false, allowPrivateNetwork: true },
      _hooks: {
        getResponseHeaders: async () => {
          throw new Error("Simulated allHeaders failure");
        },
      },
    });
    assert.equal(headersFailReport.summary.pagesScanned, 1);
    assert.equal(headersFailReport.summary.pagesFailed, 0);
    assert.equal(headersFailReport.summary.auditFailures, 1);
    assert.equal(headersFailReport.failedPages, undefined);
    assert.equal(
      headersFailReport.categoryScores.find((c) => c.category === "security")?.assessed,
      false,
    );
    assert.equal(
      headersFailReport.categoryScores.find((c) => c.category === "seo")?.assessed,
      true,
    );
    assert.equal(headersFailReport.pages[0]?.title, "Page Two");

    // page.content() failure
    const contentFailReport = await runWebsiteScan({
      url: `${baseUrl}/page-2`,
      config: { maxPages: 1, runLighthouse: false, allowPrivateNetwork: true },
      _hooks: {
        getPageContent: async () => {
          throw new Error("Simulated page.content failure");
        },
      },
    });
    assert.equal(contentFailReport.summary.pagesScanned, 1);
    assert.equal(contentFailReport.summary.pagesFailed, 0);
    assert.equal(contentFailReport.summary.auditFailures, 1);
    assert.equal(contentFailReport.failedPages, undefined);
    assert.equal(
      contentFailReport.categoryScores.find((c) => c.category === "seo")?.assessed,
      false,
    );
    assert.equal(
      contentFailReport.categoryScores.find((c) => c.category === "security")?.assessed,
      true,
    );
    assert.equal(
      contentFailReport.categoryScores.find((c) => c.category === "accessibility")?.assessed,
      true,
    );

    // Cancellation during page.content() must propagate as cancellation, not audit failure
    const controller = new AbortController();
    await assert.rejects(
      () =>
        runWebsiteScan({
          url: `${baseUrl}/page-2`,
          config: { maxPages: 1, runLighthouse: false, allowPrivateNetwork: true },
          signal: controller.signal,
          _hooks: {
            getPageContent: async () => {
              controller.abort(new Error("ABORT_DURING_CONTENT"));
              throw new Error("Should be overridden by abort");
            },
          },
        }),
      (err: unknown) => err instanceof Error && /ABORT_DURING_CONTENT/.test(err.message),
    );
  });

  it("handles missing navResponse without false missing-security-header findings and preserves cancellation during header extraction", async () => {
    // 1. Valid response with headers -> security audit runs normally
    const validReport = await runWebsiteScan({
      url: `${baseUrl}/page-2`,
      config: { maxPages: 1, runLighthouse: false, allowPrivateNetwork: true },
    });
    assert.equal(
      validReport.categoryScores.find((c) => c.category === "security")?.assessed,
      true,
    );

    // 2. Successful navigation returning null response -> security unassessed, no false header findings
    const nullResponseReport = await runWebsiteScan({
      url: `${baseUrl}/page-2`,
      config: { maxPages: 1, runLighthouse: false, allowPrivateNetwork: true },
      _hooks: {
        createPage: async (ctx) => {
          const realPage = await ctx.newPage();
          return new Proxy(realPage, {
            get(target, prop, receiver) {
              if (prop === "goto") {
                return async (...args: Parameters<Page["goto"]>) => {
                  await target.goto(...args);
                  return null;
                };
              }
              const value = Reflect.get(target, prop, receiver);
              return typeof value === "function" ? value.bind(target) : value;
            },
          });
        },
      },
    });
    assert.equal(nullResponseReport.summary.pagesScanned, 1);
    assert.equal(nullResponseReport.summary.pagesFailed, 0);
    assert.equal(nullResponseReport.summary.auditFailures, 1);
    assert.equal(nullResponseReport.failedPages, undefined);
    assert.equal(
      nullResponseReport.categoryScores.find((c) => c.category === "security")?.assessed,
      false,
    );
    assert.equal(
      nullResponseReport.categoryScores.find((c) => c.category === "seo")?.assessed,
      true,
    );
    assert.equal(
      nullResponseReport.categoryScores.find((c) => c.category === "accessibility")?.assessed,
      true,
    );
    assert.equal(
      nullResponseReport.categoryScores.find((c) => c.category === "mobile")?.assessed,
      true,
    );
    assert.equal(
      nullResponseReport.findings.some((f) => f.category === "security"),
      false,
    );
    assert.ok(
      nullResponseReport.unassessedChecks.some(
        (c) =>
          c.category === "security" &&
          /No main-document HTTP response headers/i.test(c.reason),
      ),
    );

    // 3. Cancellation during response.allHeaders() remains cancellation, not audit failure
    const controller = new AbortController();
    await assert.rejects(
      () =>
        runWebsiteScan({
          url: `${baseUrl}/page-2`,
          config: { maxPages: 1, runLighthouse: false, allowPrivateNetwork: true },
          signal: controller.signal,
          _hooks: {
            getResponseHeaders: async () => {
              controller.abort(new Error("ABORT_DURING_HEADERS"));
              throw new Error("Should be overridden by abort");
            },
          },
        }),
      (err: unknown) => err instanceof Error && /ABORT_DURING_HEADERS/.test(err.message),
    );
  });

  it("distinguishes malformed URLs and unsupported protocols from SSRF blocks", async () => {
    const handler = createScanRouteHandler({
      allowPrivateNetwork: false,
      maxRequests: 20,
    });
    const fakePage = {} as Page;
    let aborted = 0;

    const makeRoute = (url: string, isNav: boolean) =>
      ({
        request: () => ({
          url: () => url,
          isNavigationRequest: () => isNav,
          redirectedFrom: () => null,
          frame: () => ({ parentFrame: () => null, page: () => fakePage }),
        }),
        abort: async () => {
          aborted += 1;
        },
        continue: async () => undefined,
      }) as unknown as Route;

    // 1. Malformed request URL (main frame)
    await handler(makeRoute("not-a-valid-url", true));
    assert.equal(aborted, 1);
    assert.equal(handler.getBlockReason(fakePage), "invalid_request_url");
    assert.equal(handler.getStats().blockedProtocol, 1);
    assert.equal(handler.getStats().blockedSsrf, 0);

    // 2. Valid URL using an unsupported protocol (main frame)
    handler.clearBlockReason(fakePage);
    await handler(makeRoute("ftp://example.com/archive.zip", true));
    assert.equal(aborted, 2);
    assert.equal(handler.getBlockReason(fakePage), "unsupported_protocol");
    assert.equal(handler.getStats().blockedProtocol, 2);
    assert.equal(handler.getStats().blockedSsrf, 0);

    // 3. HTTP URL rejected by SSRF validation (main frame)
    handler.clearBlockReason(fakePage);
    await handler(makeRoute("http://127.0.0.1:9999/internal", true));
    assert.equal(aborted, 3);
    assert.equal(handler.getBlockReason(fakePage), "ssrf_blocked");
    assert.equal(handler.getStats().blockedProtocol, 2);
    assert.equal(handler.getStats().blockedSsrf, 1);

    // 4. Unsupported protocol requested by a subresource does not contaminate main-frame state
    handler.clearBlockReason(fakePage);
    await handler(makeRoute("mailto:user@example.com", false));
    assert.equal(aborted, 4);
    assert.equal(handler.getBlockReason(fakePage), null);
    assert.equal(handler.getStats().blockedProtocol, 3);
    assert.equal(handler.getStats().blockedSsrf, 1);

    // 5. Unsupported protocol blocked during main-frame navigation in Chromium
    const serverHandler = handler;
    const secondPage = {} as Page;
    const mainUnsupportedRoute = {
      request: () => ({
        url: () => "file:///etc/passwd",
        isNavigationRequest: () => true,
        redirectedFrom: () => null,
        frame: () => ({ parentFrame: () => null, page: () => secondPage }),
      }),
      abort: async () => {
        aborted += 1;
      },
      continue: async () => undefined,
    } as unknown as Route;
    await serverHandler(mainUnsupportedRoute);
    assert.equal(aborted, 5);
    assert.equal(serverHandler.getBlockReason(secondPage), "unsupported_protocol");
    assert.equal(serverHandler.getStats().blockedProtocol, 4);
    assert.equal(serverHandler.getStats().blockedSsrf, 1);
  });

  it("distinguishes DNS resolution failures and unexpected validator errors from SSRF blocks", async () => {
    const fakePage = {} as Page;
    let aborted = 0;

    const makeMainRoute = (url: string) =>
      ({
        request: () => ({
          url: () => url,
          isNavigationRequest: () => true,
          redirectedFrom: () => null,
          frame: () => ({ parentFrame: () => null, page: () => fakePage }),
        }),
        abort: async () => {
          aborted += 1;
        },
        continue: async () => undefined,
      }) as unknown as Route;

    // 1. DNS_RESOLUTION_FAILED -> dns_failed, does not increment blockedSsrf
    const dnsHandler = createScanRouteHandler({
      allowPrivateNetwork: false,
      maxRequests: 20,
      _validateTargetUrl: async () => {
        throw new SsrfValidationError("DNS_RESOLUTION_FAILED", "Failed to resolve hostname.");
      },
    });
    await dnsHandler(makeMainRoute("https://nonexistent.invalid/"));
    assert.equal(aborted, 1);
    assert.equal(dnsHandler.getBlockReason(fakePage), "dns_failed");
    assert.equal(dnsHandler.getStats().blockedSsrf, 0);

    // 2. Blocked private IP and blocked hostname -> ssrf_blocked, increments blockedSsrf
    const ssrfHandler = createScanRouteHandler({
      allowPrivateNetwork: false,
      maxRequests: 20,
    });
    await ssrfHandler(makeMainRoute("http://127.0.0.1:9999/private"));
    assert.equal(aborted, 2);
    assert.equal(ssrfHandler.getBlockReason(fakePage), "ssrf_blocked");
    assert.equal(ssrfHandler.getStats().blockedSsrf, 1);

    ssrfHandler.clearBlockReason(fakePage);
    await ssrfHandler(makeMainRoute("http://localhost/admin"));
    assert.equal(aborted, 3);
    assert.equal(ssrfHandler.getBlockReason(fakePage), "ssrf_blocked");
    assert.equal(ssrfHandler.getStats().blockedSsrf, 2);

    // 3. Unexpected non-SSRF validation error -> fails closed as navigation_failed, no blockedSsrf
    const unexpectedHandler = createScanRouteHandler({
      allowPrivateNetwork: false,
      maxRequests: 20,
      _validateTargetUrl: async () => {
        throw new Error("Unexpected validator runtime failure");
      },
    });
    await unexpectedHandler(makeMainRoute("https://example.com/"));
    assert.equal(aborted, 4);
    assert.equal(unexpectedHandler.getBlockReason(fakePage), "navigation_failed");
    assert.equal(unexpectedHandler.getStats().blockedSsrf, 0);
  });

  it("enforces total request budget before DNS/SSRF validation and counts every HTTP/HTTPS request once", async () => {
    const fakePage = {} as Page;
    let validatorCalls = 0;
    let continued = 0;
    let aborted = 0;

    const makeSubRoute = (url: string, redirectedFrom: unknown = null) =>
      ({
        request: () => ({
          url: () => url,
          isNavigationRequest: () => false,
          redirectedFrom: () => redirectedFrom,
          frame: () => ({ parentFrame: () => null, page: () => fakePage }),
        }),
        abort: async () => {
          aborted += 1;
        },
        continue: async () => {
          continued += 1;
        },
      }) as unknown as Route;

    const handler = createScanRouteHandler({
      allowPrivateNetwork: false,
      maxRequests: 10,
      maxTotalRequests: 4,
      _validateTargetUrl: async (url) => {
        validatorCalls += 1;
        if (url.includes("ssrf")) {
          throw new SsrfValidationError("BLOCKED_IP", "Blocked private IP");
        }
        if (url.includes("dns")) {
          throw new SsrfValidationError("DNS_RESOLUTION_FAILED", "DNS failed");
        }
        return { normalizedUrl: url, hostname: "example.com", resolvedAddresses: ["93.184.216.34"] };
      },
    });

    // 1. SSRF-blocked request consumes totalCount
    await handler(makeSubRoute("http://ssrf.example/1"));
    assert.equal(handler.getStats().totalCount, 1);
    assert.equal(handler.getStats().blockedSsrf, 1);
    assert.equal(validatorCalls, 1);

    // 2. DNS-failed request consumes totalCount (without incrementing blockedSsrf)
    await handler(makeSubRoute("http://dns.example/2"));
    assert.equal(handler.getStats().totalCount, 2);
    assert.equal(handler.getStats().blockedSsrf, 1);
    assert.equal(validatorCalls, 2);

    // 3. Redirected public request counts exactly ONCE (history entry not double-counted)
    const prevHop = { url: () => "https://public.example/prev", redirectedFrom: () => null };
    await handler(makeSubRoute("https://public.example/3", prevHop));
    assert.equal(handler.getStats().totalCount, 3);
    assert.equal(handler.getStats().subresourceCount, 1);
    assert.equal(handler.getStats().subresourceRedirectCount, 1);
    assert.equal(validatorCalls, 3);
    assert.equal(continued, 1);

    // 4. Fourth request fills budget
    await handler(makeSubRoute("https://public.example/4"));
    assert.equal(handler.getStats().totalCount, 4);
    assert.equal(continued, 2);
    assert.equal(validatorCalls, 4);

    // 5. Fifth request is aborted BEFORE validator is called
    await handler(makeSubRoute("http://ssrf.example/5"));
    assert.equal(handler.getStats().totalCount, 4);
    assert.equal(handler.getStats().exhaustedTotalRequests, 1);
    assert.equal(handler.getStats().blockedSsrf, 1);
    assert.equal(validatorCalls, 4);
    assert.equal(continued, 2);
    assert.equal(aborted, 3);
  });

  it("handles unavailable and detached Playwright frames safely as unknown without misclassifying as iframes", async () => {
    let aborted = 0;
    let continued = 0;

    const handler = createScanRouteHandler({
      allowPrivateNetwork: true,
      maxRequests: 20,
      maxUnknownFrameRequests: 2,
      maxNonMainDocumentRequests: 5,
    });

    const makeBrokenFrameRoute = (mode: "frame_throws" | "parent_throws", url: string) =>
      ({
        request: () => ({
          url: () => url,
          isNavigationRequest: () => true,
          redirectedFrom: () => null,
          frame: () => {
            if (mode === "frame_throws") {
              throw new Error("Frame detached");
            }
            return {
              page: () => {
                throw new Error("Page detached");
              },
              parentFrame: () => {
                throw new Error("Parent frame unavailable");
              },
            };
          },
        }),
        abort: async () => {
          aborted += 1;
        },
        continue: async () => {
          continued += 1;
        },
      }) as unknown as Route;

    await handler(makeBrokenFrameRoute("frame_throws", `${baseUrl}/page-2`));
    await handler(makeBrokenFrameRoute("parent_throws", `${baseUrl}/page-2`));
    await handler(makeBrokenFrameRoute("frame_throws", `${baseUrl}/page-2`));

    const stats = handler.getStats();
    assert.equal(continued, 2);
    assert.equal(aborted, 1);
    assert.equal(stats.unknownFrameCount, 2);
    assert.equal(stats.exhaustedUnknownFrames, 1);
    assert.equal(stats.nonMainDocumentCount, 0);
    assert.equal(stats.exhaustedNonMainDocuments, 0);
    assert.equal(stats.documentCount, 0);
    assert.equal(handler.getLastBlockReason(), null);
  });

  it("propagates cancellation during audit without misreporting completion", async () => {
    const controller = new AbortController();
    await assert.rejects(
      () =>
        runWebsiteScan({
          url: `${baseUrl}/page-2`,
          config: { maxPages: 1, runLighthouse: false, allowPrivateNetwork: true },
          signal: controller.signal,
          _hooks: {
            runAccessibilityAudit: async () => {
              controller.abort(new Error("USER_CANCELLED"));
              throw new Error("Should be overridden by abort signal");
            },
          },
        }),
      (err: unknown) => err instanceof Error && /USER_CANCELLED/.test(err.message),
    );
  });
});
