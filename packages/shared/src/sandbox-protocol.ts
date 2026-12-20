import { z } from "zod";
import { ScanConfigSchema, ScanReportSchema, type ScanReport } from "./types.js";

export const SANDBOX_INPUT_PATH = "/tmp/launchlens-scan-input.json";
export const SANDBOX_MAX_INPUT_BYTES = 32 * 1024;
export const SANDBOX_RESULT_PREFIX = "LAUNCHLENS_RESULT=";
export const SANDBOX_MAX_STDOUT_LINE_BYTES = 5 * 1024 * 1024;
export const SANDBOX_MAX_STDERR_LINE_BYTES = 16 * 1024;
export const SANDBOX_MAX_RETAINED_STDERR_LINES = 50;

export const SandboxWorkerInputSchema = z.object({
  url: z.string().min(1).max(2048),
  config: ScanConfigSchema,
});
export type SandboxWorkerInput = z.infer<typeof SandboxWorkerInputSchema>;

export const SandboxProgressEventSchema = z.object({
  type: z.literal("progress"),
  stage: z.string().min(1).max(64),
  message: z.string().min(1).max(500),
});
export type SandboxProgressEventPayload = z.infer<typeof SandboxProgressEventSchema>;

export const SandboxWorkerSuccessSchema = z.object({
  ok: z.literal(true),
  report: ScanReportSchema,
});

export const SandboxWorkerFailureSchema = z.object({
  ok: z.literal(false),
  error: z.object({
    code: z.string().min(1).max(64),
    message: z.string().min(1).max(1000),
  }),
});

export const SandboxWorkerEnvelopeSchema = z.discriminatedUnion("ok", [
  SandboxWorkerSuccessSchema,
  SandboxWorkerFailureSchema,
]);
export type SandboxWorkerEnvelope = z.infer<typeof SandboxWorkerEnvelopeSchema>;

export class SandboxProtocolError extends Error {
  readonly code:
    | "PROTOCOL_MISSING_RESULT"
    | "PROTOCOL_DUPLICATE_RESULT"
    | "PROTOCOL_INVALID_JSON"
    | "PROTOCOL_INVALID_SCHEMA"
    | "PROTOCOL_LINE_TOO_LONG";

  constructor(
    code:
      | "PROTOCOL_MISSING_RESULT"
      | "PROTOCOL_DUPLICATE_RESULT"
      | "PROTOCOL_INVALID_JSON"
      | "PROTOCOL_INVALID_SCHEMA"
      | "PROTOCOL_LINE_TOO_LONG",
    message: string,
  ) {
    super(message);
    this.name = "SandboxProtocolError";
    this.code = code;
  }
}

export function redactSensitiveText(input: string): string {
  return input
    .replace(/postgres(?:ql)?:\/\/[^\s"'`)]+/gi, "[REDACTED_DATABASE_URL]")
    .replace(
      /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^:@/\s]+):([^@/\s]+)@/g,
      "$1[REDACTED]@",
    )
    .replace(/(https?:\/\/[^\s"'`?#)]+)[?#][^\s"'`)]*/gi, "$1")
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._+/=-]+/gi, "$1 [REDACTED]")
    .replace(
      /\b(Cookie|Set-Cookie|X-Api-Key)\s*[:=]\s*[^\r\n,;]+/gi,
      "$1: [REDACTED]",
    )
    .replace(
      /\bAuthorization\s*:\s*([^\r\n,;]+)/gi,
      (match, value: string) =>
        /^(?:Bearer|Basic)\b/i.test(value.trim()) ? match : "Authorization: [REDACTED]",
    )
    .replace(/\b(?:vcp|ghp|sk)_[A-Za-z0-9_-]+|\bsk-[A-Za-z0-9_-]+/g, "[REDACTED_TOKEN]")
    .replace(
      /\b(DATABASE_URL|VERCEL_TOKEN|VERCEL_OIDC_TOKEN|GEMINI_API_KEY|GROQ_API_KEY)\s*=\s*[^\s"'`]+/g,
      "$1=[REDACTED]",
    );
}

export class SandboxStdoutParser {
  private buffer = "";
  private result: SandboxWorkerEnvelope | null = null;
  private readonly maxLineBytes: number;

  constructor(maxLineBytes = SANDBOX_MAX_STDOUT_LINE_BYTES) {
    this.maxLineBytes = maxLineBytes;
  }

  push(chunk: string): void {
    this.buffer += chunk;
    if (Buffer.byteLength(this.buffer, "utf8") > this.maxLineBytes && !this.buffer.includes("\n")) {
      throw new SandboxProtocolError(
        "PROTOCOL_LINE_TOO_LONG",
        `Sandbox stdout line exceeded ${this.maxLineBytes} bytes.`,
      );
    }

    let newlineIndex = this.buffer.indexOf("\n");
    while (newlineIndex !== -1) {
      const line = this.buffer.slice(0, newlineIndex).replace(/\r$/, "");
      this.buffer = this.buffer.slice(newlineIndex + 1);
      this.processLine(line);
      newlineIndex = this.buffer.indexOf("\n");
    }
  }

  finish(): SandboxWorkerEnvelope {
    if (this.buffer.length > 0) {
      const trailing = this.buffer.replace(/\r$/, "");
      this.buffer = "";
      this.processLine(trailing);
    }

    if (!this.result) {
      throw new SandboxProtocolError(
        "PROTOCOL_MISSING_RESULT",
        "Worker exited without emitting a LAUNCHLENS_RESULT record.",
      );
    }

    return this.result;
  }

  private processLine(line: string): void {
    if (Buffer.byteLength(line, "utf8") > this.maxLineBytes) {
      throw new SandboxProtocolError(
        "PROTOCOL_LINE_TOO_LONG",
        `Sandbox stdout line exceeded ${this.maxLineBytes} bytes.`,
      );
    }

    if (!line.startsWith(SANDBOX_RESULT_PREFIX)) {
      return;
    }

    if (this.result !== null) {
      throw new SandboxProtocolError(
        "PROTOCOL_DUPLICATE_RESULT",
        "Worker emitted multiple LAUNCHLENS_RESULT records.",
      );
    }

    const rawJson = line.slice(SANDBOX_RESULT_PREFIX.length);
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawJson);
    } catch {
      throw new SandboxProtocolError(
        "PROTOCOL_INVALID_JSON",
        "Worker emitted malformed JSON in LAUNCHLENS_RESULT.",
      );
    }

    const validated = SandboxWorkerEnvelopeSchema.safeParse(parsedJson);
    if (!validated.success) {
      throw new SandboxProtocolError(
        "PROTOCOL_INVALID_SCHEMA",
        `Worker LAUNCHLENS_RESULT failed schema validation: ${validated.error.issues[0]?.message ?? "invalid payload"}`,
      );
    }

    this.result = validated.data;
  }
}

export class SandboxStderrProgressParser {
  private buffer = "";
  private readonly maxLineBytes: number;
  private readonly maxRetainedLines: number;
  private readonly retainedLines: string[] = [];
  private readonly onProgress?: (event: SandboxProgressEventPayload) => void;

  constructor(options?: {
    maxLineBytes?: number;
    maxRetainedLines?: number;
    onProgress?: (event: SandboxProgressEventPayload) => void;
  }) {
    this.maxLineBytes = options?.maxLineBytes ?? SANDBOX_MAX_STDERR_LINE_BYTES;
    this.maxRetainedLines = options?.maxRetainedLines ?? SANDBOX_MAX_RETAINED_STDERR_LINES;
    this.onProgress = options?.onProgress;
  }

  push(chunk: string): void {
    this.buffer += chunk;

    let newlineIndex = this.buffer.indexOf("\n");
    while (newlineIndex !== -1) {
      const line = this.buffer.slice(0, newlineIndex).replace(/\r$/, "");
      this.buffer = this.buffer.slice(newlineIndex + 1);
      this.processLine(line);
      newlineIndex = this.buffer.indexOf("\n");
    }

    if (Buffer.byteLength(this.buffer, "utf8") > this.maxLineBytes) {
      // Truncate oversized incomplete line safely instead of unbounded buffering
      this.retainLine(`${this.buffer.slice(0, 512)}...[truncated]`);
      this.buffer = "";
    }
  }

  finish(): string[] {
    if (this.buffer.length > 0) {
      const trailing = this.buffer.replace(/\r$/, "");
      this.buffer = "";
      this.processLine(trailing);
    }
    return [...this.retainedLines];
  }

  getRetainedLogs(): string[] {
    return [...this.retainedLines];
  }

  private processLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;

    if (Buffer.byteLength(trimmed, "utf8") > this.maxLineBytes) {
      this.retainLine(`${trimmed.slice(0, 512)}...[truncated]`);
      return;
    }

    if (trimmed.startsWith("{")) {
      try {
        const parsedJson: unknown = JSON.parse(trimmed);
        const validated = SandboxProgressEventSchema.safeParse(parsedJson);
        if (validated.success) {
          this.onProgress?.({
            type: "progress",
            stage: redactSensitiveText(validated.data.stage),
            message: redactSensitiveText(validated.data.message),
          });
          return;
        }
      } catch {
        // Fall through and retain sanitized diagnostic line
      }
    }

    this.retainLine(trimmed);
  }

  private retainLine(line: string): void {
    const sanitized = redactSensitiveText(line).slice(0, 512);
    if (this.retainedLines.length >= this.maxRetainedLines) {
      this.retainedLines.shift();
    }
    this.retainedLines.push(sanitized);
  }
}

export function validateSandboxWorkerReport(
  envelope: SandboxWorkerEnvelope,
  exitCode: number,
): { ok: true; report: ScanReport } | { ok: false; code: string; message: string } {
  if (!envelope.ok) {
    return {
      ok: false,
      code: envelope.error.code,
      message: redactSensitiveText(envelope.error.message),
    };
  }

  if (exitCode !== 0) {
    return {
      ok: false,
      code: "SANDBOX_NONZERO_EXIT",
      message: `Scan worker exited with status ${exitCode}.`,
    };
  }

  return { ok: true, report: envelope.report };
}
