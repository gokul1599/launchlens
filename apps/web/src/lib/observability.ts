import crypto from "node:crypto";

export interface ParsedSentryDsn {
  publicKey: string;
  endpointUrl: string;
  projectId: string;
}

export interface ScrubbedErrorEvent {
  event_id: string;
  timestamp: number;
  platform: "node";
  level: "error" | "warning" | "fatal";
  environment: string;
  server_name?: undefined;
  exception: {
    values: Array<{
      type: string;
      value: string;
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
      endpointUrl: `${parsed.protocol}//${parsed.host}/api/${projectId}/store/`,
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
    const lower = k.toLowerCase();
    if (SENSITIVE_HEADER_NAMES.has(lower)) {
      continue;
    }
    const joined = Array.isArray(v) ? v.join(", ") : v;
    clean[k] = scrubSensitiveString(joined);
  }
  return Object.keys(clean).length > 0 ? clean : undefined;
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

  return {
    event_id: crypto.randomUUID().replace(/-/g, ""),
    timestamp: Math.floor(Date.now() / 1000),
    platform: "node",
    level: context?.level ?? "error",
    environment: context?.environment ?? process.env.VERCEL_ENV ?? process.env.NODE_ENV ?? "development",
    exception: {
      values: [
        {
          type: errObj.name || "Error",
          value: scrubSensitiveString(errObj.message || "Unexpected error"),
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
 * Safely sends a scrubbed error event to Sentry when SENTRY_DSN is configured.
 * Always fails silently so observability issues can never crash LaunchLens.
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

  const fetchImpl = deps?.fetchImpl ?? globalThis.fetch;
  try {
    const res = await fetchImpl(dsn.endpointUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Sentry-Auth": `Sentry sentry_version=7, sentry_key=${dsn.publicKey}, sentry_client=launchlens/1.1.0`,
      },
      body: JSON.stringify(event),
      signal: AbortSignal.timeout(3000),
    });
    return { sent: res.ok, eventId: res.ok ? event.event_id : undefined };
  } catch {
    return { sent: false };
  }
}
