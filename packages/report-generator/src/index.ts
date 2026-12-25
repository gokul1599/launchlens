import { PDFDocument, registerStdFonts } from "pdfkit";
import Helvetica from "pdfkit/standard-fonts/Helvetica";
import HelveticaBold from "pdfkit/standard-fonts/HelveticaBold";
import type { ScanReport } from "@launchlens/shared";

registerStdFonts(Helvetica, HelveticaBold);

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function generateJsonReport(report: ScanReport): string {
  return JSON.stringify(report, null, 2);
}

export function generateHtmlReport(report: ScanReport): string {
  const isBlockedOrUnavailable =
    report.outcome === "FAILED" ||
    (report.overallScore === null && report.summary.pagesScanned === 0);
  const failedPagesSection =
    report.failedPages && report.failedPages.length > 0
      ? `<section class="failed-pages">
          <h2>Inaccessible / Failed Pages (${report.failedPages.length})</h2>
          <ul>${report.failedPages
            .map(
              (fp) =>
                `<li><strong>${escapeHtml(fp.statusCode !== null ? `HTTP ${fp.statusCode}` : fp.classification)}</strong> — <code>${escapeHtml(fp.url)}</code>: ${escapeHtml(fp.reason)}</li>`,
            )
            .join("")}</ul>
        </section>`
      : "";

  const categoryCards = report.categoryScores
    .map(
      (cat) => `
      <div class="card">
        <div class="label">${escapeHtml(cat.category.toUpperCase())}</div>
        <div class="score">${cat.assessed && cat.score !== null ? `${cat.score}/100` : "Unassessed"}</div>
        <div class="meta">${
          cat.assessed
            ? `${cat.findingCounts.critical} critical · ${cat.findingCounts.high} high · ${cat.findingCounts.medium} medium`
            : escapeHtml(cat.reason ?? "Not assessed")
        }</div>
      </div>`,
    )
    .join("");

  const findingItems =
    isBlockedOrUnavailable
      ? `<p class="empty">Website quality findings are unavailable because the target could not be accessed for auditing.</p>`
      : report.findings.length === 0
        ? `<p class="empty">No actionable issues were detected across assessed checks.</p>`
        : report.findings
          .map(
            (f) => `
      <article class="finding">
        <div class="finding-header">
          <span class="badge sev-${escapeHtml(f.severity)}">${escapeHtml(f.severity.toUpperCase())}</span>
          <span class="cat">${escapeHtml(f.category.toUpperCase())}</span>
          <span class="rule">${escapeHtml(f.ruleId)}</span>
          ${f.scope === "site_wide" ? `<span class="cat">Site-wide template issue</span>` : ""}
          ${f.duplicatePenaltySuppressed ? `<span class="cat">Score penalty deduplicated</span>` : ""}
        </div>
        <h3>${escapeHtml(f.title)}</h3>
        <p>${escapeHtml(f.explanation)}</p>
        <dl>
          <dt>${(f.affectedPageCount ?? 1) > 1 ? `Affected URLs (${f.affectedPageCount} pages)` : "Affected URL"}</dt>
          <dd>${
            f.affectedUrls && f.affectedUrls.length > 1
              ? f.affectedUrls.map((u) => escapeHtml(u)).join("<br />")
              : escapeHtml(f.affectedUrl)
          }</dd>
          ${f.occurrenceCount !== undefined ? `<dt>Occurrences</dt><dd>${escapeHtml(String(f.occurrenceCount))}</dd>` : ""}
          ${f.thirdPartyOrigin ? `<dt>Third-Party Origin</dt><dd>${escapeHtml(f.thirdPartyOrigin)}</dd>` : ""}
          ${f.fingerprint ? `<dt>Fingerprint</dt><dd><code>${escapeHtml(f.fingerprint)}</code></dd>` : ""}
          <dt>Evidence</dt><dd><code>${escapeHtml(f.evidence)}</code></dd>
          <dt>Visitor Impact</dt><dd>${escapeHtml(f.visitorImpact)}</dd>
          <dt>Technical Impact</dt><dd>${escapeHtml(f.technicalImpact)}</dd>
        </dl>
        <div class="fix">
          <strong>How to fix:</strong>
          <ol>${f.fixInstructions.map((s) => `<li>${escapeHtml(s)}</li>`).join("")}</ol>
          ${f.codeExample ? `<pre><code>${escapeHtml(f.codeExample)}</code></pre>` : ""}
          <strong>How to verify:</strong>
          <ul>${f.verificationSteps.map((s) => `<li>${escapeHtml(s)}</li>`).join("")}</ul>
        </div>
      </article>`,
          )
          .join("");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>LaunchLens Report — ${escapeHtml(report.normalizedUrl)}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; color: #0f172a; background: #f8fafc; margin: 0; padding: 32px; line-height: 1.5; }
    .container { max-width: 960px; margin: 0 auto; }
    header { background: #0f172a; color: #f8fafc; padding: 24px 28px; border-radius: 12px; margin-bottom: 24px; }
    header h1 { margin: 0 0 6px; font-size: 22px; }
    header p { margin: 0; color: #cbd5e1; font-size: 14px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; margin-bottom: 24px; }
    .card { background: #fff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 14px; }
    .card .label { font-size: 11px; font-weight: 700; color: #475569; letter-spacing: 0.05em; }
    .card .score { font-size: 24px; font-weight: 700; margin: 4px 0; }
    .card .meta { font-size: 12px; color: #64748b; }
    .finding { background: #fff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 18px; margin-bottom: 14px; }
    .finding-header { display: flex; gap: 8px; align-items: center; margin-bottom: 8px; font-size: 12px; }
    .badge { padding: 2px 8px; border-radius: 999px; font-weight: 700; color: #fff; }
    .sev-critical { background: #b91c1c; }
    .sev-high { background: #c2410c; }
    .sev-medium { background: #b45309; }
    .sev-low { background: #0369a1; }
    .sev-info { background: #475569; }
    .cat { font-weight: 600; color: #334155; }
    .rule { color: #64748b; font-family: monospace; }
    dl { display: grid; grid-template-columns: 140px 1fr; gap: 6px 12px; font-size: 13px; }
    dt { font-weight: 600; color: #475569; }
    dd { margin: 0; word-break: break-word; }
    pre { background: #0f172a; color: #e2e8f0; padding: 12px; border-radius: 8px; overflow-x: auto; font-size: 12px; }
    .disclaimer { font-size: 12px; color: #475569; margin-top: 24px; }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <h1>LaunchLens Quality Report</h1>
      <p>${escapeHtml(report.normalizedUrl)} · Scanned ${escapeHtml(report.createdAt)} · Overall Score: ${
        report.overallScore !== null ? `${report.overallScore}/100` : "Unassessed"
      }</p>
    </header>
    <p><strong>Summary:</strong> ${escapeHtml(report.summary.headline)}</p>
    ${isBlockedOrUnavailable ? `<div class="finding" style="border-color:#fecaca;background:#fef2f2;color:#7f1d1d;"><strong>Audit Could Not Complete:</strong> The target website could not be audited. Scores and findings from error documents are intentionally excluded.</div>` : ""}
    ${failedPagesSection}
    <div class="grid">${categoryCards}</div>
    <h2>Findings (${report.findings.length})</h2>
    ${findingItems}
    <p class="disclaimer">${escapeHtml(report.metadata.measurementDisclaimer)}</p>
  </div>
</body>
</html>`;
}

export async function generatePdfReport(report: ScanReport): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 48, size: "A4" });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    doc.fontSize(20).font("Helvetica-Bold").text("LaunchLens Website Quality Report");
    doc.moveDown(0.3);
    doc
      .fontSize(10)
      .font("Helvetica")
      .fillColor("#475569")
      .text(`URL: ${report.normalizedUrl}`)
      .text(`Scanned: ${report.createdAt} | Scanner v${report.scannerVersion}`)
      .text(
        `Overall Score: ${report.overallScore !== null ? `${report.overallScore}/100` : "Unassessed"} | Pages Scanned: ${report.summary.pagesScanned}`,
      );

    doc.moveDown(0.8);
    doc.fillColor("#0f172a").fontSize(12).font("Helvetica-Bold").text("Executive Summary");
    doc.fontSize(10).font("Helvetica").text(report.summary.headline);

    const isBlockedOrUnavailable =
      report.outcome === "FAILED" ||
      (report.overallScore === null && report.summary.pagesScanned === 0);

    if (report.failedPages && report.failedPages.length > 0) {
      doc.moveDown(0.6);
      doc
        .fontSize(11)
        .font("Helvetica-Bold")
        .fillColor("#991b1b")
        .text(`Inaccessible / Failed Pages (${report.failedPages.length})`);
      doc.fillColor("#0f172a").fontSize(9).font("Helvetica");
      for (const fp of report.failedPages.slice(0, 20)) {
        const statusText = fp.statusCode !== null ? `HTTP ${fp.statusCode}` : fp.classification;
        doc.text(`• [${statusText}] ${fp.url} — ${fp.reason}`);
      }
    }

    doc.moveDown(0.8);
    doc.fillColor("#0f172a").fontSize(12).font("Helvetica-Bold").text("Category Scores");
    for (const cat of report.categoryScores) {
      const scoreLabel =
        cat.assessed && cat.score !== null ? `${cat.score}/100` : `Unassessed (${cat.reason ?? ""})`;
      doc
        .fontSize(10)
        .font("Helvetica")
        .text(
          `• ${cat.category.toUpperCase()}: ${scoreLabel} (Critical: ${cat.findingCounts.critical}, High: ${cat.findingCounts.high}, Medium: ${cat.findingCounts.medium}, Low: ${cat.findingCounts.low})`,
        );
    }

    doc.moveDown(0.8);
    doc.fontSize(12).font("Helvetica-Bold").text(`Actionable Findings (${report.findings.length})`);
    if (isBlockedOrUnavailable) {
      doc
        .fontSize(10)
        .font("Helvetica")
        .text("Website quality findings are unavailable because the target could not be accessed for auditing.");
    } else if (report.findings.length === 0) {
      doc.fontSize(10).font("Helvetica").text("No actionable issues detected.");
    } else {
      for (const f of report.findings.slice(0, 40)) {
        doc.moveDown(0.5);
        doc
          .fontSize(10)
          .font("Helvetica-Bold")
          .text(`[${f.severity.toUpperCase()}] ${f.title} (${f.ruleId})`);
        doc
          .fontSize(9)
          .font("Helvetica")
          .text(`URL: ${f.affectedUrl}`)
          .text(`Evidence: ${f.evidence}`)
          .text(`Fix: ${f.fixInstructions.join(" ")}`)
          .text(`Verify: ${f.verificationSteps.join(" ")}`);
      }
    }

    doc.moveDown(1);
    doc.fontSize(8).fillColor("#64748b").text(report.metadata.measurementDisclaimer);
    doc.end();
  });
}
