import { NextRequest, NextResponse } from "next/server";
import { cancelScanJob } from "@launchlens/database";
import { authorizeScanRequest, isValidUuid } from "@/lib/auth";

export async function POST(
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

  const cancelled = await cancelScanJob(jobId);
  return NextResponse.json({ cancelled });
}
