import { after, type NextRequest } from "next/server";
import { validateSafeTargetUrl } from "@launchlens/shared";
import {
  checkAndIncrementRateLimit,
  createScanJob,
  failUnclaimedQueuedJob,
} from "@launchlens/database";
import { handleCreateScanPost } from "@/lib/create-scan-handler";
import { executeScanInSandbox, resolveScanExecutionMode } from "@/lib/sandbox-runner";
import { captureServerException, emitScanLifecycleEvent } from "@/lib/observability";

export const maxDuration = 300;

export async function POST(req: NextRequest) {
  return handleCreateScanPost(req, {
    validateUrl: validateSafeTargetUrl,
    checkRateLimit: checkAndIncrementRateLimit,
    createJob: createScanJob,
    failUnclaimedJob: failUnclaimedQueuedJob,
    resolveExecutionMode: () => resolveScanExecutionMode(),
    executeInSandbox: executeScanInSandbox,
    scheduleAfter: (task) => after(task),
    emitLifecycle: emitScanLifecycleEvent,
    captureException: captureServerException,
  });
}
