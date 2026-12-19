import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseNetworkPolicy } from "@vercel/sandbox";
import {
  ALL_BLOCKED_IPV4_CIDRS,
  SsrfValidationError,
  isBlockedIp,
  resolveAndValidateHost,
  validateUrlSyntax,
} from "@launchlens/shared";
import { SANDBOX_NETWORK_POLICY } from "../../apps/web/src/lib/sandbox-runner.ts";

describe("SSRF & URL Security Validation", () => {
  it("blocks localhost and internal suffixes", () => {
    assert.throws(() => validateUrlSyntax("http://localhost:3000"), SsrfValidationError);
    assert.throws(() => validateUrlSyntax("https://api.internal/health"), SsrfValidationError);
    assert.throws(() => validateUrlSyntax("http://printer.local"), SsrfValidationError);
  });

  it("blocks private IPv4, loopback, link-local, and cloud metadata IPs", () => {
    assert.equal(isBlockedIp("127.0.0.1"), true);
    assert.equal(isBlockedIp("10.0.0.5"), true);
    assert.equal(isBlockedIp("172.16.0.1"), true);
    assert.equal(isBlockedIp("192.168.1.10"), true);
    assert.equal(isBlockedIp("169.254.169.254"), true);
    assert.equal(isBlockedIp("100.64.0.1"), true);
    assert.equal(isBlockedIp("8.8.8.8"), false);
    assert.equal(isBlockedIp("1.1.1.1"), false);
  });

  it("blocks loopback, unique-local, link-local, transition, and IPv4-mapped IPv6 addresses", () => {
    assert.equal(isBlockedIp("::1"), true);
    assert.equal(isBlockedIp("fc00::1"), true);
    assert.equal(isBlockedIp("fd12:3456::1"), true);
    assert.equal(isBlockedIp("fe80::1"), true);
    assert.equal(isBlockedIp("::ffff:127.0.0.1"), true);
    assert.equal(isBlockedIp("::ffff:169.254.169.254"), true);
    assert.equal(isBlockedIp("64:ff9b::1"), true);
    assert.equal(isBlockedIp("100::1"), true);
    assert.equal(isBlockedIp("2001:0::1"), true);
    assert.equal(isBlockedIp("fec0::1"), true);
    assert.equal(isBlockedIp("::127.0.0.1"), true);
    assert.equal(isBlockedIp("2606:4700:4700::1111"), false);
  });

  it("blocks decimal/hex loopback IP representations and non-web service ports", () => {
    assert.throws(() => validateUrlSyntax("http://2130706433"), SsrfValidationError);
    assert.throws(() => validateUrlSyntax("http://0x7f000001"), SsrfValidationError);
    assert.throws(() => validateUrlSyntax("https://example.com:22"), SsrfValidationError);
    assert.throws(() => validateUrlSyntax("https://example.com:5432"), SsrfValidationError);
    assert.throws(() => validateUrlSyntax("https://example.com:6379"), SsrfValidationError);
    assert.equal(validateUrlSyntax("https://example.com:8443/app").normalizedUrl, "https://example.com:8443/app");
  });

  it("blocks dangerous protocols, embedded credentials, and oversized URLs", () => {
    assert.throws(() => validateUrlSyntax("file:///etc/passwd"), SsrfValidationError);
    assert.throws(() => validateUrlSyntax("ftp://example.com"), SsrfValidationError);
    assert.throws(
      () => validateUrlSyntax("https://user:pass@example.com"),
      SsrfValidationError,
    );
    assert.throws(
      () => validateUrlSyntax(`https://example.com/${"a".repeat(2050)}`),
      SsrfValidationError,
    );
  });

  it("normalizes valid public URLs, punycode domains, and strips hash fragments", () => {
    const res = validateUrlSyntax("example.com/pricing#faq");
    assert.equal(res.normalizedUrl, "https://example.com/pricing");
    assert.equal(res.hostname, "example.com");

    const idn = validateUrlSyntax("https://münchen.example/path");
    assert.equal(idn.hostname.startsWith("xn--"), true);
  });

  it("handles canonical and expanded IPv6 representations, IPv4-compatible/mapped private+public, and non-blocked fc0::1", () => {
    // Unspecified & loopback (canonical + expanded)
    assert.equal(isBlockedIp("::"), true);
    assert.equal(isBlockedIp("0000:0000:0000:0000:0000:0000:0000:0000"), true);
    assert.equal(isBlockedIp("::1"), true);
    assert.equal(isBlockedIp("0000:0000:0000:0000:0000:0000:0000:0001"), true);

    // IPv4-compatible (::/96): conservative policy blocks both private and public embedded IPv4
    assert.equal(isBlockedIp("::127.0.0.1"), true);
    assert.equal(isBlockedIp("::8.8.8.8"), true);
    assert.equal(isBlockedIp("0000:0000:0000:0000:0000:0000:0808:0808"), true);

    // IPv4-mapped (::ffff:0:0/96): conservative policy blocks both private and public embedded IPv4
    assert.equal(isBlockedIp("::ffff:127.0.0.1"), true);
    assert.equal(isBlockedIp("::ffff:8.8.8.8"), true);
    assert.equal(isBlockedIp("0000:0000:0000:0000:0000:ffff:0808:0808"), true);
    assert.equal(isBlockedIp("0:0:0:0:0:ffff:7f00:1"), true);
    assert.equal(isBlockedIp("0:0:0:0:0:ffff:a9fe:a9fe"), true);

    // Other special-purpose IPv6 ranges (canonical + leading zeros + zone IDs)
    assert.equal(isBlockedIp("2001:0db8::1"), true);
    assert.equal(isBlockedIp("0064:ff9b::1"), true);
    assert.equal(isBlockedIp("2001:0002::1"), true);
    assert.equal(isBlockedIp("2002:7f00:0001::"), true);
    assert.equal(isBlockedIp("fe80::1%eth0"), true);

    // Legitimate public IPv6 allowed; 0fc0::1 is NOT in fc00::/7
    assert.equal(isBlockedIp("2001:4860:4860::8888"), false);
    assert.equal(isBlockedIp("0fc0::1"), false);
    assert.equal(isBlockedIp("fc0::1"), false);
  });

  it("blocks cloud metadata hosts, trailing-dot localhost, and octal IPv4", () => {
    assert.throws(() => validateUrlSyntax("http://169.254.169.254/latest/meta-data/"), SsrfValidationError);
    assert.throws(() => validateUrlSyntax("http://metadata.google.internal/computeMetadata/v1/"), SsrfValidationError);
    assert.throws(() => validateUrlSyntax("http://100.100.100.200/latest/meta-data/"), SsrfValidationError);
    assert.throws(() => validateUrlSyntax("http://localhost./admin"), SsrfValidationError);
    assert.throws(() => validateUrlSyntax("http://0177.0.0.1/"), SsrfValidationError);
  });

  it("rejects mixed public/private DNS responses without leaking internal IP and rejects DNS failures", async () => {
    await assert.rejects(
      () =>
        resolveAndValidateHost("dual.example.com", {
          allowPrivateNetwork: false,
          lookupFn: async () => [
            { address: "93.184.216.34", family: 4 },
            { address: "10.0.0.42", family: 4 },
          ],
        }),
      (err: unknown) => {
        assert.ok(err instanceof SsrfValidationError);
        assert.equal(err.code, "BLOCKED_RESOLVED_IP");
        assert.equal(err.message.includes("10.0.0.42"), false);
        return true;
      },
    );

    await assert.rejects(
      () =>
        resolveAndValidateHost("empty.example.com", {
          allowPrivateNetwork: false,
          lookupFn: async () => [],
        }),
      (err: unknown) =>
        err instanceof SsrfValidationError && err.code === "DNS_RESOLUTION_FAILED",
    );

    await assert.rejects(
      () =>
        resolveAndValidateHost("nxdomain.example.com", {
          allowPrivateNetwork: false,
          lookupFn: async () => {
            throw new Error("ENOTFOUND");
          },
        }),
      (err: unknown) =>
        err instanceof SsrfValidationError && err.code === "DNS_RESOLUTION_FAILED",
    );
  });

  it("validates SANDBOX_NETWORK_POLICY consistency with ssrf.ts IPv4 CIDRs and @vercel/sandbox parseNetworkPolicy", () => {
    const parsed = parseNetworkPolicy(SANDBOX_NETWORK_POLICY);
    assert.ok(parsed && typeof parsed === "object" && "subnets" in parsed);
    assert.deepEqual(parsed.subnets?.deny, [...ALL_BLOCKED_IPV4_CIDRS]);
    assert.ok(parsed.subnets?.deny?.includes("169.254.0.0/16"));
    assert.ok(parsed.subnets?.deny?.includes("127.0.0.0/8"));
  });
});
