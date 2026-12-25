import type { NextRequest } from "next/server";
import {
  WAVE_2A_ACTIVATION_BOUNDARY,
  recoverStaleScanJobs,
  runRetentionCleanup,
} from "@launchlens/database";
import { verifyCronBearerToken } from "@/lib/cron-auth";
import { handleCronCleanupGet } from "@/lib/cron-cleanup-handler";
import { captureServerException, emitScanLifecycleEvent } from "@/lib/observability";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  return handleCronCleanupGet(req, {
    verifyBearer: verifyCronBearerToken,
    cronSecret: process.env.CRON_SECRET,
    activationBoundary: WAVE_2A_ACTIVATION_BOUNDARY,
    recoverStaleJobs: recoverStaleScanJobs,
    runCleanup: runRetentionCleanup,
    emitLifecycle: emitScanLifecycleEvent,
    captureException: captureServerException,
  });
}
