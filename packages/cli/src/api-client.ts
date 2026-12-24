import type { ScanJobStatus, ScanReport } from "@launchlens/shared";

export const DEFAULT_API_BASE_URL = "https://launchlens-web.vercel.app";

export type ApiErrorKind =
  | "validation"
  | "auth"
  | "rate_limit"
  | "network"
  | "timeout"
  | "server"
  | "not_found"
  | "conflict"
  | "malformed"
  | "cancelled";

export class LaunchLensApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly status?: number;
  readonly code?: string;
  readonly retryAfterMs?: number;

  constructor(
    message: string,
    kind: ApiErrorKind,
    opts?: { status?: number; code?: string; retryAfterMs?: number },
  ) {
    super(message);
    this.name = "LaunchLensApiError";
    this.kind = kind;
    this.status = opts?.status;
    this.code = opts?.code;
    this.retryAfterMs = opts?.retryAfterMs;
  }
}

export interface CreatedScanResponse {
  jobId: string;
  accessToken: string;
  expiresAt: string;
  reportUrl: string;
}

export interface ScanJobPayload {
  id: string;
  targetUrl: string;
  normalizedUrl: string;
  status: ScanJobStatus;
  progressStage: string;
  progressMessage: string;
  maxPages?: number;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  expiresAt: string;
  errorCode: string | null;
  errorMessage: string | null;
}

export interface ScanStatusResponse {
  job: ScanJobPayload;
  report: ScanReport | null;
}

export interface ExecutiveSummaryResponse {
  aiUsed: boolean;
  source: "ai" | "deterministic_fallback";
  cached?: boolean;
  reason?: string;
  summary: {
    summary: string;
    overallAssessment: string;
    topPriorities: Array<{
      title: string;
      category: string;
      priority: string;
      relatedRuleIds: string[];
      impact: string;
      recommendedSteps: string[];
      estimatedEffort: string;
    }>;
    improvementRoadmap: string[];
    caveats: string[];
  };
}

export interface ApiClientOptions {
  baseUrl?: string;
  requestTimeoutMs?: number;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
}

const TERMINAL_STATUSES = new Set<ScanJobStatus>([
  "completed",
  "failed",
  "cancelled",
  "expired",
]);

export function redactToken(text: string, token?: string): string {
  let out = text;
  if (token && token.length > 0) {
    out = out.split(token).join("[REDACTED]");
  }
  return out.replace(/([?&]token=)[^&\s"']+/gi, "$1[REDACTED]");
}

export function normalizeApiBaseUrl(raw?: string): string {
  const candidate = (raw ?? DEFAULT_API_BASE_URL).trim();
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new LaunchLensApiError(
      `Invalid LAUNCHLENS_API_URL "${candidate}". Expected a valid http(s) URL.`,
      "validation",
    );
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new LaunchLensApiError(
      `Unsupported API protocol "${parsed.protocol}". Use https:// (or http:// for local testing).`,
      "validation",
    );
  }
  return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, "");
}

export function parseRetryAfterMs(headerValue: string | null): number | undefined {
  if (!headerValue) return undefined;
  const trimmed = headerValue.trim();
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number.parseInt(trimmed, 10);
    return Math.min(30_000, Math.max(250, seconds * 1000));
  }
  const dateMs = Date.parse(trimmed);
  if (!Number.isNaN(dateMs)) {
    return Math.min(30_000, Math.max(250, dateMs - Date.now()));
  }
  return undefined;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new LaunchLensApiError("Operation cancelled.", "cancelled"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new LaunchLensApiError("Operation cancelled.", "cancelled"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });

export class LaunchLensApiClient {
  readonly baseUrl: string;
  private readonly requestTimeoutMs: number;
  private readonly maxRetries: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: ApiClientOptions = {}) {
    this.baseUrl = normalizeApiBaseUrl(options.baseUrl);
    this.requestTimeoutMs = options.requestTimeoutMs ?? 30_000;
    this.maxRetries = options.maxRetries ?? 2;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  private async request(
    apiPath: string,
    init: {
      method?: string;
      token?: string;
      body?: unknown;
      signal?: AbortSignal;
      retryable?: boolean;
    } = {},
  ): Promise<Response> {
    const url = `${this.baseUrl}${apiPath}`;
    const headers: Record<string, string> = {};
    if (init.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    if (init.token) {
      headers.Authorization = `Bearer ${init.token}`;
    }

    const attempts = init.retryable ? this.maxRetries + 1 : 1;

    for (let attempt = 1; attempt <= attempts; attempt++) {
      if (init.signal?.aborted) {
        throw new LaunchLensApiError("Operation cancelled.", "cancelled");
      }

      const timeoutController = new AbortController();
      const timeoutTimer = setTimeout(() => timeoutController.abort(), this.requestTimeoutMs);
      const combinedSignal = init.signal
        ? AbortSignal.any([init.signal, timeoutController.signal])
        : timeoutController.signal;

      try {
        const res = await this.fetchImpl(url, {
          method: init.method ?? "GET",
          headers,
          body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
          signal: combinedSignal,
        });

        if (res.ok) {
          return res;
        }

        const retryAfterMs = parseRetryAfterMs(res.headers.get("retry-after"));
        const rawErr = (await res.json().catch(() => ({}))) as {
          error?: string;
          code?: string;
        };
        const safeMsg = redactToken(
          rawErr.error ?? `Hosted API returned HTTP ${res.status}.`,
          init.token,
        );

        if (res.status === 429) {
          if (attempt < attempts && retryAfterMs !== undefined && retryAfterMs <= 10_000) {
            await sleep(retryAfterMs, init.signal);
            continue;
          }
          throw new LaunchLensApiError(safeMsg, "rate_limit", {
            status: 429,
            code: rawErr.code,
            retryAfterMs,
          });
        }

        if (res.status >= 500 && res.status < 600) {
          if (attempt < attempts) {
            await sleep(Math.min(2000, 300 * attempt), init.signal);
            continue;
          }
          throw new LaunchLensApiError(safeMsg, "server", {
            status: res.status,
            code: rawErr.code,
          });
        }

        if (res.status === 401 || res.status === 403) {
          throw new LaunchLensApiError(safeMsg, "auth", {
            status: res.status,
            code: rawErr.code,
          });
        }
        if (res.status === 404) {
          throw new LaunchLensApiError(safeMsg, "not_found", {
            status: 404,
            code: rawErr.code,
          });
        }
        if (res.status === 409) {
          throw new LaunchLensApiError(safeMsg, "conflict", {
            status: 409,
            code: rawErr.code,
          });
        }
        throw new LaunchLensApiError(safeMsg, "validation", {
          status: res.status,
          code: rawErr.code,
        });
      } catch (err) {
        if (err instanceof LaunchLensApiError) {
          throw err;
        }
        if (init.signal?.aborted) {
          throw new LaunchLensApiError("Operation cancelled.", "cancelled");
        }
        if (timeoutController.signal.aborted) {
          throw new LaunchLensApiError(
            `Request to ${this.baseUrl} timed out after ${this.requestTimeoutMs}ms.`,
            "timeout",
          );
        }
        if (attempt < attempts) {
          await sleep(Math.min(2000, 300 * attempt), init.signal);
          continue;
        }
        const msg = err instanceof Error ? redactToken(err.message, init.token) : "Network error.";
        throw new LaunchLensApiError(`Network error contacting hosted API: ${msg}`, "network");
      } finally {
        clearTimeout(timeoutTimer);
      }
    }

    throw new LaunchLensApiError("Hosted API request failed after retries.", "network");
  }

  async createScan(params: {
    url: string;
    maxPages?: number;
    signal?: AbortSignal;
  }): Promise<CreatedScanResponse> {
    const res = await this.request("/api/scans", {
      method: "POST",
      body: {
        url: params.url,
        ...(params.maxPages !== undefined ? { maxPages: params.maxPages } : {}),
      },
      signal: params.signal,
      retryable: false,
    });
    const data = (await res.json().catch(() => null)) as Partial<CreatedScanResponse> | null;
    if (
      !data ||
      typeof data.jobId !== "string" ||
      typeof data.accessToken !== "string" ||
      typeof data.reportUrl !== "string"
    ) {
      throw new LaunchLensApiError(
        "Malformed response from POST /api/scans.",
        "malformed",
      );
    }
    return {
      jobId: data.jobId,
      accessToken: data.accessToken,
      expiresAt: typeof data.expiresAt === "string" ? data.expiresAt : "",
      reportUrl: data.reportUrl,
    };
  }

  async getScanStatus(
    jobId: string,
    accessToken: string,
    signal?: AbortSignal,
  ): Promise<ScanStatusResponse> {
    const res = await this.request(`/api/scans/${encodeURIComponent(jobId)}`, {
      method: "GET",
      token: accessToken,
      signal,
      retryable: true,
    });
    const data = (await res.json().catch(() => null)) as Partial<ScanStatusResponse> | null;
    if (!data || !data.job || typeof data.job.status !== "string") {
      throw new LaunchLensApiError(
        "Malformed response from GET /api/scans/[jobId].",
        "malformed",
      );
    }
    return {
      job: data.job,
      report: data.report ?? null,
    };
  }

  async pollScanUntilComplete(
    jobId: string,
    accessToken: string,
    opts?: {
      pollIntervalMs?: number;
      timeoutMs?: number;
      signal?: AbortSignal;
      onProgress?: (job: ScanJobPayload, elapsedMs: number) => void;
    },
  ): Promise<ScanStatusResponse> {
    const pollIntervalMs = opts?.pollIntervalMs ?? 2000;
    const timeoutMs = opts?.timeoutMs ?? 180_000;
    const startedAt = Date.now();

    while (true) {
      if (opts?.signal?.aborted) {
        throw new LaunchLensApiError("Polling cancelled.", "cancelled");
      }

      const elapsedMs = Date.now() - startedAt;
      if (elapsedMs > timeoutMs) {
        throw new LaunchLensApiError(
          `Timed out waiting for scan ${jobId} after ${Math.round(timeoutMs / 1000)}s.`,
          "timeout",
        );
      }

      const state = await this.getScanStatus(jobId, accessToken, opts?.signal);
      opts?.onProgress?.(state.job, Date.now() - startedAt);

      if (TERMINAL_STATUSES.has(state.job.status)) {
        return state;
      }

      const remainingMs = timeoutMs - (Date.now() - startedAt);
      if (remainingMs <= 0) {
        throw new LaunchLensApiError(
          `Timed out waiting for scan ${jobId} after ${Math.round(timeoutMs / 1000)}s.`,
          "timeout",
        );
      }
      await sleep(Math.min(pollIntervalMs, remainingMs), opts?.signal);
    }
  }

  async cancelScan(jobId: string, accessToken: string): Promise<boolean> {
    try {
      const res = await this.request(`/api/scans/${encodeURIComponent(jobId)}/cancel`, {
        method: "POST",
        token: accessToken,
        retryable: false,
      });
      const body = (await res.json().catch(() => ({}))) as { cancelled?: boolean };
      return body.cancelled === true || res.ok;
    } catch {
      return false;
    }
  }

  async downloadExport(
    jobId: string,
    accessToken: string,
    format: "json" | "html" | "pdf",
    signal?: AbortSignal,
  ): Promise<Uint8Array> {
    const res = await this.request(
      `/api/scans/${encodeURIComponent(jobId)}/export?format=${format}`,
      {
        method: "GET",
        token: accessToken,
        signal,
        retryable: true,
      },
    );
    const buf = await res.arrayBuffer();
    return new Uint8Array(buf);
  }

  async requestExecutiveSummary(
    jobId: string,
    accessToken: string,
    signal?: AbortSignal,
  ): Promise<ExecutiveSummaryResponse> {
    const res = await this.request(`/api/scans/${encodeURIComponent(jobId)}/explain`, {
      method: "POST",
      token: accessToken,
      signal,
      retryable: false,
    });
    const data = (await res.json().catch(() => null)) as ExecutiveSummaryResponse | null;
    if (!data || typeof data.aiUsed !== "boolean" || !data.summary) {
      throw new LaunchLensApiError(
        "Malformed response from POST /api/scans/[jobId]/explain.",
        "malformed",
      );
    }
    return data;
  }

  async deleteScan(jobId: string, accessToken: string): Promise<boolean> {
    try {
      const res = await this.request(`/api/scans/${encodeURIComponent(jobId)}`, {
        method: "DELETE",
        token: accessToken,
        retryable: false,
      });
      const body = (await res.json().catch(() => ({}))) as { deleted?: boolean };
      return body.deleted === true;
    } catch {
      return false;
    }
  }
}
