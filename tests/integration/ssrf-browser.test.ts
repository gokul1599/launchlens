import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { chromium, type Browser } from "playwright";
import { createScanRouteHandler, runWebsiteScan } from "@launchlens/scanner";
import { runBrokenLinksAudit } from "@launchlens/audit-engines";
import { SsrfValidationError, validateSafeTargetUrl } from "@launchlens/shared";

let server: Server;
let baseUrl: string;
let port: number;
let browser: Browser;

let blockedDestinationHits = 0;
let serviceWorkerHits = 0;
let subresourceHits = 0;

async function launchTestBrowser(): Promise<Browser> {
  const args = ["--no-sandbox", "--disable-dev-shm-usage"];
  try {
    return await chromium.launch({ headless: true, args });
  } catch (err) {
    if (process.platform === "win32") {
      for (const channel of ["chrome", "msedge"] as const) {
        try {
          return await chromium.launch({ headless: true, channel, args });
        } catch {
          // Try next installed browser channel
        }
      }
    }
    throw err;
  }
}

before(async () => {
  server = createServer((req, res) => {
    const url = req.url ?? "/";

    if (url === "/secret") {
      blockedDestinationHits += 1;
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("INTERNAL_SECRET");
      return;
    }

    if (url === "/sw.js") {
      serviceWorkerHits += 1;
      res.writeHead(200, { "Content-Type": "application/javascript" });
      res.end("self.addEventListener('fetch', () => {});");
      return;
    }

    if (url.startsWith("/asset-")) {
      subresourceHits += 1;
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("ok");
      return;
    }

    if (url === "/sw-page") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!DOCTYPE html>
<html lang="en">
<head><title>SW Test</title></head>
<body>
  <h1>SW Test</h1>
  <script>
    window.__swBlocked = false;
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => {
        window.__swBlocked = true;
      });
    }
  </script>
</body>
</html>`);
      return;
    }

    if (url === "/many-assets") {
      const imgs = Array.from(
        { length: 25 },
        (_, i) => `<img src="/asset-${i}" alt="a${i}" />`,
      ).join("");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!DOCTYPE html><html lang="en"><head><title>Assets</title></head><body><h1>Many</h1>${imgs}</body></html>`);
      return;
    }

    if (url === "/redir-to-secret") {
      res.writeHead(302, { Location: `http://127.0.0.1:${port}/secret` });
      res.end();
      return;
    }

    if (url === "/redir-to-ipv6") {
      res.writeHead(302, { Location: `http://[::1]:${port}/secret` });
      res.end();
      return;
    }

    if (url === "/popup-tick") {
      setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200, { "Content-Type": "text/plain" });
          res.end("tick");
        }
      }, 200);
      return;
    }

    if (url === "/popup-page") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!DOCTYPE html>
<html lang="en">
<head><title>Popup Open</title></head>
<body>
  <h1>Popup Test</h1>
  <img src="/popup-tick" alt="tick" />
  <script>
    const popup = window.open("about:blank", "_blank");
    const timer = setInterval(() => {
      if (!popup || popup.closed) {
        document.title = "Popup Closed";
        clearInterval(timer);
      }
    }, 15);
  </script>
</body>
</html>`);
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
    throw new Error("Failed to bind SSRF test server");
  }
  port = addr.port;
  baseUrl = `http://127.0.0.1:${port}`;
  browser = await launchTestBrowser();
});

after(async () => {
  await browser?.close().catch(() => undefined);
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("SSRF & Browser Network Isolation Integration", () => {
  it("blocks broken-link requests to private IPv4, IPv6 loopback, and metadata before network connect", async () => {
    blockedDestinationHits = 0;
    const issues = await runBrokenLinksAudit({
      pageUrl: "https://example.com/",
      links: [
        `http://127.0.0.1:${port}/secret`,
        `http://[::1]:${port}/secret`,
        "http://169.254.169.254/latest/meta-data/",
      ],
      allowPrivateNetwork: false,
      timeoutMs: 3000,
    });

    assert.equal(blockedDestinationHits, 0);
    assert.equal(issues.length, 3);
    assert.ok(issues.every((i) => i.ruleId === "links-blocked-redirect"));
  });

  it("blocks service worker registration in scan context", async () => {
    serviceWorkerHits = 0;
    const report = await runWebsiteScan({
      url: `${baseUrl}/sw-page`,
      config: {
        maxPages: 1,
        runLighthouse: false,
        allowPrivateNetwork: true,
      },
    });

    assert.equal(report.summary.pagesScanned, 1);
    assert.equal(serviceWorkerHits, 0);
  });

  it("enforces maxRequests limit across subresources", async () => {
    subresourceHits = 0;
    await runWebsiteScan({
      url: `${baseUrl}/many-assets`,
      config: {
        maxPages: 1,
        maxRequests: 20,
        runLighthouse: false,
        allowPrivateNetwork: true,
      },
    });

    // Subresource budget is dedicated (20) out of 25 images, separate from document navigation
    assert.ok(
      subresourceHits <= 20,
      `Expected <= 20 subresources with maxRequests=20, got ${subresourceHits}`,
    );
  });

  it("blocks direct private requests and validates manual redirect destinations through the SSRF validator", async () => {
    blockedDestinationHits = 0;
    const controller = new AbortController();
    const context = await browser.newContext({
      serviceWorkers: "block",
    });

    try {
      await context.route(
        "**/*",
        createScanRouteHandler({
          allowPrivateNetwork: false,
          maxRequests: 50,
          signal: controller.signal,
        }),
      );

      const page = await context.newPage();

      // 1. Direct navigation to 127.0.0.1 is blocked
      await assert.rejects(() => page.goto(`http://127.0.0.1:${port}/secret`));

      // 2. HTML page via fresh page trying subresource, iframe, popup, and ftp://
      const page2 = await context.newPage();
      await page2.setContent(`
        <img src="http://127.0.0.1:${port}/secret" />
        <img src="http://[::1]:${port}/secret" />
        <img src="http://169.254.169.254/latest/meta-data/" />
        <iframe src="http://127.0.0.1:${port}/secret"></iframe>
        <script>
          fetch("ftp://example.com/file").catch(() => {});
          window.open("http://127.0.0.1:${port}/secret", "_blank");
        </script>
      `);
      await page2.waitForTimeout(300);

      // 3. Real HTTP 302 redirects to private IPv4 and IPv6 loopback are blocked by manual redirect validation before reaching /secret
      for (const redirPath of ["/redir-to-secret", "/redir-to-ipv6"]) {
        const res = await fetch(`${baseUrl}${redirPath}`, { redirect: "manual" });
        await res.body?.cancel().catch(() => undefined);
        assert.equal(res.status, 302);
        const location = res.headers.get("location");
        assert.ok(location);
        const nextUrl = new URL(location, `${baseUrl}${redirPath}`).toString();
        await assert.rejects(
          () => validateSafeTargetUrl(nextUrl, { allowPrivateNetwork: false }),
          SsrfValidationError,
        );
      }

      // 4. Cancellation aborts intercepted routes
      controller.abort(new Error("Cancelled"));
      await assert.rejects(() => page2.goto("https://example.com/"));

      assert.equal(blockedDestinationHits, 0);
    } finally {
      await context.close().catch(() => undefined);
    }
  });

  it("closes unexpected popups during runWebsiteScan", async () => {
    blockedDestinationHits = 0;
    const report = await runWebsiteScan({
      url: `${baseUrl}/popup-page`,
      config: {
        maxPages: 1,
        runLighthouse: false,
        allowPrivateNetwork: true,
      },
    });

    assert.equal(report.summary.pagesScanned, 1);
    assert.equal(report.pages[0]?.title, "Popup Closed");
  });
});
