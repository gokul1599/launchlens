import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mapNavigationFailureToWorkerError } from "@launchlens/shared";
import {
  getCustomerScanError,
  stripInternalErrorPrefix,
} from "../../apps/web/src/lib/scan-failure-display.ts";
import { ScanNavigationError } from "@launchlens/scanner";
import { mapScanError } from "../../apps/worker/src/run-single-scan.ts";

describe("Worker mapScanError — clean customer-facing error codes", () => {
  it("1. maps HTTP 503 to TARGET_UNAVAILABLE without ScanNavigationError prefix", () => {
    const out = mapScanError(new ScanNavigationError("http_error", "HTTP 503", 503));
    assert.equal(out.code, "TARGET_UNAVAILABLE");
    assert.match(out.message, /HTTP 503 Service Unavailable/);
    assert.match(out.message, /No website quality score was generated/);
    assert.doesNotMatch(out.message, /ScanNavigationError/i);
  });

  it("2. maps HTTP 500 to TARGET_SERVER_ERROR", () => {
    const out = mapScanError(new ScanNavigationError("http_error", "HTTP 500", 500));
    assert.equal(out.code, "TARGET_SERVER_ERROR");
    assert.match(out.message, /HTTP 500 Internal Server Error/);
    assert.doesNotMatch(out.message, /ScanNavigationError/i);
  });

  it("3. maps HTTP 403 and 401 to TARGET_ACCESS_RESTRICTED without overclaiming bot protection", () => {
    const out403 = mapScanError(new ScanNavigationError("target_restricted", "HTTP 403", 403));
    assert.equal(out403.code, "TARGET_ACCESS_RESTRICTED");
    assert.match(out403.message, /HTTP 403 Forbidden/);
    assert.doesNotMatch(out403.message, /bot protection/i);

    const out401 = mapScanError(new ScanNavigationError("target_restricted", "HTTP 401", 401));
    assert.equal(out401.code, "TARGET_ACCESS_RESTRICTED");
    assert.match(out401.message, /HTTP 401 Unauthorized/);
  });

  it("4. maps HTTP 429 to TARGET_RATE_LIMITED", () => {
    const out = mapScanError(new ScanNavigationError("rate_limited", "HTTP 429", 429));
    assert.equal(out.code, "TARGET_RATE_LIMITED");
    assert.match(out.message, /HTTP 429 Too Many Requests/);
  });

  it("5. maps HTTP 404 to TARGET_NOT_FOUND", () => {
    const out = mapScanError(new ScanNavigationError("http_error", "HTTP 404", 404));
    assert.equal(out.code, "TARGET_NOT_FOUND");
    assert.match(out.message, /HTTP 404 Not Found/);
  });

  it("6. maps network errors to TARGET_NETWORK_ERROR", () => {
    for (const cls of ["dns_failed", "tls_error", "connection_closed"] as const) {
      const out = mapNavigationFailureToWorkerError(cls, null);
      assert.equal(out.code, "TARGET_NETWORK_ERROR");
      assert.doesNotMatch(out.message, /ScanNavigationError|ECONN|ENOTFOUND/i);
    }
  });

  it("7. maps navigation timeout to TARGET_TIMEOUT", () => {
    const out = mapNavigationFailureToWorkerError("navigation_timeout", null);
    assert.equal(out.code, "TARGET_TIMEOUT");
    assert.match(out.message, /timed out/i);
  });
});

describe("getCustomerScanError — UI presentation & backward compatibility", () => {
  it("8. strips internal exception prefixes and never shows ScanNavigationError", () => {
    const legacy =
      "ScanNavigationError: LaunchLens could not complete this audit because the target returned HTTP 503 Service Unavailable. Website quality scores and findings are unavailable.";
    assert.doesNotMatch(stripInternalErrorPrefix(legacy), /ScanNavigationError/i);

    const view = getCustomerScanError("SCAN_FAILED", legacy);
    assert.equal(view.code, "TARGET_UNAVAILABLE");
    assert.equal(view.title, "Website temporarily unavailable");
    assert.equal(view.statusLabel, "HTTP 503");
    assert.doesNotMatch(JSON.stringify(view), /ScanNavigationError/i);
  });

  it("9. never leaks stack traces, credentials, or raw error details", () => {
    const dirty =
      "Error: connect postgres://u:p@db.internal/launchlens\n    at secretFn (/app/db.ts:12:3)";
    const view = getCustomerScanError("SCAN_FAILED", dirty);
    const text = JSON.stringify(view);
    assert.doesNotMatch(text, /postgres:\/\/|u:p@db|db\.internal|secretFn|\/app\/db\.ts/i);
  });

  it("10. maps legacy SCAN_FAILED records and all TARGET_* codes deterministically", () => {
    assert.equal(getCustomerScanError("TARGET_UNAVAILABLE", null).title, "Website temporarily unavailable");
    assert.equal(getCustomerScanError("TARGET_SERVER_ERROR", "HTTP 500").statusLabel, "HTTP 500");
    assert.equal(getCustomerScanError("TARGET_ACCESS_RESTRICTED", "HTTP 403").statusLabel, "HTTP 403");
    assert.equal(getCustomerScanError("TARGET_RATE_LIMITED", null).statusLabel, "HTTP 429");
    assert.equal(getCustomerScanError("TARGET_NOT_FOUND", null).statusLabel, "HTTP 404");
    assert.equal(getCustomerScanError("TARGET_NETWORK_ERROR", null).title, "Could not reach website");
    assert.equal(getCustomerScanError("TARGET_TIMEOUT", null).title, "Scan timed out");
    assert.equal(getCustomerScanError("SCAN_CANCELLED", null).title, "Scan cancelled");
  });
});
