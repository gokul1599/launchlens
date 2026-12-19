import { readFile } from "node:fs/promises";
import { ZodError } from "zod";
import {
  ScanConfigSchema,
  SsrfValidationError,
  createAbortError,
  isCancellationError,
  isTimeoutError,
  type ScanReport,
} from "@launchlens/shared";
import { runWebsiteScan } from "@launchlens/scanner";

const INPUT_PATH = "/tmp/launchlens-scan-input.json";
const MAX_INPUT_BYTES = 32 * 1024;
const MAX_SCAN_DURATION_MS = 180_000;
const RESULT_PREFIX = "LAUNCHLENS_RESULT=";

type RunnerResult =
  | { ok: true; report: ScanReport }
  | { ok: false; error: { code: string; message: string } };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function emitResult(result: RunnerResult): void {
  process.stdout.write(`${RESULT_PREFIX}${JSON.stringify(result)}\n`);
}

async function main(): Promise<void> {
  const inputText = await readFile(INPUT_PATH, "utf8");

  if (Buffer.byteLength(inputText, "utf8") > MAX_INPUT_BYTES) {
    throw new Error("SCAN_INPUT_TOO_LARGE");
  }

  const input: unknown = JSON.parse(inputText);

  if (
    !isRecord(input) ||
    typeof input.url !== "string" ||
    !isRecord(input.config)
  ) {
    throw new Error("SCAN_INPUT_INVALID");
  }

  const config = ScanConfigSchema.parse({
    ...input.config,
    allowPrivateNetwork: false,
  });

  const timeoutMs = Math.min(
    config.timeoutMs * (config.maxPages + 1),
    MAX_SCAN_DURATION_MS,
  );

  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(
      createAbortError(
        "The scan exceeded its configured time limit.",
        "TimeoutError",
      ),
    );
  }, timeoutMs);

  let report: ScanReport;
  try {
    report = await runWebsiteScan({
      url: input.url,
      config: {
        ...config,
        allowPrivateNetwork: false,
      },
      signal: controller.signal,
      onProgress: (event) => {
        process.stderr.write(
          `${JSON.stringify({
            type: "progress",
            stage: event.stage,
            message: event.message,
          })}\n`,
        );
      },
    });
  } finally {
    clearTimeout(timer);
  }

  emitResult({ ok: true, report });
}

main().catch((error: unknown) => {
  let code = "SCAN_FAILED";
  let message = "The website scan could not be completed.";

  if (error instanceof SsrfValidationError) {
    code = error.code;
    message = error.message;
  } else if (isTimeoutError(error)) {
    code = "SCAN_TIMEOUT";
    message = "The scan exceeded its configured time limit.";
  } else if (isCancellationError(error)) {
    code = "SCAN_CANCELLED";
    message = "The scan was cancelled.";
  } else if (error instanceof SyntaxError || error instanceof ZodError) {
    code = "SCAN_INPUT_INVALID";
    message = "The Sandbox received invalid scan input.";
  } else if (error instanceof Error) {
    if (error.message === "SCAN_INPUT_INVALID") {
      code = "SCAN_INPUT_INVALID";
      message = "The Sandbox received invalid scan input.";
    } else if (error.message === "SCAN_INPUT_TOO_LARGE") {
      code = "SCAN_INPUT_TOO_LARGE";
      message = "The Sandbox scan input exceeded its size limit.";
    }
  }

  emitResult({ ok: false, error: { code, message } });
  process.exitCode = 1;
});
