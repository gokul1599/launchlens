import { captureServerException } from "./lib/observability";

export async function register(): Promise<void> {
  // No-op when SENTRY_DSN is unset; runtime errors flow through onRequestError.
}

export async function onRequestError(
  err: unknown,
  request: {
    path?: string;
    method?: string;
    headers?: Record<string, string | string[] | undefined>;
  },
  context: {
    routerKind?: string;
    routePath?: string;
    routeType?: string;
  },
): Promise<void> {
  await captureServerException(err, {
    tags: {
      routePath: context.routePath ?? "unknown",
      routeType: context.routeType ?? "unknown",
      routerKind: context.routerKind ?? "unknown",
    },
    request: {
      url: request.path,
      method: request.method,
      headers: request.headers,
    },
  });
}
