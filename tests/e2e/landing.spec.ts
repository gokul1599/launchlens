import { existsSync } from "node:fs";
import { createServer, type Server } from "node:http";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import {
  claimNextScanJob,
  createScanJob,
  deleteScanById,
  getPool,
  saveCompletedScanReport,
} from "@launchlens/database";
import { runWebsiteScan } from "@launchlens/scanner";
import { ScanConfigSchema } from "@launchlens/shared";

const envPath = path.resolve(process.cwd(), ".env.local");
if (existsSync(envPath) && typeof process.loadEnvFile === "function") {
  process.loadEnvFile(envPath);
}

test("landing page renders and blocks SSRF localhost URL submission", async ({ page }) => {
  await page.goto("/", { waitUntil: "networkidle" });

  await expect(
    page.getByRole("heading", { name: /Don't just launch your website/i }),
  ).toBeVisible();

  await expect(page.getByText("Interactive Sample Report")).toBeVisible();

  const urlInput = page.getByLabel("Website URL");
  await urlInput.click();
  await urlInput.fill("http://127.0.0.1:3000");
  if ((await urlInput.inputValue()) !== "http://127.0.0.1:3000") {
    await urlInput.fill("http://127.0.0.1:3000");
  }
  await expect(urlInput).toHaveValue("http://127.0.0.1:3000");
  await page.getByRole("button", { name: /Run Scan/i }).click();

  await expect(page.getByTestId("scan-error")).toContainText(/not allowed/i, {
    timeout: 15000,
  });

  // Accessibility & mobile responsiveness audit on landing page
  const axeDesktop = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  const seriousOrCritical = axeDesktop.violations.filter(
    (v) => v.impact === "critical" || v.impact === "serious",
  );
  expect(seriousOrCritical).toEqual([]);

  await page.setViewportSize({ width: 375, height: 812 });
  const hasHorizontalOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 2,
  );
  expect(hasHorizontalOverflow).toBe(false);
});

test("full report journey: fixture scan -> dashboard -> finding detail -> exports -> delete confirmation -> 403/404", async ({
  page,
  request,
}) => {
  test.setTimeout(60000);
  let server: Server | undefined;
  let jobId = "";
  let accessToken = "";

  try {
    server = createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(
        '<!DOCTYPE html><html><head></head><body><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" /><p>Fixture page</p></body></html>',
      );
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("Failed to bind fixture server");
    const fixtureUrl = `http://127.0.0.1:${addr.port}/`;

    const created = await createScanJob({
      targetUrl: fixtureUrl,
      normalizedUrl: fixtureUrl,
      configuration: ScanConfigSchema.parse({ maxPages: 1 }),
    });
    jobId = created.jobId;
    accessToken = created.accessToken;

    await claimNextScanJob(60000);
    const report = await runWebsiteScan({
      url: fixtureUrl,
      config: { maxPages: 1, runLighthouse: false, allowPrivateNetwork: true },
    });
    await saveCompletedScanReport(jobId, report);

    // 1. Open report dashboard in browser
    await page.goto(`/scans/${jobId}?token=${encodeURIComponent(accessToken)}`, {
      waitUntil: "networkidle",
    });

    const categoryGrid = page.getByLabel("Category scores");
    await expect(page.getByText(fixtureUrl).first()).toBeVisible({ timeout: 15000 });
    await expect(categoryGrid.getByRole("button", { name: /Performance/i })).toBeVisible();
    await expect(categoryGrid.getByRole("button", { name: /Accessibility/i })).toBeVisible();
    await expect(categoryGrid.getByRole("button", { name: /Security/i })).toBeVisible();

    // 2. Inspect finding details, search filter & severity distribution
    await expect(page.getByText("Severity Distribution")).toBeVisible();
    await expect(page.getByText("Observed Evidence")).toBeVisible();
    await expect(page.getByText("How to fix it")).toBeVisible();
    await page.getByLabel("Search findings").fill("a11y-image-alt");
    await expect(page.getByText("Actionable Findings (1)")).toBeVisible();
    await page.getByLabel("Search findings").fill("");

    // 3. Verify unauthorized export is rejected (403)
    const unauthExport = await request.get(`/api/scans/${jobId}/export?format=json`);
    expect(unauthExport.status()).toBe(403);

    // 4. Verify authorized JSON, HTML, and PDF exports
    const jsonExport = await request.get(
      `/api/scans/${jobId}/export?format=json&token=${encodeURIComponent(accessToken)}`,
    );
    expect(jsonExport.status()).toBe(200);
    expect((await jsonExport.json()).normalizedUrl).toBe(fixtureUrl);

    const htmlExport = await request.get(
      `/api/scans/${jobId}/export?format=html&token=${encodeURIComponent(accessToken)}`,
    );
    expect(htmlExport.status()).toBe(200);
    expect(await htmlExport.text()).toContain("LaunchLens Quality Report");

    const pdfExport = await request.get(
      `/api/scans/${jobId}/export?format=pdf&token=${encodeURIComponent(accessToken)}`,
    );
    expect(pdfExport.status()).toBe(200);
    const pdfBuf = await pdfExport.body();
    expect(pdfBuf.subarray(0, 5).toString("ascii")).toBe("%PDF-");

    // 5. Delete report via confirmation dialog
    await page.getByRole("button", { name: /Delete Report/i }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.getByRole("button", { name: /Confirm Delete/i }).click();

    await expect(page.getByRole("heading", { name: /Report deleted/i })).toBeVisible();

    // 6. Verify deleted report access is rejected
    const afterDelete = await request.get(
      `/api/scans/${jobId}?token=${encodeURIComponent(accessToken)}`,
    );
    expect(afterDelete.status()).toBe(403);
  } finally {
    if (jobId) {
      await deleteScanById(jobId).catch(() => undefined);
    }
    await getPool().end().catch(() => undefined);
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
  }
});
