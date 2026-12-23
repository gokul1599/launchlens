import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { runSeoAudit } from "@launchlens/audit-engines";

describe("SEO Audit Engine (parse5)", () => {
  it("passes a healthy page with zero SEO issues", () => {
    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>LaunchLens Healthy Page</title>
  <meta name="description" content="Complete metadata description." />
  <link rel="canonical" href="https://example.com/healthy" />
  <meta property="og:title" content="LaunchLens" />
  <meta property="og:description" content="OG description" />
  <meta property="og:image" content="https://example.com/og.png" />
  <script type="application/ld+json">{"@context":"https://schema.org","@type":"WebSite"}</script>
</head>
<body>
  <h1>Main Title</h1>
  <h2>Section</h2>
  <img src="/a.png" alt="Diagram" />
  <img src="/decorative.png" alt="" />
  <a href="/about">About</a>
</body>
</html>`;

    const res = runSeoAudit(html, "https://example.com/healthy");
    assert.equal(res.title, "LaunchLens Healthy Page");
    assert.deepEqual(res.issues, []);
    assert.deepEqual(res.internalLinks, ["https://example.com/about"]);
    assert.deepEqual(res.allLinks, ["https://example.com/about"]);
  });

  it("reports missing title, description, canonical, Open Graph, and html lang", () => {
    const html = `<!DOCTYPE html>
<html>
<head></head>
<body><h1>Heading</h1><script type="application/ld+json">{}</script></body>
</html>`;

    const res = runSeoAudit(html, "https://example.com/");
    const byRule = new Map(res.issues.map((i) => [i.ruleId, i]));

    assert.equal(res.title, null);
    assert.equal(byRule.get("seo-missing-title")?.severity, "high");
    assert.equal(byRule.get("seo-missing-meta-description")?.severity, "medium");
    assert.equal(byRule.get("seo-missing-canonical")?.severity, "low");
    assert.equal(byRule.get("seo-missing-opengraph")?.severity, "low");
    assert.equal(byRule.get("a11y-html-lang")?.severity, "medium");
  });

  it("detects robots noindex directive with manualReviewRequired", () => {
    const html = `<html lang="en"><head>
      <title>Blocked</title>
      <meta name="description" content="Desc" />
      <link rel="canonical" href="https://example.com/" />
      <meta name="robots" content="NOINDEX, nofollow" />
      <meta property="og:title" content="T" />
      <meta property="og:description" content="D" />
      <meta property="og:image" content="I" />
      <script type="application/ld+json">{}</script>
    </head><body><h1>H1</h1></body></html>`;

    const res = runSeoAudit(html, "https://example.com/");
    const robotsIssue = res.issues.find((i) => i.ruleId === "seo-robots-noindex");
    assert.ok(robotsIssue);
    assert.equal(robotsIssue.severity, "info");
    assert.equal(robotsIssue.manualReviewRequired, true);
    assert.equal(robotsIssue.evidence, '<meta name="robots" content="noindex, nofollow">');
  });

  it("handles valid, missing, and invalid JSON-LD structured data", () => {
    const html = `<html lang="en"><head>
      <title>JSON-LD</title>
      <meta name="description" content="D" />
      <link rel="canonical" href="https://example.com/" />
      <meta property="og:title" content="T" />
      <meta property="og:description" content="D" />
      <meta property="og:image" content="I" />
      <script type="application/ld+json">{"@type":"WebPage"}</script>
      <script type="application/ld+json">{ bad json }</script>
    </head><body><h1>H1</h1></body></html>`;

    const res = runSeoAudit(html, "https://example.com/");
    const invalid = res.issues.find((i) => i.ruleId === "seo-invalid-structured-data");
    assert.ok(invalid);
    assert.equal(invalid.severity, "medium");
    assert.equal(invalid.evidence, "JSON-LD script #2 contains invalid JSON.");
    assert.equal(
      res.issues.some((i) => i.ruleId === "seo-missing-structured-data"),
      false,
    );
  });

  it("distinguishes missing alt from empty alt=''", () => {
    const html = `<html lang="en"><head>
      <title>Images</title>
      <meta name="description" content="D" />
      <link rel="canonical" href="https://example.com/" />
      <meta property="og:title" content="T" />
      <meta property="og:description" content="D" />
      <meta property="og:image" content="I" />
      <script type="application/ld+json">{}</script>
    </head><body>
      <h1>H1</h1>
      <img src="/1.png" alt="" />
      <img src="/2.png" />
    </body></html>`;

    const res = runSeoAudit(html, "https://example.com/");
    const altIssue = res.issues.find((i) => i.ruleId === "seo-missing-image-alt");
    assert.ok(altIssue);
    assert.equal(altIssue.evidence, "1 <img> element(s) are missing an alt attribute.");
  });

  it("detects missing h1 and skipped heading levels", () => {
    const noH1 = `<html lang="en"><head><title>T</title></head><body><h2>Sub</h2></body></html>`;
    const noH1Res = runSeoAudit(noH1, "https://example.com/");
    assert.equal(
      noH1Res.issues.find((i) => i.ruleId === "a11y-heading-order")?.evidence,
      "No <h1> heading found on the page.",
    );

    const skipped = `<html lang="en"><head><title>T</title></head><body><h1>One</h1><h3>Three</h3></body></html>`;
    const skippedRes = runSeoAudit(skipped, "https://example.com/");
    assert.equal(
      skippedRes.issues.find((i) => i.ruleId === "a11y-heading-order")?.evidence,
      'Heading level skipped: h1 ("One") -> h3 ("Three").',
    );
  });

  it("resolves, deduplicates, and filters internal/external links and ignored schemes", () => {
    const html = `<html lang="en"><head><title>Links</title></head><body><h1>H1</h1>
      <a href="#section">Hash</a>
      <a href="mailto:test@example.com">Mail</a>
      <a href="tel:+1234567890">Tel</a>
      <a href="javascript:void(0)">JS</a>
      <a href="/docs#top">Docs 1</a>
      <a href="https://example.com/docs#bottom">Docs 2</a>
      <a href="https://external.org/page#intro">External</a>
    </body></html>`;

    const res = runSeoAudit(html, "https://example.com/start");
    assert.deepEqual(res.internalLinks, ["https://example.com/docs"]);
    assert.deepEqual(res.allLinks, [
      "https://example.com/docs",
      "https://external.org/page",
    ]);
  });

  it("parses malformed HTML and preserves first-match metadata semantics", () => {
    const html = `<html lang="en">
      <head>
        <title>First Title</title>
        <title>Second Title</title>
        <meta name="description" content="First description" />
        <meta name="description" content="" />
        <link rel="canonical" href="https://example.com/first" />
        <link rel="canonical" href="" />
      </head>
      <body><div><p>Unclosed<h1>Heading`;

    const res = runSeoAudit(html, "https://example.com/");
    assert.equal(res.title, "First Title");
    assert.equal(
      res.issues.some((i) => i.ruleId === "seo-missing-meta-description"),
      false,
    );
    assert.equal(
      res.issues.some((i) => i.ruleId === "seo-missing-canonical"),
      false,
    );
  });
});
