import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import {
  runBrokenLinksAudit,
  runSecurityHeadersAudit,
  runSeoAudit,
} from "@launchlens/audit-engines";
import { normalizeIssueToFinding } from "@launchlens/recommendation-engine";
import { FindingSchema } from "@launchlens/shared";

describe("Audit Intelligence 2.2 Batch 1 — Security Set-Cookie Parsing", () => {
  it("passes a single strong cookie and flags a single weak cookie without leaking values", () => {
    const strong = runSecurityHeadersAudit("https://example.com/", {
      "set-cookie": "session=super-secret-value; Secure; HttpOnly; SameSite=Lax",
    });
    assert.equal(
      strong.find((i) => i.ruleId === "sec-weak-cookie-attributes"),
      undefined,
    );

    const weak = runSecurityHeadersAudit("https://example.com/", {
      "set-cookie": "prefs=secret-pref-token; Path=/",
    });
    const issue = weak.find((i) => i.ruleId === "sec-weak-cookie-attributes");
    assert.ok(issue);
    assert.equal(issue.evidence.includes("secret-pref-token"), false);
    assert.equal(issue.evidence.includes('"prefs"'), true);
    assert.equal(issue.evidence.includes("HttpOnly"), true);
    assert.equal(issue.evidence.includes("Secure"), true);
    assert.equal(issue.evidence.includes("SameSite"), true);
  });

  it("prevents a strong cookie from masking a weak cookie in either order", () => {
    const strongFirst = runSecurityHeadersAudit("https://example.com/", {
      "set-cookie":
        "session=secret1; Secure; HttpOnly; SameSite=Lax\npreference=secret2; SameSite=Lax",
    });
    const weakFirst = runSecurityHeadersAudit("https://example.com/", {
      "set-cookie": [
        "preference=secret2; SameSite=Lax",
        "session=secret1; Secure; HttpOnly; SameSite=Lax",
      ],
    });

    for (const res of [strongFirst, weakFirst]) {
      const issue = res.find((i) => i.ruleId === "sec-weak-cookie-attributes");
      assert.ok(issue);
      assert.equal(issue.evidence.includes("secret1"), false);
      assert.equal(issue.evidence.includes("secret2"), false);
      assert.equal(issue.evidence.includes('"preference"'), true);
      assert.equal(issue.evidence.includes('"session"'), false);
      assert.equal(issue.evidence.includes("HttpOnly"), true);
      assert.equal(issue.evidence.includes("Secure"), true);
    }
  });

  it("handles comma-bearing Expires dates, case variations, and malformed cookie headers", () => {
    const res = runSecurityHeadersAudit("https://example.com/", {
      "set-cookie":
        "sid=valA; Expires=Wed, 21 Oct 2026 07:28:00 GMT; httponly; SECURE; samesite=strict, track=valB; expires=Thu, 22 Oct 2026 07:28:00 GMT; Path=/",
    });
    const issue = res.find((i) => i.ruleId === "sec-weak-cookie-attributes");
    assert.ok(issue);
    assert.equal(issue.evidence.includes("valA"), false);
    assert.equal(issue.evidence.includes("valB"), false);
    assert.equal(issue.evidence.includes('"sid"'), false);
    assert.equal(issue.evidence.includes('"track"'), true);

    const malformed = runSecurityHeadersAudit("https://example.com/", {
      "set-cookie": "   ; ; ",
    });
    assert.ok(Array.isArray(malformed));
  });
});

describe("Audit Intelligence 2.2 Batch 1 — SEO Attribute Matching & Heading Evidence", () => {
  it("accepts mixed-case metadata, multi-token rel=canonical, and mixed-case JSON-LD MIME", () => {
    const html = `
      <!doctype html>
      <html lang="en">
        <head>
          <title>Valid Page</title>
          <meta NAME="Description" content="Case-insensitive description" />
          <meta NAME="ROBOTS" content="index,follow" />
          <meta PROPERTY="OG:Title" content="Title" />
          <meta PROPERTY="OG:Description" content="Desc" />
          <meta PROPERTY="OG:Image" content="https://example.com/og.png" />
          <link rel="  ALTERNATE   CANONICAL  " href="https://example.com/page" />
          <script type="Application/LD+JSON; charset=utf-8">{"@context":"https://schema.org","@type":"WebSite"}</script>
        </head>
        <body><h1>Main Heading</h1><h2>Section</h2><h3>Sub</h3><h2>Sibling</h2></body>
      </html>
    `;
    const res = runSeoAudit(html, "https://example.com/page");
    assert.equal(res.issues.find((i) => i.ruleId === "seo-missing-meta-description"), undefined);
    assert.equal(res.issues.find((i) => i.ruleId === "seo-missing-canonical"), undefined);
    assert.equal(res.issues.find((i) => i.ruleId === "seo-missing-opengraph"), undefined);
    assert.equal(res.issues.find((i) => i.ruleId === "seo-missing-structured-data"), undefined);
    assert.equal(res.issues.find((i) => i.ruleId === "seo-invalid-structured-data"), undefined);
    assert.equal(res.issues.find((i) => i.ruleId === "a11y-heading-order"), undefined);
  });

  it("reports exact skipped heading transition without flagging multiple H1s alone", () => {
    const validMultiH1 = runSeoAudit(
      `<html lang="en"><head><title>T</title></head><body><h1>One</h1><h2>A</h2><h1>Two</h1><h2>B</h2></body></html>`,
      "https://example.com/",
    );
    assert.equal(validMultiH1.issues.find((i) => i.ruleId === "a11y-heading-order"), undefined);

    const longSkip = runSeoAudit(
      `<html lang="en"><head><title>T</title></head><body>
        <h1>Start</h1><h2>S1</h2><h3>S2</h3><h4>S3</h4><h2>Back</h2>
        <h4 id="jump-target">Details</h4>
      </body></html>`,
      "https://example.com/",
    );
    const issue = longSkip.issues.find((i) => i.ruleId === "a11y-heading-order");
    assert.ok(issue);
    assert.equal(issue.selector, "h4#jump-target");
    assert.equal(issue.evidence, 'Heading level skipped: h2 ("Back") -> h4 ("Details").');
  });

  it("still detects genuinely missing description, missing canonical, and malformed JSON-LD", () => {
    const html = `
      <html lang="en">
        <head>
          <title>Page</title>
          <link rel="alternate stylesheet" href="/a.css" />
          <script type="APPLICATION/LD+JSON">{ invalid json }</script>
        </head>
        <body><h1>Hello</h1></body>
      </html>
    `;
    const res = runSeoAudit(html, "https://example.com/");
    assert.ok(res.issues.find((i) => i.ruleId === "seo-missing-meta-description"));
    assert.ok(res.issues.find((i) => i.ruleId === "seo-missing-canonical"));
    assert.ok(res.issues.find((i) => i.ruleId === "seo-invalid-structured-data"));
  });
});

describe("Audit Intelligence 2.2 Batch 1 — Accessibility & Blocked Redirect Templates", () => {
  const ruleIds = [
    "a11y-aria-required-children",
    "a11y-aria-required-parent",
    "a11y-target-size",
    "a11y-nested-interactive",
    "a11y-list",
    "a11y-listitem",
    "a11y-label-content-name-mismatch",
    "a11y-link-in-text-block",
    "a11y-aria-valid-attr-value",
    "links-blocked-redirect",
  ];

  it("returns specific schema-valid remediation templates for all 10 rules", () => {
    for (const ruleId of ruleIds) {
      const finding = normalizeIssueToFinding({
        ruleId,
        category: ruleId.startsWith("links-") ? "links" : "accessibility",
        severity: "high",
        affectedUrl: "https://example.com/",
        evidence: "Sample evidence.",
      });
      FindingSchema.parse(finding);
      assert.equal(finding.title.startsWith("Audit finding:"), false);
      assert.equal(
        finding.fixInstructions[0]?.includes("Inspect the affected element or header shown"),
        false,
      );
      assert.ok(finding.fixInstructions.length >= 1);
      assert.ok(finding.verificationSteps.length >= 1);
    }
  });
});

describe("Audit Intelligence 2.2 Batch 1 — Dedicated SSRF-Blocked Redirect Rule", () => {
  it("emits links-blocked-redirect without leaking internal IP when a link redirects to loopback", async () => {
    const server = createServer((req, res) => {
      if (req.url === "/to-loopback") {
        res.writeHead(302, { location: "http://127.0.0.1:9999/secret" });
        res.end();
        return;
      }
      if (req.url === "/loop-a") {
        res.writeHead(302, { location: "/loop-b" });
        res.end();
        return;
      }
      if (req.url === "/loop-b") {
        res.writeHead(302, { location: "/loop-a" });
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("ok");
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    const base = `http://127.0.0.1:${addr.port}`;

    try {
      // allowPrivateNetwork=false blocks 127.0.0.1 immediately with links-blocked-redirect
      const blocked = await runBrokenLinksAudit({
        pageUrl: "https://example.com/",
        links: [`${base}/to-loopback`],
        allowPrivateNetwork: false,
      });
      assert.equal(blocked.length, 1);
      assert.equal(blocked[0]?.ruleId, "links-blocked-redirect");
      assert.equal(blocked[0]?.evidence.includes("127.0.0.1"), false);
      assert.equal(blocked[0]?.evidence.includes("BLOCKED_IP"), true);

      // allowPrivateNetwork=true verifies normal redirect loops remain links-redirect-chain
      const looped = await runBrokenLinksAudit({
        pageUrl: base,
        links: [`${base}/loop-a`],
        allowPrivateNetwork: true,
      });
      assert.equal(looped.length, 1);
      assert.equal(looped[0]?.ruleId, "links-redirect-chain");
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
    }
  });
});
