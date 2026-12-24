import { after, NextRequest, NextResponse } from "next/server";
import {
  ScanConfigSchema,
  SsrfValidationError,
  SubmitScanRequestSchema,
  validateSafeTargetUrl,
} from "@launchlens/shared";
import { checkAndIncrementRateLimit, createScanJob } from "@launchlens/database";
import { executeScanInSandbox, isSandboxExecutionEnabled } from "@/lib/sandbox-runner";
import { captureServerException } from "@/lib/observability";

export const maxDuration = 300;

export async function POST(req: NextRequest) {
  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON request body." }, { status: 400 });
  }

  const parsed = SubmitScanRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid scan request." },
      { status: 400 },
    );
  }

  const clientIp =
    req.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim() ??
    req.headers.get("x-real-ip")?.trim() ??
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "local-client";

  try {
    const validated = await validateSafeTargetUrl(parsed.data.url, {
      allowPrivateNetwork: false,
    });

    const rate = await checkAndIncrementRateLimit(clientIp, 20);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Rate limit exceeded. Please try again later." },
        { status: 429 },
      );
    }

    const config = ScanConfigSchema.parse({
      maxPages: parsed.data.maxPages ?? 5,
      timeoutMs: 45000,
      maxRequests: 150,
      runLighthouse: true,
      allowPrivateNetwork: false,
    });

    const created = await createScanJob({
      targetUrl: parsed.data.url,
      normalizedUrl: validated.normalizedUrl,
      configuration: config,
    });

    if (isSandboxExecutionEnabled()) {
      after(async () => {
        try {
          await executeScanInSandbox(created.jobId);
        } catch (bgErr) {
          console.error("[POST /api/scans] Sandbox execution trigger failed:", bgErr);
          void captureServerException(bgErr, {
            tags: { area: "sandbox_trigger", jobId: created.jobId },
          });
        }
      });
    }

    return NextResponse.json(
      {
        jobId: created.jobId,
        accessToken: created.accessToken,
        expiresAt: created.expiresAt.toISOString(),
        reportUrl: `/scans/${created.jobId}?token=${encodeURIComponent(created.accessToken)}`,
      },
      { status: 201 },
    );
  } catch (err) {
    if (err instanceof SsrfValidationError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: 400 });
    }
    console.error("[POST /api/scans] Error:", err);
    void captureServerException(err, {
      tags: { area: "api_scans_post" },
      request: { method: "POST", url: req.nextUrl.pathname },
    });
    return NextResponse.json(
      { error: "Unable to create scan job. Please check server configuration." },
      { status: 500 },
    );
  }
}
