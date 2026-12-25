export interface ParsedSentryDsn {
  publicKey: string;
  endpointUrl: string;
  projectId: string;
}

export interface SentryStackFrame {
  filename: string;
  function: string;
  lineno?: number;
  colno?: number;
  in_app: boolean;
}

export interface ScrubbedErrorEvent {
  event_id: string;
  timestamp: number;
  platform: "node";
  level: "error" | "warning" | "fatal";
  environment: string;
  exception: {
    values: Array<{
      type: string;
      value: string;
      stacktrace?: {
        frames: SentryStackFrame[];
      };
    }>;
  };
  tags: Record<string, string>;
  extra?: Record<string, string | number | boolean>;
  request?: {
    url?: string;
    method?: string;
    headers?: Record<string, string>;
  };
}

const SENSITIVE_HEADER_NAMES = new Set([
  "authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
  "x-cron-secret",
  "proxy-authorization",
]);

const SENSITIVE_QUERY_KEYS = new Set([
  "token",
  "access_token",
  "accesstoken",
  "api_key",
  "apikey",
  "key",
  "secret",
  "code",
]);

const MAX_STACK_FRAMES = 30;

export function parseSentryDsn(rawDsn?: string): ParsedSentryDsn | null {
  if (!rawDsn || rawDsn.trim().length === 0) return null;
  try {
    const parsed = new URL(rawDsn.trim());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    const publicKey = parsed.username;
    const projectId = parsed.pathname.replace(/^\/+|\/+$/g, "");
    if (!publicKey || !projectId || !/^\d+$/.test(projectId)) return null;
    return {
      publicKey,
      projectId,
      endpointUrl: `${parsed.protocol}//${parsed.host}/api/${projectId}/envelope/`,
    };
  } catch {
    return null;
  }
}

export function isSentryEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return parseSentryDsn(env.SENTRY_DSN) !== null;
}

export function scrubSensitiveString(input: string): string {
  return input
    .replace(/(postgres(?:ql)?:\/\/)[^\s"'`]+/gi, "$1[REDACTED]")
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, "$1[REDACTED]")
    .replace(/([?&](?:token|access_token|api_key|apikey|key|secret|code)=)[^&\s"'`]+/gi, "$1[REDACTED]")
    .replace(/\b(gsk_|ghp_|gho_|github_pat_|vcp_|sk-)[A-Za-z0-9_-]+/g, "$1[REDACTED]")
    .slice(0, 1000);
}

export function scrubUrl(rawUrl?: string): string | undefined {
  if (!rawUrl || rawUrl.trim().length === 0) return undefined;
  try {
    const parsed = new URL(rawUrl);
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) {
        parsed.searchParams.set(key, "[REDACTED]");
      }
    }
    return parsed.toString();
  } catch {
    return scrubSensitiveString(rawUrl);
  }
}

export function scrubHeaders(
  headers?: Record<string, string | string[] | undefined>,
): Record<string, string> | undefined {
  if (!headers) return undefined;
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (v === undefined) continue;
    if (SENSITIVE_HEADER_NAMES.has(k.toLowerCase())) continue;
    const joined = Array.isArray(v) ? v.join(", ") : v;
    clean[k] = scrubSensitiveString(joined);
  }
  return Object.keys(clean).length > 0 ? clean : undefined;
}

/**
 * Extracts and sanitizes stack frames from Error.stack.
 * Returns frames ordered oldest -> newest (Sentry convention).
 */
export function parseStackFrames(stack?: string): SentryStackFrame[] {
  if (!stack || typeof stack !== "string") return [];
  const frames: SentryStackFrame[] = [];
  const lines = stack.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line.startsWith("at ")) continue;

    const withFn = /^at\s+(.*?)\s+\((.+?):(\d+):(\d+)\)$/.exec(line);
    const bare = /^at\s+(.+?):(\d+):(\d+)$/.exec(line);

    let fnName = "<anonymous>";
    let filename = "";
    let lineno: number | undefined;
    let colno: number | undefined;

    if (withFn) {
      fnName = withFn[1] ?? "<anonymous>";
      filename = withFn[2] ?? "";
      lineno = Number.parseInt(withFn[3] ?? "", 10);
      colno = Number.parseInt(withFn[4] ?? "", 10);
    } else if (bare) {
      filename = bare[1] ?? "";
      lineno = Number.parseInt(bare[2] ?? "", 10);
      colno = Number.parseInt(bare[3] ?? "", 10);
    } else {
      continue;
    }

    const safeFile = scrubSensitiveString(filename);
    const safeFn = scrubSensitiveString(fnName);
    const inApp = !safeFile.includes("node_modules") && !safeFile.startsWith("node:");

    frames.push({
      filename: safeFile,
      function: safeFn,
      ...(Number.isFinite(lineno) ? { lineno } : {}),
      ...(Number.isFinite(colno) ? { colno } : {}),
      in_app: inApp,
    });

    if (frames.length >= MAX_STACK_FRAMES) break;
  }

  return frames.reverse();
}

export function serializeSentryEnvelope(event: ScrubbedErrorEvent): string {
  const payload = JSON.stringify(event);
  const byteLength = new TextEncoder().encode(payload).byteLength;
  const envelopeHeader = JSON.stringify({
    event_id: event.event_id,
    sent_at: new Date(event.timestamp * 1000).toISOString(),
    sdk: { name: "launchlens", version: "1.1.0" },
  });
  const itemHeader = JSON.stringify({
    type: "event",
    content_type: "application/json",
    length: byteLength,
  });
  return `${envelopeHeader}\n${itemHeader}\n${payload}\n`;
}

export function buildScrubbedEvent(
  error: unknown,
  context?: {
    level?: "error" | "warning" | "fatal";
    tags?: Record<string, string>;
    extra?: Record<string, string | number | boolean>;
    request?: {
      url?: string;
      method?: string;
      headers?: Record<string, string | string[] | undefined>;
    };
    environment?: string;
  },
): ScrubbedErrorEvent {
  const errObj = error instanceof Error ? error : new Error(String(error));
  const safeTags: Record<string, string> = {};
  for (const [k, v] of Object.entries(context?.tags ?? {})) {
    safeTags[k] = scrubSensitiveString(v);
  }
  const safeExtra: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(context?.extra ?? {})) {
    safeExtra[k] = typeof v === "string" ? scrubSensitiveString(v) : v;
  }
  const frames = parseStackFrames(errObj.stack);

  return {
    event_id: globalThis.crypto.randomUUID().replace(/-/g, ""),
    timestamp: Math.floor(Date.now() / 1000),
    platform: "node",
    level: context?.level ?? "error",
    environment: context?.environment ?? process.env.VERCEL_ENV ?? process.env.NODE_ENV ?? "development",
    exception: {
      values: [
        {
          type: errObj.name || "Error",
          value: scrubSensitiveString(errObj.message || "Unexpected error"),
          ...(frames.length > 0 ? { stacktrace: { frames } } : {}),
        },
      ],
    },
    tags: safeTags,
    ...(Object.keys(safeExtra).length > 0 ? { extra: safeExtra } : {}),
    ...(context?.request
      ? {
          request: {
            url: scrubUrl(context.request.url),
            method: context.request.method,
            headers: scrubHeaders(context.request.headers),
          },
        }
      : {}),
  };
}

/**
 * Safely sends a scrubbed error envelope to Sentry when SENTRY_DSN is configured.
 * Uses only Web Crypto / Web Fetch APIs so it is Edge- and Node-runtime safe.
 */
export async function captureServerException(
  error: unknown,
  context?: {
    level?: "error" | "warning" | "fatal";
    tags?: Record<string, string>;
    extra?: Record<string, string | number | boolean>;
    request?: {
      url?: string;
      method?: string;
      headers?: Record<string, string | string[] | undefined>;
    };
  },
  deps?: {
    env?: Record<string, string | undefined>;
    fetchImpl?: typeof fetch;
  },
): Promise<{ sent: boolean; eventId?: string }> {
  const env = deps?.env ?? process.env;
  const dsn = parseSentryDsn(env.SENTRY_DSN);
  if (!dsn) {
    return { sent: false };
  }

  const event = buildScrubbedEvent(error, {
    ...context,
    environment: env.VERCEL_ENV ?? env.NODE_ENV ?? "development",
  });
  const body = serializeSentryEnvelope(event);

  const fetchImpl = deps?.fetchImpl ?? globalThis.fetch;
  try {
    const res = await fetchImpl(dsn.endpointUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-sentry-envelope",
        "X-Sentry-Auth": `Sentry sentry_version=7, sentry_key=${dsn.publicKey}, sentry_client=launchlens/1.1.0`,
      },
      body,
      signal: AbortSignal.timeout(3000),
    });
    return res.ok ? { sent: true, eventId: event.event_id } : { sent: false };
  } catch {
    return { sent: false };
  }
}

export type ScanLifecycleEventName =
  | "scan_execution_unavailable"
  | "scan_dispatch_scheduled"
  | "scan_dispatch_failed"
  | "scan_claim_failed"
  | "stale_job_recovery_completed"
  | "stale_job_recovery_failed";

export interface ScanLifecycleMetadata {
  executionMode: "sandbox" | "worker" | "auto" | "invalid";
  errorCode?: string;
  jobStatus?: string;
  durationMs?: number;
  dispatchScheduled?: boolean;
  claimSucceeded?: boolean;
  reason?: string;
  staleQueuedFailed?: number;
  staleRunningFailed?: number;
  totalFailed?: number;
  anomalousRunningMissingLease?: number;
  hasMore?: boolean;
}

export interface SanitizedScanLifecycleEvent {
  event: ScanLifecycleEventName;
  environment: string;
  executionMode: "sandbox" | "worker" | "auto" | "invalid";
  errorCode?: string;
  jobStatus?: string;
  durationMs?: number;
  dispatchScheduled?: boolean;
  claimSucceeded?: boolean;
  reason?: string;
  staleQueuedFailed?: number;
  staleRunningFailed?: number;
  totalFailed?: number;
  anomalousRunningMissingLease?: number;
  hasMore?: boolean;
  timestamp: string;
}

const LIFECYCLE_FAILURE_EVENTS = new Set<ScanLifecycleEventName>([
  "scan_execution_unavailable",
  "scan_dispatch_failed",
  "scan_claim_failed",
  "stale_job_recovery_failed",
]);

/**
 * Builds a strictly allowlisted scan lifecycle telemetry record.
 * Excludes target URLs, normalized URLs, tokens, headers, job IDs, and payloads.
 */
export function buildScanLifecycleEvent(
  event: ScanLifecycleEventName,
  metadata: ScanLifecycleMetadata,
  env: Record<string, string | undefined> = process.env,
): SanitizedScanLifecycleEvent {
  const safe: SanitizedScanLifecycleEvent = {
    event,
    environment: env.VERCEL_ENV ?? env.NODE_ENV ?? "development",
    executionMode: metadata.executionMode,
    timestamp: new Date().toISOString(),
  };

  if (typeof metadata.errorCode === "string" && metadata.errorCode.length > 0) {
    safe.errorCode = scrubSensitiveString(metadata.errorCode).slice(0, 80);
  }
  if (typeof metadata.jobStatus === "string" && metadata.jobStatus.length > 0) {
    safe.jobStatus = scrubSensitiveString(metadata.jobStatus).slice(0, 40);
  }
  if (typeof metadata.durationMs === "number" && Number.isFinite(metadata.durationMs) && metadata.durationMs >= 0) {
    safe.durationMs = Math.round(metadata.durationMs);
  }
  if (typeof metadata.dispatchScheduled === "boolean") {
    safe.dispatchScheduled = metadata.dispatchScheduled;
  }
  if (typeof metadata.claimSucceeded === "boolean") {
    safe.claimSucceeded = metadata.claimSucceeded;
  }
  if (typeof metadata.reason === "string" && metadata.reason.length > 0) {
    safe.reason = scrubSensitiveString(metadata.reason).slice(0, 120);
  }
  if (typeof metadata.staleQueuedFailed === "number" && Number.isFinite(metadata.staleQueuedFailed) && metadata.staleQueuedFailed >= 0) {
    safe.staleQueuedFailed = Math.floor(metadata.staleQueuedFailed);
  }
  if (typeof metadata.staleRunningFailed === "number" && Number.isFinite(metadata.staleRunningFailed) && metadata.staleRunningFailed >= 0) {
    safe.staleRunningFailed = Math.floor(metadata.staleRunningFailed);
  }
  if (typeof metadata.totalFailed === "number" && Number.isFinite(metadata.totalFailed) && metadata.totalFailed >= 0) {
    safe.totalFailed = Math.floor(metadata.totalFailed);
  }
  if (typeof metadata.anomalousRunningMissingLease === "number" && Number.isFinite(metadata.anomalousRunningMissingLease) && metadata.anomalousRunningMissingLease >= 0) {
    safe.anomalousRunningMissingLease = Math.floor(metadata.anomalousRunningMissingLease);
  }
  if (typeof metadata.hasMore === "boolean") {
    safe.hasMore = metadata.hasMore;
  }

  return safe;
}

/**
 * Emits a structured scan lifecycle event using safe allowlisted metadata.
 * Logs locally and forwards failure events to Sentry when SENTRY_DSN is set.
 * Never throws.
 */
export async function emitScanLifecycleEvent(
  event: ScanLifecycleEventName,
  metadata: ScanLifecycleMetadata,
  deps?: {
    env?: Record<string, string | undefined>;
    fetchImpl?: typeof fetch;
    logger?: Pick<Console, "info" | "warn">;
  },
): Promise<{ logged: true; sent: boolean; payload: SanitizedScanLifecycleEvent }> {
  const env = deps?.env ?? process.env;
  const payload = buildScanLifecycleEvent(event, metadata, env);
  const logger = deps?.logger ?? console;
  const isFailure = LIFECYCLE_FAILURE_EVENTS.has(event);

  try {
    if (isFailure) {
      logger.warn(JSON.stringify(payload));
    } else {
      logger.info(JSON.stringify(payload));
    }
  } catch {
    // Logging must never break scan flow.
  }

  if (!isFailure) {
    return { logged: true, sent: false, payload };
  }

  const tags: Record<string, string> = {
    area: "scan_lifecycle",
    lifecycle_event: payload.event,
    execution_mode: payload.executionMode,
  };
  if (payload.errorCode) tags.error_code = payload.errorCode;
  if (payload.jobStatus) tags.job_status = payload.jobStatus;
  if (payload.reason) tags.reason = payload.reason;

  const extra: Record<string, string | number | boolean> = {};
  if (typeof payload.durationMs === "number") extra.duration_ms = payload.durationMs;
  if (typeof payload.dispatchScheduled === "boolean") extra.dispatch_scheduled = payload.dispatchScheduled;
  if (typeof payload.claimSucceeded === "boolean") extra.claim_succeeded = payload.claimSucceeded;

  const sentRes = await captureServerException(
    new Error(`Scan lifecycle event: ${payload.event}`),
    {
      level: "warning",
      tags,
      ...(Object.keys(extra).length > 0 ? { extra } : {}),
    },
    {
      env,
      fetchImpl: deps?.fetchImpl,
    },
  );

  return { logged: true, sent: sentRes.sent, payload };
}
