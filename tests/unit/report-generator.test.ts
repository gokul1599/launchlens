import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { SCANNER_VERSION, type ScanReport } from "@launchlens/shared";
import {
  generateHtmlReport,
  generateJsonReport,
  generatePdfReport,
} from "@launchlens/report-generator";

const mockReport: ScanReport = {
  id: "rep-1",
  targetUrl: "https://example.com",
  normalizedUrl: "https://example.com/",
  createdAt: "2026-12-18T12:00:00.000Z",
  scannerVersion: SCANNER_VERSION,
  overallScore: 85,
  summary: {
    totalFindings: 1,
    pagesScanned: 1,
    highestPriorityCount: 1,
    findingCounts: { critical: 0, high: 1, medium: 0, low: 0, info: 0 },
    headline: "1 high-priority issue needs attention.",
  },
  categoryScores: [
    {
      category: "accessibility",
      score: 85,
      assessed: true,
      findingCounts: { critical: 0, high: 1, medium: 0, low: 0, info: 0 },
    },
  ],
  pages: [
    {
      url: "https://example.com/",
      title: "Example",
      statusCode: 200,
      loadTimeMs: 300,
      performanceMetrics: null,
    },
  ],
  findings: [
    {
      id: "f-1",
      ruleId: "a11y-image-alt",
      category: "accessibility",
      severity: "high",
      title: "Images missing alt",
      explanation: "Missing alt attribute",
      affectedUrl: "https://example.com/",
      evidence: '<img src="/x.png"><script>alert(1)</script>',
      visitorImpact: "Screen reader users miss image context.",
      technicalImpact: "Fails WCAG 1.1.1.",
      fixInstructions: ["Add alt attribute."],
      codeExample: '<img src="/x.png" alt="Example" />',
      verificationSteps: ["Re-scan page."],
      confidence: "high",
      manualReviewRequired: false,
    },
  ],
  unassessedChecks: [],
  metadata: {
    durationMs: 1200,
    aiUsed: false,
    measurementDisclaimer: "Lab disclaimer",
  },
};

describe("Report Generator", () => {
  it("generates valid JSON report", () => {
    const json = generateJsonReport(mockReport);
    const parsed = JSON.parse(json) as ScanReport;
    assert.equal(parsed.overallScore, 85);
    assert.equal(parsed.findings.length, 1);
  });

  it("escapes untrusted HTML evidence in HTML reports", () => {
    const html = generateHtmlReport(mockReport);
    assert.equal(html.includes("<script>alert(1)</script>"), false);
    assert.equal(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"), true);
  });

  it("generates a valid PDF buffer with registered Helvetica and Helvetica-Bold fonts", async () => {
    const pdf = await generatePdfReport(mockReport);
    assert.equal(pdf.subarray(0, 5).toString("ascii"), "%PDF-");
    assert.ok(pdf.length > 500);
    const pdfText = pdf.toString("latin1");
    assert.match(pdfText, /\/BaseFont\s*\/Helvetica\b/);
    assert.match(pdfText, /\/BaseFont\s*\/Helvetica-Bold\b/);
  });
});
