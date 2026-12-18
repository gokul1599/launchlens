import { NextRequest, NextResponse } from "next/server";
import { getFullScanReportByJobId } from "@launchlens/database";
import {
  generateHtmlReport,
  generateJsonReport,
  generatePdfReport,
} from "@launchlens/report-generator";
import { authorizeScanRequest, isValidUuid } from "@/lib/auth";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ jobId: string }> },
) {
  const { jobId } = await context.params;
  if (!isValidUuid(jobId)) {
    return NextResponse.json({ error: "Invalid scan job ID." }, { status: 400 });
  }
  const authorized = await authorizeScanRequest(req, jobId);
  if (!authorized) {
    return NextResponse.json(
      { error: "Invalid or missing scan access token." },
      { status: 403 },
    );
  }

  const report = await getFullScanReportByJobId(jobId);
  if (!report) {
    return NextResponse.json({ error: "Report not ready or not found." }, { status: 404 });
  }

  const format = (req.nextUrl.searchParams.get("format") ?? "json").toLowerCase();
  const baseName = `launchlens-${jobId.slice(0, 8)}`;

  if (format === "html") {
    const html = generateHtmlReport(report);
    return new NextResponse(html, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Disposition": `attachment; filename="${baseName}.html"`,
      },
    });
  }

  if (format === "pdf") {
    const pdfBuffer = await generatePdfReport(report);
    return new NextResponse(new Uint8Array(pdfBuffer), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${baseName}.pdf"`,
      },
    });
  }

  const json = generateJsonReport(report);
  return new NextResponse(json, {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="${baseName}.json"`,
    },
  });
}
