export function createAbortError(
  message = "Operation cancelled.",
  name: "AbortError" | "TimeoutError" = "AbortError",
): Error {
  const error = new Error(message);
  error.name = name;
  return error;
}

export function getAbortReason(
  signal: AbortSignal,
  fallbackMessage = "Operation cancelled.",
): Error {
  const reason: unknown = signal.reason;
  if (reason instanceof Error) {
    return reason;
  }
  if (typeof reason === "string" && reason.length > 0) {
    return createAbortError(reason, "AbortError");
  }
  return createAbortError(fallbackMessage, "AbortError");
}

export function throwIfAborted(
  signal?: AbortSignal,
  fallbackMessage = "Operation cancelled.",
): void {
  if (signal?.aborted) {
    throw getAbortReason(signal, fallbackMessage);
  }
}

export function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && error.name === "TimeoutError";
}

export function isCancellationError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "AbortError" || error.name === "TimeoutError")
  );
}

export function raceWithAbort<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
  onAbort?: (reason: Error) => void,
): Promise<T> {
  if (!signal) {
    return promise;
  }

  if (signal.aborted) {
    const reason = getAbortReason(signal);
    if (onAbort) {
      try {
        onAbort(reason);
      } catch {
        // Ignore cleanup callback errors
      }
    }
    promise.catch(() => undefined);
    return Promise.reject(reason);
  }

  return new Promise<T>((resolve, reject) => {
    let settled = false;

    const handleAbort = () => {
      if (settled) return;
      settled = true;
      const reason = getAbortReason(signal);
      if (onAbort) {
        try {
          onAbort(reason);
        } catch {
          // Ignore cleanup callback errors
        }
      }
      // Prevent unhandled rejection if the underlying promise rejects after abort wins
      promise.catch(() => undefined);
      reject(reason);
    };

    signal.addEventListener("abort", handleAbort, { once: true });

    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", handleAbort);
        resolve(value);
      },
      (err: unknown) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", handleAbort);
        if (signal.aborted) {
          reject(getAbortReason(signal));
          return;
        }
        reject(err);
      },
    );
  });
}

export interface LinkedAbortSignal {
  signal: AbortSignal;
  cleanup: () => void;
}

export function createLinkedAbortSignal(
  timeoutMs: number,
  parentSignal?: AbortSignal,
): LinkedAbortSignal {
  const controller = new AbortController();

  if (parentSignal?.aborted) {
    controller.abort(getAbortReason(parentSignal));
    return {
      signal: controller.signal,
      cleanup: () => undefined,
    };
  }

  const onParentAbort = () => {
    if (parentSignal) {
      controller.abort(getAbortReason(parentSignal));
    }
  };

  parentSignal?.addEventListener("abort", onParentAbort, { once: true });

  const timer = setTimeout(() => {
    controller.abort(
      createAbortError(
        `Request timed out after ${timeoutMs}ms.`,
        "TimeoutError",
      ),
    );
  }, timeoutMs);

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      parentSignal?.removeEventListener("abort", onParentAbort);
    },
  };
}
