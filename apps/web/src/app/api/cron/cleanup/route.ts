import { NextRequest, NextResponse } from "next/server";
import { runRetentionCleanup } from "@launchlens/database";
import { verifyCronBearerToken } from "@/lib/cron-auth";
import { captureServerException } from "@/lib/observability";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  // Never accept secrets via query parameters
  if (req.nextUrl.searchParams.has("secret") || req.nextUrl.searchParams.has("token")) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  const auth = verifyCronBearerToken(
    req.headers.get("authorization"),
    process.env.CRON_SECRET,
  );
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  try {
    const result = await runRetentionCleanup({
      maxScanBatch: 100,
      maxRateLimitBatch: 500,
      rateLimitRetentionHours: 24,
    });
    return NextResponse.json({ ok: true, ...result }, { status: 200 });
  } catch (err) {
    console.error("[GET /api/cron/cleanup] Retention cleanup failed:", err);
    void captureServerException(err, {
      tags: { area: "cron_retention_cleanup" },
    });
    return NextResponse.json(
      { ok: false, error: "Retention cleanup failed." },
      { status: 500 },
    );
  }
}
