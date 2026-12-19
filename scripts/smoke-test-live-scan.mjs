import assert from "node:assert/strict";
import { ScanReportSchema } from "@launchlens/shared";

const DEFAULT_BASE_URL = "http://127.0.0.1:3000";
const DEFAULT_TARGET_URL = "https://launchlens-dwq6f6eng-projects-b057.vercel.app/";
const OVERALL_TIMEOUT_MS = 300_000;
const POLL_INTERVAL_MS = 2_000;

const EXPECTED_CATEGORIES = [
  "performance",
  "accessibility",
  "seo",
  "links",
  "mobile",
  "security",
];

function parseArgs(argv) {
  let baseUrl = DEFAULT_BASE_URL;
  let targetUrl = DEFAULT_TARGET_URL;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--base-url" && argv[i + 1]) {
      baseUrl = argv[++i];
    } else if (argv[i] === "--target-url" && argv[i + 1]) {
      targetUrl = argv[++i];
    }
  }
  return { baseUrl: baseUrl.replace(/\/$/, ""), targetUrl };
}

async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function submitScanWithRetry(baseUrl, targetUrl, deadline) {
  const maxAttempts = 2;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const res = await fetch(`${baseUrl}/api/scans`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: targetUrl, maxPages: 1 }),
      signal: AbortSignal.timeout(Math.min(20_000, Math.max(1_000, deadline - Date.now()))),
    });

    if (res.status === 201) {
      const body = await res.json();
      assert.equal(typeof body.jobId, "string");
      assert.equal(typeof body.accessToken, "string");
      assert.equal(typeof body.reportUrl, "string");
      return body;
    }

    const errText = await res.text().catch(() => "");
    if (attempt < maxAttempts && res.status >= 500 && Date.now() + 3_000 < deadline) {
      await sleep(1_500);
      continue;
    }
    throw new Error(`POST /api/scans failed with HTTP ${res.status}: ${errText}`);
  }
  throw new Error("POST /api/scans exhausted retries.");
}

async function main() {
  const { baseUrl, targetUrl } = parseArgs(process.argv.slice(2));
  const deadline = Date.now() + OVERALL_TIMEOUT_MS;

  // Test A: Application availability
  const homeRes = await fetch(`${baseUrl}/`, {
    signal: AbortSignal.timeout(15_000),
  });
  assert.equal(homeRes.status, 200, `Expected GET / to return 200, got ${homeRes.status}`);
  await homeRes.body?.cancel().catch(() => undefined);

  // Test B: Scan submission (never print accessToken or reportUrl)
  const created = await submitScanWithRetry(baseUrl, targetUrl, deadline);
  const { jobId, accessToken } = created;

  // Test C: Access control
  const unauthRes = await fetch(`${baseUrl}/api/scans/${encodeURIComponent(jobId)}`, {
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(unauthRes.status, 403, `Expected unauthenticated status 403, got ${unauthRes.status}`);
  await unauthRes.body?.cancel().catch(() => undefined);

  const wrongTokenRes = await fetch(
    `${baseUrl}/api/scans/${encodeURIComponent(jobId)}?token=invalid-wrong-token`,
    { signal: AbortSignal.timeout(10_000) },
  );
  assert.equal(
    wrongTokenRes.status,
    403,
    `Expected wrong-token status 403, got ${wrongTokenRes.status}`,
  );
  await wrongTokenRes.body?.cancel().catch(() => undefined);

  const authRes = await fetch(
    `${baseUrl}/api/scans/${encodeURIComponent(jobId)}?token=${encodeURIComponent(accessToken)}`,
    { signal: AbortSignal.timeout(10_000) },
  );
  assert.equal(authRes.status, 200, `Expected authenticated status 200, got ${authRes.status}`);
  await authRes.body?.cancel().catch(() => undefined);

  // Test D: Complete scan lifecycle
  const observedStates = [];
  let terminalPayload = null;

  while (Date.now() < deadline) {
    const pollRes = await fetch(
      `${baseUrl}/api/scans/${encodeURIComponent(jobId)}?token=${encodeURIComponent(accessToken)}`,
      { cache: "no-store", signal: AbortSignal.timeout(15_000) },
    );
    assert.equal(pollRes.status, 200, `Poll failed with HTTP ${pollRes.status}`);
    const payload = await pollRes.json();
    const { status, progressStage, progressMessage } = payload.job;

    const last = observedStates[observedStates.length - 1];
    if (!last || last.status !== status || last.progressStage !== progressStage) {
      observedStates.push({ status, progressStage, progressMessage });
    }

    if (["completed", "failed", "cancelled", "expired"].includes(status)) {
      terminalPayload = payload;
      break;
    }

    await sleep(POLL_INTERVAL_MS);
  }

  assert.ok(terminalPayload, "Timed out waiting for scan to reach a terminal state.");
  assert.equal(
    terminalPayload.job.status,
    "completed",
    `Expected terminal status 'completed', got '${terminalPayload.job.status}' (${terminalPayload.job.errorCode ?? "no code"}: ${terminalPayload.job.errorMessage ?? "no message"})`,
  );

  // Test E: Report validation
  const report = terminalPayload.report;
  assert.ok(report, "Expected report on completed job.");
  const schemaCheck = ScanReportSchema.safeParse(report);
  assert.equal(
    schemaCheck.success,
    true,
    `Report failed ScanReportSchema: ${schemaCheck.success ? "" : schemaCheck.error.issues[0]?.message}`,
  );
  assert.ok(report.id, "Report ID missing.");
  assert.equal(report.targetUrl, targetUrl);
  assert.ok(report.pages.length >= 1, "Expected at least 1 scanned page.");
  assert.ok(report.summary, "Expected report summary.");
  assert.ok(report.metadata?.measurementDisclaimer, "Expected measurement disclaimer.");

  const categoriesPresent = new Set(report.categoryScores.map((c) => c.category));
  for (const cat of EXPECTED_CATEGORIES) {
    assert.equal(categoriesPresent.has(cat), true, `Missing category ${cat}`);
  }
  for (const cs of report.categoryScores) {
    if (cs.assessed) {
      assert.equal(typeof cs.score, "number");
      assert.ok(cs.score >= 0 && cs.score <= 100);
    } else {
      assert.equal(cs.score, null);
    }
  }

  // Test F: Report page
  const pageRes = await fetch(
    `${baseUrl}/scans/${encodeURIComponent(jobId)}?token=${encodeURIComponent(accessToken)}`,
    { signal: AbortSignal.timeout(15_000) },
  );
  assert.equal(pageRes.status, 200, `Expected report page HTTP 200, got ${pageRes.status}`);
  const pageHtml = await pageRes.text();
  assert.ok(pageHtml.length > 500 && pageHtml.includes("LaunchLens"), "Report page HTML invalid.");

  // Test G: Export endpoints
  const unauthExportRes = await fetch(
    `${baseUrl}/api/scans/${encodeURIComponent(jobId)}/export?format=json`,
    { signal: AbortSignal.timeout(10_000) },
  );
  assert.equal(unauthExportRes.status, 403, `Expected unauthenticated export 403, got ${unauthExportRes.status}`);
  await unauthExportRes.body?.cancel().catch(() => undefined);

  const jsonExportRes = await fetch(
    `${baseUrl}/api/scans/${encodeURIComponent(jobId)}/export?format=json&token=${encodeURIComponent(accessToken)}`,
    { signal: AbortSignal.timeout(15_000) },
  );
  assert.equal(jsonExportRes.status, 200);
  assert.ok(jsonExportRes.headers.get("content-type")?.includes("application/json"));
  const exportedJsonText = await jsonExportRes.text();
  const exportedJson = JSON.parse(exportedJsonText);
  assert.equal(ScanReportSchema.safeParse(exportedJson).success, true);

  const htmlExportRes = await fetch(
    `${baseUrl}/api/scans/${encodeURIComponent(jobId)}/export?format=html&token=${encodeURIComponent(accessToken)}`,
    { signal: AbortSignal.timeout(15_000) },
  );
  assert.equal(htmlExportRes.status, 200);
  assert.ok(htmlExportRes.headers.get("content-type")?.includes("text/html"));
  const exportedHtml = await htmlExportRes.text();
  assert.ok(exportedHtml.includes("LaunchLens") && exportedHtml.includes(report.summary.headline));

  const pdfExportRes = await fetch(
    `${baseUrl}/api/scans/${encodeURIComponent(jobId)}/export?format=pdf&token=${encodeURIComponent(accessToken)}`,
    { signal: AbortSignal.timeout(15_000) },
  );
  assert.equal(pdfExportRes.status, 200);
  assert.ok(pdfExportRes.headers.get("content-type")?.includes("application/pdf"));
  const pdfBuf = Buffer.from(await pdfExportRes.arrayBuffer());
  assert.ok(pdfBuf.byteLength > 100, "PDF export body too small.");
  assert.equal(pdfBuf.subarray(0, 5).toString("ascii"), "%PDF-");

  // Test H: Final persistence check (leave report in DB)
  const finalRes = await fetch(
    `${baseUrl}/api/scans/${encodeURIComponent(jobId)}?token=${encodeURIComponent(accessToken)}`,
    { cache: "no-store", signal: AbortSignal.timeout(15_000) },
  );
  assert.equal(finalRes.status, 200);
  const finalPayload = await finalRes.json();
  assert.equal(finalPayload.job.status, "completed");
  assert.equal(finalPayload.report?.id, report.id);

  console.log(
    JSON.stringify(
      {
        ok: true,
        jobId,
        finalStatus: finalPayload.job.status,
        observedStates,
        pagesScanned: report.summary.pagesScanned,
        overallScore: report.overallScore,
        totalFindings: report.summary.totalFindings,
        categoryScores: report.categoryScores.map((c) => ({
          category: c.category,
          assessed: c.assessed,
          score: c.score,
        })),
        exports: {
          jsonBytes: Buffer.byteLength(exportedJsonText, "utf8"),
          htmlBytes: Buffer.byteLength(exportedHtml, "utf8"),
          pdfBytes: pdfBuf.byteLength,
        },
        accessControl: {
          unauthenticatedStatus: 403,
          wrongTokenStatus: 403,
          authenticatedStatus: 200,
          unauthenticatedExport: 403,
        },
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error("[smoke-test-live-scan] FAILED:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
