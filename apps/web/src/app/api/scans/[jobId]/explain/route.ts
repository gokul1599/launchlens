import { NextRequest } from "next/server";
import {
  checkAndIncrementRateLimit,
  getFullScanReportByJobId,
  getScanJobStatus,
} from "@launchlens/database";
import { generateExecutiveSummaryWithOptionalAi } from "@launchlens/recommendation-engine";
import { authorizeScanRequest, isValidUuid } from "@/lib/auth";
import { handleExplainRequest } from "@/lib/explain-handler";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ jobId: string }> },
) {
  const { jobId } = await context.params;
  return handleExplainRequest(req, jobId, {
    isValidUuid,
    authorize: (r, id) => authorizeScanRequest(r as NextRequest, id),
    checkRateLimit: checkAndIncrementRateLimit,
    getJobStatus: getScanJobStatus,
    getReport: getFullScanReportByJobId,
    generateSummary: (report) => generateExecutiveSummaryWithOptionalAi(report),
  });
}
