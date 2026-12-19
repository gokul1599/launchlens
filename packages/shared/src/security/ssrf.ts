import { lookup } from "node:dns/promises";
import net from "node:net";

export class SsrfValidationError extends Error {
  public readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "SsrfValidationError";
    this.code = code;
  }
}

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata.google.internal",
  "metadata.goog",
  "169.254.169.254",
  "100.100.100.200",
]);

const BLOCKED_SUFFIXES = [".localhost", ".local", ".internal", ".arpa", ".home.arpa"];

function ipv4ToInt(ip: string): number {
  const parts = ip.split(".").map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    throw new SsrfValidationError("INVALID_IP", `Invalid IPv4 address: ${ip}`);
  }
  const [a, b, c, d] = parts as [number, number, number, number];
  return (((a << 24) >>> 0) + ((b << 16) >>> 0) + ((c << 8) >>> 0) + d) >>> 0;
}

function inCidr4(ipInt: number, base: string, prefix: number): boolean {
  const baseInt = ipv4ToInt(base);
  const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

export const BLOCKED_IPV4_CIDRS: ReadonlyArray<readonly [string, number]> = [
  ["0.0.0.0", 8], // "This" network
  ["10.0.0.0", 8], // RFC1918 private
  ["100.64.0.0", 10], // CGNAT / shared address space
  ["127.0.0.0", 8], // Loopback
  ["169.254.0.0", 16], // Link-local & cloud metadata
  ["172.16.0.0", 12], // RFC1918 private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // TEST-NET-1
  ["192.88.99.0", 24], // 6to4 relay anycast
  ["192.168.0.0", 16], // RFC1918 private
  ["198.18.0.0", 15], // Benchmarking
  ["198.51.100.0", 24], // TEST-NET-2
  ["203.0.113.0", 24], // TEST-NET-3
  ["224.0.0.0", 4], // Multicast
  ["240.0.0.0", 4], // Reserved / broadcast
];

export const BLOCKED_IPV6_CIDRS: ReadonlyArray<readonly [string, number]> = [
  ["::", 96], // Unspecified (::/128), loopback (::1/128), and deprecated IPv4-compatible IPv6 (::/96)
  ["::ffff:0:0", 96], // IPv4-mapped IPv6 (conservative: disallow all IPv4-mapped targets)
  ["64:ff9b::", 96], // NAT64 well-known
  ["64:ff9b:1::", 48], // NAT64 local-use
  ["100::", 64], // Discard-Only
  ["2001::", 32], // Teredo
  ["2001:2::", 48], // Benchmarking
  ["2001:db8::", 32], // Documentation
  ["2002::", 16], // 6to4
  ["fc00::", 7], // Unique-local
  ["fe80::", 10], // Link-local
  ["fec0::", 10], // Deprecated site-local
  ["ff00::", 8], // Multicast
];

export const ALL_BLOCKED_IPV4_CIDRS: readonly string[] = BLOCKED_IPV4_CIDRS.map(
  ([base, prefix]) => `${base}/${prefix}`,
);

export const ALL_BLOCKED_CIDRS: readonly string[] = [
  ...ALL_BLOCKED_IPV4_CIDRS,
  ...BLOCKED_IPV6_CIDRS.map(([base, prefix]) => `${base}/${prefix}`),
];

export function isBlockedIpv4(ip: string): boolean {
  const ipInt = ipv4ToInt(ip);
  return BLOCKED_IPV4_CIDRS.some(([base, prefix]) => inCidr4(ipInt, base, prefix));
}

function ipv6ToBigInt(ip: string): bigint {
  const clean = (ip.split("%")[0] ?? "").toLowerCase();
  if (!net.isIPv6(clean)) {
    throw new SsrfValidationError("INVALID_IP", "Invalid IPv6 address.");
  }

  let normalized = clean;
  // Convert trailing dotted-quad IPv4 (e.g. ::ffff:127.0.0.1 or ::127.0.0.1) to 2 hex groups
  const lastColon = normalized.lastIndexOf(":");
  const tail = normalized.slice(lastColon + 1);
  if (tail.includes(".")) {
    const v4Int = ipv4ToInt(tail);
    const hi = ((v4Int >>> 16) & 0xffff).toString(16);
    const lo = (v4Int & 0xffff).toString(16);
    normalized = `${normalized.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const parts = normalized.split("::");
  if (parts.length > 2) {
    throw new SsrfValidationError("INVALID_IP", "Invalid IPv6 address.");
  }

  const left = parts[0] ? parts[0].split(":").filter((g) => g.length > 0) : [];
  const right = parts[1] ? parts[1].split(":").filter((g) => g.length > 0) : [];
  const missing = 8 - (left.length + right.length);
  if (missing < 0 || (parts.length === 1 && missing !== 0)) {
    throw new SsrfValidationError("INVALID_IP", "Invalid IPv6 address.");
  }

  const groups = [
    ...left,
    ...Array.from({ length: missing }, () => "0"),
    ...right,
  ];

  let result = 0n;
  for (const group of groups) {
    const val = Number.parseInt(group, 16);
    if (Number.isNaN(val) || val < 0 || val > 0xffff) {
      throw new SsrfValidationError("INVALID_IP", "Invalid IPv6 address.");
    }
    result = (result << 16n) | BigInt(val);
  }
  return result;
}

function inCidr6(ipInt: bigint, base: string, prefix: number): boolean {
  const baseInt = ipv6ToBigInt(base);
  const shift = BigInt(128 - prefix);
  return (ipInt >> shift) === (baseInt >> shift);
}

export function isBlockedIpv6(ip: string): boolean {
  const ipInt = ipv6ToBigInt(ip);
  return BLOCKED_IPV6_CIDRS.some(([base, prefix]) => inCidr6(ipInt, base, prefix));
}

export function isBlockedIp(ip: string): boolean {
  const clean = ip.replace(/^\[|\]$/g, "").split("%")[0] ?? "";
  const version = net.isIP(clean);
  if (version === 4) {
    return isBlockedIpv4(clean);
  }
  if (version === 6) {
    return isBlockedIpv6(clean);
  }
  return true;
}

export interface ValidatedUrl {
  normalizedUrl: string;
  url: URL;
  hostname: string;
}

const ALLOWED_PUBLIC_PORTS = new Set(["", "80", "443", "8080", "8443"]);

export function validateUrlSyntax(
  rawInput: string,
  options: { allowPrivateNetwork?: boolean } = {},
): ValidatedUrl {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new SsrfValidationError("EMPTY_URL", "Please enter a website URL.");
  }
  if (trimmed.length > 2048) {
    throw new SsrfValidationError(
      "URL_TOO_LONG",
      "URL exceeds the maximum allowed length of 2048 characters.",
    );
  }

  const withScheme = /^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new SsrfValidationError("INVALID_URL", "The provided URL is not valid.");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new SsrfValidationError(
      "DISALLOWED_PROTOCOL",
      `Protocol "${parsed.protocol}" is not allowed. Only HTTP and HTTPS are supported.`,
    );
  }

  if (parsed.username || parsed.password) {
    throw new SsrfValidationError(
      "CREDENTIALS_NOT_ALLOWED",
      "URLs containing embedded credentials are not allowed.",
    );
  }

  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (!hostname) {
    throw new SsrfValidationError("MISSING_HOST", "The URL must include a valid hostname.");
  }

  if (!options.allowPrivateNetwork) {
    if (BLOCKED_HOSTNAMES.has(hostname)) {
      throw new SsrfValidationError(
        "BLOCKED_HOST",
        `Scanning internal or reserved host "${hostname}" is not allowed.`,
      );
    }
    if (BLOCKED_SUFFIXES.some((suffix) => hostname.endsWith(suffix))) {
      throw new SsrfValidationError(
        "BLOCKED_HOST",
        `Scanning local or internal domain "${hostname}" is not allowed.`,
      );
    }
    const bareHost = hostname.replace(/^\[|\]$/g, "");
    if (net.isIP(bareHost) !== 0 && isBlockedIp(bareHost)) {
      throw new SsrfValidationError(
        "BLOCKED_IP",
        `Scanning private, loopback, or reserved IP "${bareHost}" is not allowed.`,
      );
    }
    if (!ALLOWED_PUBLIC_PORTS.has(parsed.port)) {
      throw new SsrfValidationError(
        "BLOCKED_PORT",
        `Port "${parsed.port}" is not allowed. Only standard web ports (80, 443, 8080, 8443) are permitted.`,
      );
    }
  }

  // Normalize: strip hash fragment, keep path/query
  parsed.hash = "";
  return {
    normalizedUrl: parsed.toString(),
    url: parsed,
    hostname,
  };
}

export type DnsLookupFn = (
  hostname: string,
  options: { all: true; verbatim: true },
) => Promise<Array<{ address: string; family: number }>>;

export async function resolveAndValidateHost(
  hostname: string,
  options: { allowPrivateNetwork?: boolean; lookupFn?: DnsLookupFn } = {},
): Promise<string[]> {
  const bareHost = hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(bareHost) !== 0) {
    if (!options.allowPrivateNetwork && isBlockedIp(bareHost)) {
      throw new SsrfValidationError(
        "BLOCKED_IP",
        `Destination IP "${bareHost}" is in a blocked network range.`,
      );
    }
    return [bareHost];
  }

  const dnsLookup: DnsLookupFn =
    options.lookupFn ?? ((h, opts) => lookup(h, opts));
  let records: Array<{ address: string; family: number }>;
  try {
    records = await dnsLookup(bareHost, { all: true, verbatim: true });
  } catch {
    throw new SsrfValidationError(
      "DNS_RESOLUTION_FAILED",
      `Could not resolve DNS for "${hostname}".`,
    );
  }

  if (records.length === 0) {
    throw new SsrfValidationError(
      "DNS_RESOLUTION_FAILED",
      `No DNS records returned for "${hostname}".`,
    );
  }

  const ips = records.map((r) => r.address);
  if (!options.allowPrivateNetwork) {
    for (const ip of ips) {
      if (isBlockedIp(ip)) {
        throw new SsrfValidationError(
          "BLOCKED_RESOLVED_IP",
          `Host "${hostname}" resolved to a blocked network address.`,
        );
      }
    }
  }

  return ips;
}

export async function validateSafeTargetUrl(
  rawUrl: string,
  options: { allowPrivateNetwork?: boolean; lookupFn?: DnsLookupFn } = {},
): Promise<ValidatedUrl & { resolvedIps: string[] }> {
  const validated = validateUrlSyntax(rawUrl, options);
  const resolvedIps = await resolveAndValidateHost(validated.hostname, options);
  return {
    ...validated,
    resolvedIps,
  };
}
