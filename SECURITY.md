# Security Policy

## Reporting a Vulnerability

Please do not open public GitHub issues for security vulnerabilities. Report them privately to the repository maintainers via GitHub Security Advisories.

## Built-in Protections

- **SSRF Prevention:** Blocks `localhost`, private IPv4/IPv6 ranges, loopback, link-local, cloud metadata endpoints, and dangerous protocols. Revalidates DNS and intercepts Playwright network requests.
- **Report Privacy:** Anonymous reports require a cryptographically random access token (only SHA-256 hashes are stored) and expire after 7 days by default.
- **Untrusted Content:** Scanned HTML is escaped before rendering in HTML/PDF reports and never treated as trusted instructions.
