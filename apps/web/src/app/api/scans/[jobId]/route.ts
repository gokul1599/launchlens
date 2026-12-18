import { NextRequest, NextResponse } from "next/server";
import {
  deleteScanById,
  getFullScanReportByJobId,
  getScanJobStatus,
} from "@launchlens/database";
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

  const job = await getScanJobStatus(jobId);
  if (!job) {
    return NextResponse.json({ error: "Scan job not found." }, { status: 404 });
  }

  const report = job.status === "completed" ? await getFullScanReportByJobId(jobId) : null;
  return NextResponse.json({ job, report });
}

export async function DELETE(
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

  const deleted = await deleteScanById(jobId);
  if (!deleted) {
    return NextResponse.json({ error: "Scan job not found." }, { status: 404 });
  }
  return NextResponse.json({ deleted: true });
}
