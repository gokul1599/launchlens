import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ZodError } from "zod";
import {
  ScanConfigSchema,
  SsrfValidationError,
  createAbortError,
  isCancellationError,
  isTimeoutError,
  mapNavigationFailureToWorkerError,
  redactSensitiveText,
  type PageFailureClassification,
  type ScanReport,
} from "@launchlens/shared";
import { ScanNavigationError, runWebsiteScan } from "@launchlens/scanner";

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

const MAX_DIAGNOSTIC_MESSAGE_LENGTH = 500;

export function mapScanError(error: unknown): { code: string; message: string } {
  if (error instanceof ScanNavigationError) {
    return mapNavigationFailureToWorkerError(error.classification, error.statusCode);
  }
  if (
    error instanceof Error &&
    error.name === "ScanNavigationError" &&
    "classification" in error &&
    typeof (error as { classification?: unknown }).classification === "string"
  ) {
    const cls = (error as { classification: PageFailureClassification }).classification;
    const rawStatus = (error as { statusCode?: unknown }).statusCode;
    const status = typeof rawStatus === "number" ? rawStatus : null;
    return mapNavigationFailureToWorkerError(cls, status);
  }
  if (error instanceof SsrfValidationError) {
    return {
      code: error.code,
      message: redactSensitiveText(error.message).slice(0, MAX_DIAGNOSTIC_MESSAGE_LENGTH),
    };
  }
  if (isTimeoutError(error)) {
    return {
      code: "SCAN_TIMEOUT",
      message: "The scan exceeded its configured time limit.",
    };
  }
  if (isCancellationError(error)) {
    return {
      code: "SCAN_CANCELLED",
      message: "The scan was cancelled.",
    };
  }
  if (error instanceof SyntaxError || error instanceof ZodError) {
    return {
      code: "SCAN_INPUT_INVALID",
      message: "The Sandbox received invalid scan input.",
    };
  }
  if (error instanceof Error) {
    if (error.message === "SCAN_INPUT_INVALID") {
      return {
        code: "SCAN_INPUT_INVALID",
        message: "The Sandbox received invalid scan input.",
      };
    }
    if (error.message === "SCAN_INPUT_TOO_LARGE") {
      return {
        code: "SCAN_INPUT_TOO_LARGE",
        message: "The Sandbox scan input exceeded its size limit.",
      };
    }

    const errorName = error.name?.trim() || "Error";
    const firstLine = error.message
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0);
    const diagnostic = firstLine
      ? `${errorName}: ${firstLine}`
      : `${errorName}: The website scan could not be completed.`;

    return {
      code: "SCAN_FAILED",
      message: redactSensitiveText(diagnostic).slice(0, MAX_DIAGNOSTIC_MESSAGE_LENGTH),
    };
  }

  return {
    code: "SCAN_FAILED",
    message: "Unexpected non-error failure during website scan.",
  };
}

const isEntrypoint =
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  main().catch((error: unknown) => {
    const mapped = mapScanError(error);
    emitResult({ ok: false, error: mapped });
    process.exitCode = 1;
  });
}
