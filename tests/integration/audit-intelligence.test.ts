import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { chromium, type Browser } from "playwright";
import {
  runAccessibilityAuditDetailed,
  runMobileAudit,
} from "@launchlens/audit-engines";
import { observeDomStability, runWebsiteScan } from "@launchlens/scanner";

let hostServer: Server;
let thirdPartyServer: Server;
let hostBaseUrl: string;
let thirdPartyBaseUrl: string;
let browser: Browser;

before(async () => {
  thirdPartyServer = createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!DOCTYPE html><html lang="en"><head><title>Third Party</title></head>
<body><button id="tp-unlabelled-btn"></button></body></html>`);
  });

  hostServer = createServer((req, res) => {
    const reqUrl = req.url ?? "/";

    if (reqUrl === "/same-origin-frame") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!DOCTYPE html><html lang="en"><head><title>Same Origin</title></head>
<body><button id="same-origin-unlabelled"></button></body></html>`);
      return;
    }

    if (reqUrl === "/host-with-cross-origin") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!DOCTYPE html><html lang="en"><head><title>Host Page</title></head>
<body><main><h1>Host</h1><iframe title="External player" src="${thirdPartyBaseUrl}/embed"></iframe></main></body></html>`);
      return;
    }

    if (reqUrl === "/host-with-both") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!DOCTYPE html><html lang="en"><head><title>Host Both</title></head>
<body><main><h1>Host</h1><button id="host-unlabelled"></button><iframe title="External player" src="${thirdPartyBaseUrl}/embed"></iframe></main></body></html>`);
      return;
    }

    if (reqUrl === "/host-with-same-origin") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!DOCTYPE html><html lang="en"><head><title>Host Same</title></head>
<body><main><h1>Host</h1><iframe title="Internal widget" src="/same-origin-frame"></iframe></main></body></html>`);
      return;
    }

    if (reqUrl === "/sr-only-page") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!DOCTYPE html><html lang="en"><head><title>SR Only</title><meta name="viewport" content="width=device-width, initial-scale=1" />
<style>
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }
</style></head>
<body><main><h1>Accessible Heading</h1><div class="sr-only">Screen reader only text that is intentionally wide</div></main></body></html>`);
      return;
    }

    if (reqUrl === "/clipped-page") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!DOCTYPE html><html lang="en"><head><title>Clipped</title><meta name="viewport" content="width=device-width, initial-scale=1" /></head>
<body><main><div id="clipped-box" style="width:120px;overflow-x:hidden;white-space:nowrap;">This is a genuinely clipped container whose inner content overflows horizontally</div></main></body></html>`);
      return;
    }

    if (reqUrl === "/overflow-page") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!DOCTYPE html><html lang="en"><head><title>Overflow</title><meta name="viewport" content="width=device-width, initial-scale=1" /></head>
<body><main><div style="width:900px;height:40px;background:#ccc;">Wide</div></main></body></html>`);
      return;
    }

    if (reqUrl === "/genuinely-missing-elements") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!DOCTYPE html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1" /></head>
<body><main><p>This fully loaded page genuinely has no title, H1, canonical, or description.</p></main></body></html>`);
      return;
    }

    if (reqUrl === "/delayed-title") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!DOCTYPE html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1" /></head>
<body><main><h1>Loading...</h1></main>
<script>
window.__triggerDelayedTitle = () => {
  setTimeout(() => { document.title = "Hydrated Title"; }, 60);
};
</script></body></html>`);
      return;
    }

    if (reqUrl === "/constantly-mutating") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!DOCTYPE html><html lang="en"><head><title>Live Ticker</title><meta name="viewport" content="width=device-width, initial-scale=1" /></head>
<body><main><h1>Ticker</h1><div id="tick">0</div></main>
<script>let n=0; setInterval(() => { n += 1; const el = document.createElement("span"); el.textContent = "tick-" + n; document.getElementById("tick").appendChild(el); }, 40);</script></body></html>`);
      return;
    }

    if (reqUrl === "/same-length-mutation") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!DOCTYPE html><html lang="en"><head>
<title>Product</title>
<meta name="description" content="Desc one" />
<link rel="canonical" href="https://example.com/old" />
</head><body><main><h1>Old</h1><p id="price">Price: $10</p></main>
<script>setTimeout(() => {
  document.getElementById("price").textContent = "Price: $20";
  document.querySelector("h1").textContent = "New";
  document.querySelector('link[rel="canonical"]').setAttribute("href", "https://example.com/new");
  document.querySelector('meta[name="description"]').setAttribute("content", "Desc two");
}, 60);</script></body></html>`);
      return;
    }

    if (reqUrl === "/heavy-complete-dom") {
      const imgs = Array.from(
        { length: 25 },
        (_, i) => `<img src="/missing-img-${i}.png" alt="img ${i}" />`,
      ).join("");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!DOCTYPE html><html lang="en"><head><title>Heavy Complete</title><meta name="viewport" content="width=device-width, initial-scale=1" /></head>
<body><main><h1>Complete Heading</h1><p>Core content loaded cleanly.</p>${imgs}</main></body></html>`);
      return;
    }

    res.writeHead(404);
    res.end("Not found");
  });

  await new Promise<void>((resolve) => thirdPartyServer.listen(0, "127.0.0.1", () => resolve()));
  const tpAddr = thirdPartyServer.address();
  if (!tpAddr || typeof tpAddr === "string") throw new Error("Failed to bind thirdPartyServer");
  thirdPartyBaseUrl = `http://127.0.0.1:${tpAddr.port}`;

  await new Promise<void>((resolve) => hostServer.listen(0, "127.0.0.1", () => resolve()));
  const hostAddr = hostServer.address();
  if (!hostAddr || typeof hostAddr === "string") throw new Error("Failed to bind hostServer");
  hostBaseUrl = `http://127.0.0.1:${hostAddr.port}`;

  browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
});

after(async () => {
  await browser?.close().catch(() => undefined);
  await new Promise<void>((resolve) => hostServer.close(() => resolve()));
  await new Promise<void>((resolve) => thirdPartyServer.close(() => resolve()));
});

describe("Audit Intelligence 2.0 — Browser Integration (Frames & Mobile)", () => {
  it("excludes cross-origin third-party iframe violations from host issues while recording observation", async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    try {
      await page.goto(`${hostBaseUrl}/host-with-cross-origin`, { waitUntil: "load" });
      const res = await runAccessibilityAuditDetailed(page, `${hostBaseUrl}/host-with-cross-origin`);
      assert.equal(
        res.issues.some((i) => i.ruleId === "a11y-button-name"),
        false,
      );
      assert.equal(res.thirdPartyObservations.length, 1);
      assert.equal(res.thirdPartyObservations[0]?.origin, thirdPartyBaseUrl);
    } finally {
      await page.close();
      await context.close();
    }
  });

  it("retains host violations while excluding cross-origin iframe internals", async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    try {
      await page.goto(`${hostBaseUrl}/host-with-both`, { waitUntil: "load" });
      const res = await runAccessibilityAuditDetailed(page, `${hostBaseUrl}/host-with-both`);
      assert.ok(res.issues.some((i) => i.ruleId === "a11y-button-name"));
      assert.equal(res.thirdPartyObservations.length, 1);
    } finally {
      await page.close();
      await context.close();
    }
  });

  it("still audits same-origin iframe violations as host-owned issues", async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    try {
      await page.goto(`${hostBaseUrl}/host-with-same-origin`, { waitUntil: "load" });
      const res = await runAccessibilityAuditDetailed(page, `${hostBaseUrl}/host-with-same-origin`);
      assert.ok(res.issues.some((i) => i.ruleId === "a11y-button-name"));
      assert.equal(res.thirdPartyObservations.length, 0);
    } finally {
      await page.close();
      await context.close();
    }
  });

  it("exempts intentional 1px visually-hidden sr-only elements from mobile-clipped-content", async () => {
    const page = await browser.newPage();
    try {
      await page.goto(`${hostBaseUrl}/sr-only-page`, { waitUntil: "load" });
      const issues = await runMobileAudit(page, `${hostBaseUrl}/sr-only-page`);
      assert.equal(
        issues.some((i) => i.ruleId === "mobile-clipped-content"),
        false,
      );
    } finally {
      await page.close();
    }
  });

  it("still detects genuinely clipped containers and horizontal mobile overflow", async () => {
    const page = await browser.newPage();
    try {
      await page.goto(`${hostBaseUrl}/clipped-page`, { waitUntil: "load" });
      const clippedIssues = await runMobileAudit(page, `${hostBaseUrl}/clipped-page`);
      assert.ok(clippedIssues.some((i) => i.ruleId === "mobile-clipped-content"));

      await page.goto(`${hostBaseUrl}/overflow-page`, { waitUntil: "load" });
      const overflowIssues = await runMobileAudit(page, `${hostBaseUrl}/overflow-page`);
      assert.ok(overflowIssues.some((i) => i.ruleId === "mobile-horizontal-overflow"));
    } finally {
      await page.close();
    }
  });

  it("never suppresses genuinely missing title, H1, canonical, or description on a fully loaded stable page", async () => {
    const report = await runWebsiteScan({
      url: `${hostBaseUrl}/genuinely-missing-elements`,
      config: { maxPages: 1, runLighthouse: false, allowPrivateNetwork: true },
    });

    assert.equal(report.pages[0]?.renderCompleteness, "DOM_STABLE");
    assert.ok(report.findings.some((f) => f.ruleId === "seo-missing-title"));
    assert.ok(report.findings.some((f) => f.ruleId === "seo-missing-canonical"));
    assert.ok(report.findings.some((f) => f.ruleId === "seo-missing-meta-description"));
    assert.ok(report.findings.some((f) => f.ruleId === "a11y-heading-order"));
  });

  it("observes DOM stability honestly: delayed title, continuously mutating page, and cancellation", async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    try {
      // 1. Delayed title mutation is detected and waits for consecutive stability
      await page.goto(`${hostBaseUrl}/delayed-title`, { waitUntil: "domcontentloaded" });
      assert.equal(await page.title(), "");
      await page.evaluate(() => {
        (window as unknown as { __triggerDelayedTitle: () => void }).__triggerDelayedTitle();
      });
      const delayed = await observeDomStability(page, undefined, {
        intervalMs: 120,
        maxDurationMs: 1200,
        requiredConsecutiveStable: 2,
      });
      assert.equal(delayed.mutated, true);
      assert.equal(delayed.stable, true);
      assert.equal(delayed.snapshot.title, "Hydrated Title");
      assert.ok(delayed.observations >= 3);

      // 2. Continuously mutating page respects maxDurationMs and returns stable: false
      await page.goto(`${hostBaseUrl}/constantly-mutating`, { waitUntil: "domcontentloaded" });
      const startedAt = Date.now();
      const mutating = await observeDomStability(page, undefined, {
        intervalMs: 100,
        maxDurationMs: 350,
        requiredConsecutiveStable: 2,
      });
      const elapsed = Date.now() - startedAt;
      assert.equal(mutating.stable, false, `mutating=${JSON.stringify(mutating)}`);
      assert.equal(mutating.mutated, true, `mutating=${JSON.stringify(mutating)}`);
      assert.ok(elapsed < 1000, `Expected bounded duration, got ${elapsed}ms`);

      // 3. Cancellation during observation propagates cleanly
      const controller = new AbortController();
      setTimeout(() => controller.abort(new Error("STABILITY_CANCELLED")), 30);
      await assert.rejects(
        () =>
          observeDomStability(page, controller.signal, {
            intervalMs: 250,
            maxDurationMs: 1000,
            requiredConsecutiveStable: 2,
          }),
        (err: unknown) => err instanceof Error && /STABILITY_CANCELLED/.test(err.message),
      );
    } finally {
      await page.close();
      await context.close();
    }
  });

  it("detects same-length body text, H1 text, canonical href, and meta description mutations", async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    try {
      await page.goto(`${hostBaseUrl}/same-length-mutation`, { waitUntil: "domcontentloaded" });
      const res = await observeDomStability(page, undefined, {
        intervalMs: 120,
        maxDurationMs: 800,
        requiredConsecutiveStable: 2,
      });

      assert.equal(res.mutated, true);
      assert.equal(res.stable, true);
      assert.equal(res.snapshot.h1Text, "New");
      assert.equal(res.snapshot.canonicalHref, "https://example.com/new");
      assert.equal(res.snapshot.descriptionContent, "Desc two");
      assert.ok(res.observations >= 3);
    } finally {
      await page.close();
      await context.close();
    }
  });

  it("does not mark a page RENDER_INCOMPLETE solely because optional subresources were exhausted when core DOM is complete", async () => {
    const report = await runWebsiteScan({
      url: `${hostBaseUrl}/heavy-complete-dom`,
      config: {
        maxPages: 1,
        maxRequests: 20,
        runLighthouse: false,
        allowPrivateNetwork: true,
      },
    });

    assert.ok((report.metadata.requestBudget?.exhaustedSubresources ?? 0) > 0);
    assert.notEqual(report.pages[0]?.renderCompleteness, "RENDER_INCOMPLETE");
    assert.ok(report.findings.some((f) => f.ruleId === "seo-missing-meta-description"));
    assert.ok(report.findings.some((f) => f.ruleId === "seo-missing-canonical"));
  });

  it("populates bounded selectors for mobile-clipped-content beyond 60 DOM elements and mobile-horizontal-overflow", async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    try {
      const fillers = Array.from({ length: 75 }, (_, i) => `<div>item ${i}</div>`).join("");
      await page.setContent(`<!doctype html>
        <html lang="en">
          <head><meta name="viewport" content="width=device-width, initial-scale=1" /></head>
          <body>
            ${fillers}
            <section id="deep-clip" style="width: 200px; overflow-x: hidden;">
              <div style="width: 650px;">Wide inner content</div>
            </section>
            <nav class="wide-nav-bar" style="width: 720px; height: 20px;">Wide nav</nav>
          </body>
        </html>`);

      const issues = await runMobileAudit(page, "https://example.com/mobile");
      const clipped = issues.find((i) => i.ruleId === "mobile-clipped-content");
      const overflow = issues.find((i) => i.ruleId === "mobile-horizontal-overflow");

      assert.ok(clipped);
      assert.equal(clipped.selector, "section#deep-clip");
      assert.equal(clipped.evidence.includes("section#deep-clip"), true);
      assert.equal(clipped.evidence.includes("overflow-x: hidden"), true);
      assert.ok(clipped.selector!.length <= 120);

      assert.ok(overflow);
      assert.ok(overflow.selector);
      assert.ok(overflow.selector.length <= 120);
      assert.equal(overflow.evidence.includes("px)"), true);
    } finally {
      await page.close();
      await context.close();
    }
  });
});
