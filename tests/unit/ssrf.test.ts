import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  SsrfValidationError,
  isBlockedIp,
  validateUrlSyntax,
} from "@launchlens/shared";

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
});
