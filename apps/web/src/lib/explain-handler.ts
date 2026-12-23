import type { ExecutiveSummaryResult } from "@launchlens/recommendation-engine";
import type { ScanJobStatus, ScanReport } from "@launchlens/shared";

export interface ExplainHandlerDeps {
  isValidUuid: (value: string) => boolean;
  authorize: (req: Request, jobId: string) => Promise<boolean>;
  checkRateLimit: (
    identifier: string,
    limitPerHour?: number,
  ) => Promise<{ allowed: boolean; remaining: number }>;
  getJobStatus: (jobId: string) => Promise<{ status: ScanJobStatus } | null>;
  getReport: (jobId: string) => Promise<ScanReport | null>;
  generateSummary: (report: ScanReport) => Promise<ExecutiveSummaryResult>;
}

function getClientIp(req: Request): string {
  return (
    req.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim() ??
    req.headers.get("x-real-ip")?.trim() ??
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "local-client"
  );
}

function jsonResponse(
  body: unknown,
  status: number,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...headers,
    },
  });
}

/**
 * Pure server-side handler for POST /api/scans/[jobId]/explain.
 * Uses standard Web Request/Response so Next.js route exports remain compliant
 * and Node's native test runner can verify auth, rate-limit, and fallback paths directly.
 */
export async function handleExplainRequest(
  req: Request,
  jobId: string,
  deps: ExplainHandlerDeps,
): Promise<Response> {
  if (!deps.isValidUuid(jobId)) {
    return jsonResponse({ error: "Invalid scan job ID." }, 400);
  }

  const authorized = await deps.authorize(req, jobId);
  if (!authorized) {
    return jsonResponse({ error: "Invalid or missing scan access token." }, 403);
  }

  const clientIp = getClientIp(req);
  const rate = await deps.checkRateLimit(`explain:${clientIp}`, 10);
  if (!rate.allowed) {
    return jsonResponse(
      { error: "AI summary rate limit exceeded. Please try again later." },
      429,
    );
  }

  const job = await deps.getJobStatus(jobId);
  if (!job) {
    return jsonResponse({ error: "Scan job not found." }, 404);
  }
  if (job.status !== "completed") {
    return jsonResponse(
      { error: "Executive summary is only available for completed scans." },
      409,
    );
  }

  const report = await deps.getReport(jobId);
  if (!report) {
    return jsonResponse({ error: "Report not found." }, 404);
  }

  try {
    const result = await deps.generateSummary(report);
    return jsonResponse(result, 200, {
      "Cache-Control": "private, no-store",
    });
  } catch {
    return jsonResponse(
      { error: "Unable to generate executive summary right now." },
      500,
      { "Cache-Control": "private, no-store" },
    );
  }
}
