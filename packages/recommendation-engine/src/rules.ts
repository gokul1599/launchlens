import { randomUUID } from "node:crypto";
import type { Category, Confidence, Finding, Severity } from "@launchlens/shared";

export interface RawIssue {
  ruleId: string;
  category: Category;
  severity: Severity;
  title?: string;
  affectedUrl: string;
  evidence: string;
  selector?: string;
  confidence?: Confidence;
  manualReviewRequired?: boolean;
  customExplanation?: string;
}

interface RuleTemplate {
  title: string;
  explanation: string;
  visitorImpact: string;
  technicalImpact: string;
  fixInstructions: string[];
  codeExample?: string;
  verificationSteps: string[];
  manualReviewRequired?: boolean;
}

const RULE_TEMPLATES: Record<string, RuleTemplate> = {
  // Performance
  "perf-lcp-slow": {
    title: "Largest Contentful Paint (LCP) is slow",
    explanation:
      "The main visible content element took longer than recommended to render in laboratory testing (> 2,500 ms).",
    visitorImpact:
      "Visitors experience a sluggish initial load and may leave before seeing your primary message or hero media.",
    technicalImpact:
      "Delayed LCP is typically caused by render-blocking CSS/JS, unoptimized hero images, or slow server TTFB.",
    fixInstructions: [
      "Preload the LCP image or font resource in the document <head>.",
      "Serve hero images in modern formats (AVIF/WebP) with explicit width and height.",
      "Defer non-critical JavaScript and inline critical above-the-fold CSS.",
    ],
    codeExample: `<link rel="preload" as="image" href="/hero.webp" fetchpriority="high" />`,
    verificationSteps: [
      "Re-run LaunchLens or Lighthouse in Incognito mode.",
      "Confirm laboratory LCP drops below 2,500 ms.",
    ],
  },
  "perf-cls-high": {
    title: "Cumulative Layout Shift (CLS) exceeds threshold",
    explanation:
      "Visible elements shifted position unexpectedly during page load (CLS > 0.1).",
    visitorImpact:
      "Users may misclick buttons or lose their reading position as content jumps around.",
    technicalImpact:
      "Missing image/iframe dimensions, late-loading web fonts, or dynamically injected banners cause layout recalculations.",
    fixInstructions: [
      "Add explicit width and height attributes (or CSS aspect-ratio) to all images, videos, and embeds.",
      "Reserve space for dynamic banners or skeletons before content arrives.",
      "Use font-display: swap with matched fallback font metrics.",
    ],
    codeExample: `<img src="/banner.webp" width="1200" height="630" alt="Product preview" />`,
    verificationSteps: [
      "Throttle network to Fast 3G in DevTools and reload.",
      "Verify CLS is <= 0.10 in LaunchLens or Chrome Performance panel.",
    ],
  },
  "perf-tbt-high": {
    title: "High Total Blocking Time (TBT)",
    explanation:
      "Long JavaScript tasks blocked the main thread during page load (TBT > 200 ms).",
    visitorImpact:
      "Clicks, taps, and scrolling feel unresponsive while the browser is busy executing scripts.",
    technicalImpact:
      "Large JS bundles or heavy synchronous hydration delay interactivity.",
    fixInstructions: [
      "Code-split heavy routes and lazy-load non-critical widgets.",
      "Remove unused third-party scripts or load them with defer/async.",
    ],
    verificationSteps: [
      "Inspect Long Tasks in Chrome DevTools Performance tab.",
      "Re-run LaunchLens and confirm TBT is under 200 ms.",
    ],
  },

  // Accessibility
  "a11y-image-alt": {
    title: "Images missing alternative text",
    explanation:
      "One or more <img> elements lack an alt attribute, leaving screen readers without a text equivalent.",
    visitorImpact:
      "Blind and low-vision visitors using screen readers cannot understand the image's content or purpose.",
    technicalImpact:
      "Violates WCAG 2.2 Success Criterion 1.1.1 (Non-text Content).",
    fixInstructions: [
      "Add a concise, descriptive alt attribute to informative images.",
      'Use an empty alt="" attribute for purely decorative images.',
    ],
    codeExample: `<img src="/dashboard.png" alt="LaunchLens quality report showing category scores" />`,
    verificationSteps: [
      "Inspect the flagged element in DOM DevTools to confirm alt is present.",
      "Re-run LaunchLens accessibility checks.",
    ],
  },
  "a11y-form-label": {
    title: "Form controls missing accessible labels",
    explanation:
      "Input, select, or textarea controls do not have a programmatically associated <label>, aria-label, or aria-labelledby.",
    visitorImpact:
      "Screen reader and voice-control users cannot tell what information a form field expects.",
    technicalImpact:
      "Violates WCAG 2.2 Success Criterion 1.3.1 and 4.1.2.",
    fixInstructions: [
      "Associate a visible <label for='id'> with every form control.",
      "If a visible label is not appropriate, provide aria-label or aria-labelledby.",
    ],
    codeExample: `<label for="website-url">Website URL</label>\n<input id="website-url" type="url" name="url" required />`,
    verificationSteps: [
      "Check the Accessibility tree in Chrome DevTools to confirm the control has a computed Name.",
      "Re-run LaunchLens to verify the violation is resolved.",
    ],
  },
  "a11y-html-lang": {
    title: "Document <html> element missing lang attribute",
    explanation:
      "The root <html> tag does not declare a valid primary language (e.g., lang='en').",
    visitorImpact:
      "Screen readers may pronounce page content using the wrong language rules and accent.",
    technicalImpact:
      "Violates WCAG 2.2 Success Criterion 3.1.1 (Language of Page).",
    fixInstructions: [
      "Add a valid BCP 47 language attribute to the root <html> element.",
    ],
    codeExample: `<html lang="en">`,
    verificationSteps: [
      "View page source or DOM root and confirm <html lang='...'> is present.",
    ],
  },
  "a11y-color-contrast": {
    title: "Insufficient text color contrast",
    explanation:
      "Text and background color combinations do not meet WCAG AA minimum contrast ratios (4.5:1 normal text, 3:1 large text).",
    visitorImpact:
      "Users with low vision, color blindness, or bright-sunlight screens struggle to read the text.",
    technicalImpact:
      "Violates WCAG 2.2 Success Criterion 1.4.3 (Contrast Minimum).",
    fixInstructions: [
      "Darken foreground text or lighten/darken background surfaces to achieve >= 4.5:1 contrast.",
      "Avoid low-opacity gray text on light backgrounds.",
    ],
    verificationSteps: [
      "Use Chrome DevTools Color Picker contrast ratio indicator.",
      "Re-run LaunchLens to confirm contrast violations are cleared.",
    ],
  },
  "a11y-heading-order": {
    title: "Heading levels are skipped or unordered",
    explanation:
      "Headings jump levels (e.g., <h1> directly to <h3>) or multiple/missing <h1> elements disrupt document outline.",
    visitorImpact:
      "Screen reader users who navigate by headings can become disoriented about page hierarchy.",
    technicalImpact:
      "Weakens semantic structure and WCAG 2.2 1.3.1 compliance.",
    fixInstructions: [
      "Use one primary <h1> per page and nest <h2>, <h3>, <h4> sequentially without skipping levels.",
      "Use CSS classes for visual sizing instead of choosing heading tags for font size.",
    ],
    verificationSteps: [
      "Inspect the heading outline in browser DevTools or an accessibility extension.",
    ],
  },

  // SEO
  "seo-missing-title": {
    title: "Page is missing a <title> tag",
    explanation: "The document <head> has no <title> element or it is empty.",
    visitorImpact:
      "Browser tabs, bookmarks, and search snippets display raw URLs instead of a clear page name.",
    technicalImpact:
      "Search engines and social previews lack a primary page title signal.",
    fixInstructions: [
      "Add a unique, descriptive <title> (ideally 30-60 characters) inside <head>.",
    ],
    codeExample: `<title>LaunchLens — Website Quality Intelligence</title>`,
    verificationSteps: [
      "Check document.title in DevTools console or re-run LaunchLens.",
    ],
  },
  "seo-missing-meta-description": {
    title: "Missing meta description",
    explanation:
      "No <meta name='description'> tag was found in the document <head>.",
    visitorImpact:
      "Search results and link previews may pull arbitrary body text instead of a clear summary.",
    technicalImpact:
      "Reduces control over how the page is summarized in search and social cards.",
    fixInstructions: [
      "Add a concise, accurate <meta name='description'> tag (around 120-160 characters).",
    ],
    codeExample: `<meta name="description" content="Audit performance, accessibility, SEO, mobile layout, and security headers with actionable fixes." />`,
    verificationSteps: [
      "Inspect <head> in page source and re-run LaunchLens.",
    ],
  },
  "seo-missing-canonical": {
    title: "Missing canonical URL link",
    explanation:
      "The page does not specify a <link rel='canonical'> URL in <head>.",
    visitorImpact:
      "Shared links with tracking parameters may be treated as separate pages by crawlers.",
    technicalImpact:
      "Without a canonical URL, search engines must guess which URL variant is authoritative.",
    fixInstructions: [
      "Add an absolute <link rel='canonical' href='https://...' /> tag pointing to the preferred URL.",
    ],
    codeExample: `<link rel="canonical" href="https://example.com/pricing" />`,
    verificationSteps: [
      "Verify <link rel='canonical'> exists in <head> with an absolute HTTPS URL.",
    ],
  },
  "seo-missing-opengraph": {
    title: "Incomplete Open Graph metadata",
    explanation:
      "One or more core Open Graph tags (og:title, og:description, og:image) are missing.",
    visitorImpact:
      "Links shared on Slack, Discord, X, or LinkedIn appear as plain text without a rich preview card.",
    technicalImpact:
      "Social crawlers fall back to guessing titles and thumbnails.",
    fixInstructions: [
      "Add og:title, og:description, and og:image meta tags in <head>.",
    ],
    codeExample: `<meta property="og:title" content="LaunchLens" />\n<meta property="og:description" content="Know your website is ready before launch." />\n<meta property="og:image" content="https://example.com/og.png" />`,
    verificationSteps: [
      "Inspect <head> for og:title, og:description, and og:image and re-run LaunchLens.",
    ],
  },

  // Links
  "links-broken-internal": {
    title: "Broken internal link detected",
    explanation:
      "An internal link on the page returned an HTTP 4xx/5xx error or failed to load.",
    visitorImpact:
      "Visitors clicking this link hit a dead-end error page, eroding trust and blocking user flows.",
    technicalImpact:
      "Indicates missing routes, stale href paths, or misconfigured server redirects.",
    fixInstructions: [
      "Update the href to point to the valid route, or restore the missing page/redirect.",
    ],
    verificationSteps: [
      "Click the link or curl -I the target URL and confirm HTTP 200 OK.",
    ],
  },
  "links-broken-external": {
    title: "Broken external link detected",
    explanation:
      "An outbound link returned an HTTP error or could not be reached.",
    visitorImpact:
      "Visitors following external references encounter dead pages or timeouts.",
    technicalImpact:
      "External resources may have moved, expired, or blocked automated requests.",
    fixInstructions: [
      "Verify the external URL in a browser; update to the new canonical URL or remove the dead link.",
    ],
    verificationSteps: [
      "Open the URL in a browser and confirm it loads with HTTP 200.",
    ],
    manualReviewRequired: true,
  },
  "links-redirect-chain": {
    title: "Redirect chain or loop detected",
    explanation:
      "A link traverses multiple redirects or enters a redirect loop before resolving.",
    visitorImpact:
      "Adds unnecessary latency on mobile networks or fails completely if a loop occurs.",
    technicalImpact:
      "Multiple 301/302 hops waste round-trips and can break crawlers.",
    fixInstructions: [
      "Point the link directly to the final destination URL.",
      "Audit server/CDN redirect rules to eliminate loops.",
    ],
    verificationSteps: [
      "Run curl -IL <url> and confirm at most one redirect hop to 200 OK.",
    ],
  },
  "links-inconclusive": {
    title: "Link check was inconclusive (timeout or rate limit)",
    explanation:
      "The destination timed out or returned HTTP 429 Too Many Requests, so LaunchLens could not confirm whether the link is broken.",
    visitorImpact:
      "Visitors may experience slow responses if the target server is overloaded.",
    technicalImpact:
      "Automated bots are occasionally rate-limited or throttled by third-party CDNs.",
    fixInstructions: [
      "Open the URL manually in a browser to verify it loads reliably.",
    ],
    verificationSteps: [
      "Confirm the link loads with HTTP 200 in a standard browser session.",
    ],
    manualReviewRequired: true,
  },

  // Mobile
  "mobile-missing-viewport": {
    title: "Missing or invalid mobile viewport meta tag",
    explanation:
      "The page lacks <meta name='viewport' content='width=device-width, initial-scale=1'>.",
    visitorImpact:
      "Mobile browsers render the desktop layout zoomed out, making text tiny and buttons hard to tap.",
    technicalImpact:
      "Breaks responsive CSS media queries on mobile viewports.",
    fixInstructions: [
      "Add the standard viewport meta tag in <head> without disabling user zoom.",
    ],
    codeExample: `<meta name="viewport" content="width=device-width, initial-scale=1" />`,
    verificationSteps: [
      "Open Chrome DevTools Device Toolbar (375px width) and confirm the page scales to device width.",
    ],
  },
  "mobile-horizontal-overflow": {
    title: "Horizontal overflow on mobile viewport",
    explanation:
      "Page content extends wider than the 390px mobile viewport, causing horizontal scrolling.",
    visitorImpact:
      "Mobile users have to pan sideways to read text or reach buttons, creating a broken mobile experience.",
    technicalImpact:
      "Usually caused by fixed-width elements, unclipped tables/code blocks, or negative margins.",
    fixInstructions: [
      "Replace fixed pixel widths with max-width: 100% or responsive flex/grid tracks.",
      "Wrap wide tables or preformatted blocks in overflow-x: auto containers.",
    ],
    codeExample: `img, video, table { max-width: 100%; }`,
    verificationSteps: [
      "Test at 375x812 and 390x844 in DevTools and verify document.documentElement.scrollWidth <= window.innerWidth.",
    ],
  },
  "mobile-small-text": {
    title: "Body text too small on mobile",
    explanation:
      "Computed font size on body text elements is below 12px on mobile.",
    visitorImpact:
      "Mobile visitors must pinch-to-zoom to read content comfortably.",
    technicalImpact:
      "Fails mobile readability baselines.",
    fixInstructions: [
      "Set base body font-size to at least 16px (1rem) and keep secondary text >= 12px.",
    ],
    verificationSteps: [
      "Inspect computed font-size in DevTools mobile view.",
    ],
  },

  // Security
  "sec-no-https": {
    title: "Site is not served over HTTPS",
    explanation:
      "The page was served over unencrypted HTTP instead of HTTPS.",
    visitorImpact:
      "Traffic can be intercepted or tampered with on public networks, and browsers mark the site 'Not Secure'.",
    technicalImpact:
      "Modern browser APIs (clipboard, geolocation, service workers) are disabled without HTTPS.",
    fixInstructions: [
      "Provision a TLS certificate (e.g., Let's Encrypt / Cloudflare) and redirect all HTTP traffic to HTTPS.",
    ],
    verificationSteps: [
      "Load http:// URL and confirm it 301 redirects to https:// with a valid certificate.",
    ],
  },
  "sec-missing-hsts": {
    title: "Missing Strict-Transport-Security (HSTS) header",
    explanation:
      "The HTTPS response did not include a Strict-Transport-Security header.",
    visitorImpact:
      "First-time or returning visitors could be downgraded to HTTP on hostile networks.",
    technicalImpact:
      "Browsers will not automatically enforce HTTPS-only connections for the domain.",
    fixInstructions: [
      "Configure your web server or CDN to send Strict-Transport-Security: max-age=31536000; includeSubDomains.",
    ],
    codeExample: `Strict-Transport-Security: max-age=31536000; includeSubDomains`,
    verificationSteps: [
      "Inspect response headers in DevTools Network tab or curl -I.",
    ],
  },
  "sec-missing-csp": {
    title: "Missing Content-Security-Policy (CSP) header",
    explanation:
      "No Content-Security-Policy HTTP header was observed on the document response.",
    visitorImpact:
      "Increases exposure to cross-site scripting (XSS) and unauthorized third-party script injection.",
    technicalImpact:
      "Browsers have no allowlist restricting script, style, or frame sources.",
    fixInstructions: [
      "Define a Content-Security-Policy header restricting script-src, object-src 'none', and frame-ancestors.",
      "Start with Content-Security-Policy-Report-Only if migrating an existing app.",
    ],
    codeExample: `Content-Security-Policy: default-src 'self'; object-src 'none'; frame-ancestors 'self'`,
    verificationSteps: [
      "Check response headers and ensure no CSP violations appear in the browser console.",
    ],
    manualReviewRequired: true,
  },
  "sec-missing-xcto": {
    title: "Missing X-Content-Type-Options: nosniff header",
    explanation:
      "The response does not include X-Content-Type-Options: nosniff.",
    visitorImpact:
      "Browsers might MIME-sniff uploaded or misconfigured files as executable scripts.",
    technicalImpact:
      "Weakens defense-in-depth against MIME-confusion attacks.",
    fixInstructions: [
      "Add X-Content-Type-Options: nosniff to all HTTP responses.",
    ],
    codeExample: `X-Content-Type-Options: nosniff`,
    verificationSteps: [
      "Verify X-Content-Type-Options: nosniff in response headers.",
    ],
  },
  "sec-missing-referrer-policy": {
    title: "Missing Referrer-Policy header",
    explanation:
      "The response does not specify a Referrer-Policy header.",
    visitorImpact:
      "Full page URLs (including query parameters) may leak to third-party sites when users click outbound links.",
    technicalImpact:
      "Relies on browser defaults rather than an explicit privacy policy.",
    fixInstructions: [
      "Set Referrer-Policy: strict-origin-when-cross-origin (or no-referrer) in server headers.",
    ],
    codeExample: `Referrer-Policy: strict-origin-when-cross-origin`,
    verificationSteps: [
      "Inspect response headers in DevTools Network tab.",
    ],
  },
  "sec-missing-permissions-policy": {
    title: "Missing Permissions-Policy header",
    explanation:
      "The response does not declare a Permissions-Policy header restricting sensitive browser features.",
    visitorImpact:
      "Embedded third-party frames could request camera, microphone, or geolocation access unless restricted.",
    technicalImpact:
      "Reduces defense-in-depth for embedded content.",
    fixInstructions: [
      "Add a Permissions-Policy header disabling unused browser features.",
    ],
    codeExample: `Permissions-Policy: camera=(), microphone=(), geolocation=()`,
    verificationSteps: [
      "Verify Permissions-Policy in HTTP response headers.",
    ],
  },
  "sec-weak-cookie-attributes": {
    title: "Observable cookies missing recommended security attributes",
    explanation:
      "One or more Set-Cookie headers observed on the response omit Secure, HttpOnly, or SameSite attributes.",
    visitorImpact:
      "Session or preference cookies may be exposed to cross-site requests or client-side scripts if sensitive.",
    technicalImpact:
      "Cookies without HttpOnly, Secure, or SameSite weaken session-hijacking and CSRF defenses.",
    fixInstructions: [
      "Set Secure, HttpOnly, and SameSite=Lax (or Strict) on session and authentication cookies.",
    ],
    codeExample: `Set-Cookie: session=abc; Path=/; HttpOnly; Secure; SameSite=Lax`,
    verificationSteps: [
      "Inspect Set-Cookie response headers in DevTools Network tab or curl -I.",
    ],
    manualReviewRequired: true,
  },
  "seo-invalid-structured-data": {
    title: "Invalid JSON-LD structured data",
    explanation:
      "A <script type='application/ld+json'> block contains malformed JSON that search engines cannot parse.",
    visitorImpact:
      "Rich search snippets (breadcrumbs, product ratings, FAQs) will not render for visitors.",
    technicalImpact: "JSON.parse failed on embedded JSON-LD metadata.",
    fixInstructions: [
      "Fix syntax errors (trailing commas, unquoted keys) in the JSON-LD script block.",
    ],
    verificationSteps: [
      "Validate the JSON-LD block in a JSON validator and re-run LaunchLens.",
    ],
  },
  "seo-missing-structured-data": {
    title: "No JSON-LD structured data detected",
    explanation:
      "The page does not include a <script type='application/ld+json'> structured data block.",
    visitorImpact:
      "Search engines have less explicit context about your organization, article, or product.",
    technicalImpact: "No Schema.org JSON-LD metadata found in document.",
    fixInstructions: [
      "If applicable to your content type, add a valid Schema.org JSON-LD script in <head>.",
    ],
    codeExample: `<script type="application/ld+json">\n{\n  "@context": "https://schema.org",\n  "@type": "WebSite",\n  "name": "Your Site"\n}\n</script>`,
    verificationSteps: ["Inspect page source for application/ld+json and re-run LaunchLens."],
    manualReviewRequired: true,
  },
  "seo-missing-image-alt": {
    title: "Images without alt attributes reduce image context",
    explanation:
      "One or more <img> tags lack an alt attribute, reducing semantic context for search crawlers and assistive tech.",
    visitorImpact:
      "Image search indexing and screen-reader comprehension are degraded.",
    technicalImpact: "<img> elements missing alt attributes.",
    fixInstructions: [
      "Add descriptive alt text to content images, or alt='' for decorative images.",
    ],
    verificationSteps: ["Inspect <img> elements and re-run LaunchLens."],
  },
  "mobile-clipped-content": {
    title: "Potentially clipped content on responsive viewports",
    explanation:
      "An element with overflow: hidden has content wider than its container, which may clip text or controls.",
    visitorImpact:
      "Visitors on narrow screens may see cut-off headings, buttons, or data tables.",
    technicalImpact: "Element scrollWidth exceeds clientWidth inside an overflow-hidden container.",
    fixInstructions: [
      "Allow text wrapping or replace overflow: hidden with overflow-x: auto for wide tables/code blocks.",
    ],
    verificationSteps: [
      "Inspect the flagged element at 320px and 375px in Chrome DevTools Device Toolbar.",
    ],
  },
  "links-blocked-redirect": {
    title: "Link redirects to a blocked network destination",
    explanation:
      "An outbound or internal link redirected to an address blocked by LaunchLens SSRF safety controls (such as loopback, private, link-local, or reserved IP space).",
    visitorImpact:
      "Visitors cannot reach private or internal destinations from the public web, and the link may be misconfigured.",
    technicalImpact:
      "Redirect chains pointing to non-public addresses break link resolution and are halted before navigation for security.",
    fixInstructions: [
      "Inspect the server or CMS redirect rule for the source link and ensure it targets a valid public HTTPS URL.",
      "Remove any accidental localhost, staging, or internal network URLs from public-facing pages.",
    ],
    verificationSteps: [
      "Use `curl -IL` in a safe environment to confirm the redirect resolves to an intended public URL.",
      "Re-run LaunchLens to verify the finding no longer triggers.",
    ],
    manualReviewRequired: true,
  },
  "a11y-aria-required-children": {
    title: "ARIA roles missing required child roles",
    explanation:
      "An element uses an ARIA container role (such as `tree`, `tablist`, `menu`, or `list`) without containing the child roles required by the WAI-ARIA specification.",
    visitorImpact:
      "Screen readers may announce broken widget structures or omit items during keyboard navigation.",
    technicalImpact:
      "Violates WAI-ARIA required owned elements and WCAG 2.2 Success Criterion 1.3.1 (Info and Relationships).",
    fixInstructions: [
      "Ensure the container directly owns the child roles required for its ARIA role (e.g., `role=\"tree\"` expects `role=\"treeitem\"` or `role=\"group\"`; `role=\"tablist\"` expects `role=\"tab\"`).",
      "If the component is standard site navigation rather than an interactive desktop-style widget, prefer removing the ARIA widget role and using native `<nav>`, `<ul>`, and `<li>` elements.",
    ],
    codeExample: `<ul role="tree">\n  <li role="treeitem">Item 1</li>\n  <li role="treeitem">Item 2</li>\n</ul>`,
    verificationSteps: [
      "Inspect the Accessibility Tree in Chrome DevTools to confirm required child roles are owned by the parent role.",
      "Re-run LaunchLens to verify the violation is resolved.",
    ],
  },
  "a11y-aria-required-parent": {
    title: "ARIA roles missing required parent roles",
    explanation:
      "An element declares a child ARIA role (such as `treeitem`, `tab`, `menuitem`, or `listitem`) without being enclosed by its required parent role.",
    visitorImpact:
      "Assistive technologies cannot convey item count, hierarchy, or navigation context for these controls.",
    technicalImpact:
      "Violates WAI-ARIA required context roles and WCAG 2.2 Success Criterion 1.3.1 (Info and Relationships).",
    fixInstructions: [
      "Wrap the element inside the parent role required by WAI-ARIA (e.g., `role=\"treeitem\"` inside `role=\"tree\"` or `role=\"group\"`; `role=\"tab\"` inside `role=\"tablist\"`).",
      "Alternatively, replace custom ARIA widget roles with native semantic HTML (`<ul>`/`<li>`, `<button>`, `<a>`) when complex keyboard patterns are not needed.",
    ],
    codeExample: `<ul role="menu">\n  <li role="menuitem"><a href="/docs">Docs</a></li>\n</ul>`,
    verificationSteps: [
      "Check the Accessibility Tree in Chrome DevTools to confirm the parent-child role relationship is intact.",
      "Re-run LaunchLens to verify the finding is cleared.",
    ],
  },
  "a11y-target-size": {
    title: "Interactive targets may be too small or crowded",
    explanation:
      "WCAG 2.2 Success Criterion 2.5.8 (Target Size Minimum) requires pointer targets to be at least 24×24 CSS pixels or have sufficient spacing from adjacent targets, unless an exception applies (such as inline links inside a sentence, user-agent controls, or essential sizing).",
    visitorImpact:
      "Users with motor impairments, tremors, or touch-screen devices may accidentally activate the wrong adjacent control.",
    technicalImpact:
      "Violates WCAG 2.2 Success Criterion 2.5.8 (Level AA).",
    fixInstructions: [
      "Increase the clickable/tappable area of buttons, icon controls, and compact navigation links to at least 24×24 CSS pixels using `min-width`, `min-height`, or `padding`.",
      "Alternatively, add spacing around undersized targets so a 24px-diameter circle centered on each target does not intersect another target.",
      "Confirm whether flagged links qualify for the inline-text exception before changing prose typography.",
    ],
    codeExample: `.icon-button {\n  min-width: 24px;\n  min-height: 24px;\n  padding: 4px 8px;\n}`,
    verificationSteps: [
      "Measure the rendered hit box and spacing in Chrome DevTools layout overlay.",
      "Re-run LaunchLens and manually review any inline-text links.",
    ],
    manualReviewRequired: true,
  },
  "a11y-nested-interactive": {
    title: "Interactive controls are nested inside one another",
    explanation:
      "One interactive element (such as `<a>`, `<button>`, or `<input>`) is nested inside another interactive control (such as `<summary>`, `<button>`, or `<a>`).",
    visitorImpact:
      "Screen readers may skip or misannounce the inner control, and keyboard/pointer users can experience unpredictable activation.",
    technicalImpact:
      "Violates HTML content model rules and WCAG 2.2 Success Criterion 4.1.2 (Name, Role, Value).",
    fixInstructions: [
      "Move the nested link or button out as a sibling element rather than placing it inside another interactive control.",
      "For `<details>`/`<summary>` menus containing a link, separate the disclosure toggle from the navigation link or keep plain text inside `<summary>`.",
    ],
    codeExample: `<div class="nav-row">\n  <a href="/docs/html">HTML</a>\n  <button type="button" aria-expanded="false">Toggle submenu</button>\n</div>`,
    verificationSteps: [
      "Tab through the control with a keyboard and confirm each interactive action receives distinct focus.",
      "Re-run LaunchLens to verify the nested-interactive finding is gone.",
    ],
  },
  "a11y-list": {
    title: "List elements contain invalid direct children",
    explanation:
      "A `<ul>` or `<ol>` element directly contains nodes other than `<li>`, `<script>`, or `<template>` (such as `<div>`, `<a>`, or `<span>`).",
    visitorImpact:
      "Screen readers cannot accurately announce list item counts or allow users to step between list items cleanly.",
    technicalImpact:
      "Violates HTML list content model and WCAG 2.2 Success Criterion 1.3.1 (Info and Relationships).",
    fixInstructions: [
      "Wrap direct child elements inside `<li>` elements, or move non-item headings/wrappers outside the `<ul>`/`<ol>`.",
      "If the container is not actually a list, replace `<ul>`/`<ol>` with a semantic wrapper such as `<div>` or `<nav>`.",
    ],
    codeExample: `<ul>\n  <li><a href="/about">About</a></li>\n  <li><a href="/contact">Contact</a></li>\n</ul>`,
    verificationSteps: [
      "Inspect the DOM children of the flagged `<ul>`/`<ol>` element.",
      "Re-run LaunchLens to verify the violation no longer triggers.",
    ],
  },
  "a11y-listitem": {
    title: "List item elements are missing a list parent",
    explanation:
      "One or more `<li>` elements are not contained inside a semantic `<ul>`, `<ol>`, or `<menu>` parent element (or their parent's semantics were overridden by an ARIA role).",
    visitorImpact:
      "Assistive technologies cannot announce list structure or item position reliably.",
    technicalImpact:
      "Violates HTML list semantics and WCAG 2.2 Success Criterion 1.3.1 (Info and Relationships).",
    fixInstructions: [
      "Wrap orphaned `<li>` elements inside a `<ul>` or `<ol>` parent without overriding its native list role.",
      "If the parent intentionally uses a non-list ARIA role, replace `<li>` with a `<div>` or match the required ARIA child role.",
    ],
    codeExample: `<ul class="meta-nav">\n  <li><a href="/">Home</a></li>\n</ul>`,
    verificationSteps: [
      "Inspect the parent chain of the flagged `<li>` in DevTools Accessibility Tree.",
      "Re-run LaunchLens to confirm the finding is resolved.",
    ],
  },
  "a11y-label-content-name-mismatch": {
    title: "Accessible name does not match visible label text",
    explanation:
      "An interactive element defines an `aria-label` (or `aria-labelledby`) that omits or contradicts the text visibly displayed on screen.",
    visitorImpact:
      "Speech-input users who speak the visible button or link text (e.g., \"Click Tutorial\") cannot activate the control.",
    technicalImpact:
      "Violates WCAG 2.2 Success Criterion 2.5.3 (Label in Name).",
    fixInstructions: [
      "Ensure the accessible name includes the exact visible text string, ideally at the beginning.",
      "Prefer omitting `aria-label` when the visible text already describes the control clearly.",
    ],
    codeExample: `<a href="/learn">Take the Tutorial</a>`,
    verificationSteps: [
      "Compare the element's visible text with its computed Name in Chrome DevTools Accessibility tab.",
      "Re-run LaunchLens to confirm the mismatch is resolved.",
    ],
  },
  "a11y-link-in-text-block": {
    title: "Inline links rely only on color to stand out",
    explanation:
      "Links inside surrounding body text lack a non-color visual distinction (such as an underline or border) and may have insufficient contrast against neighboring text.",
    visitorImpact:
      "Users with color vision deficiencies or low contrast perception may fail to recognize that text is clickable.",
    technicalImpact:
      "Violates WCAG 2.2 Success Criterion 1.4.1 (Use of Color).",
    fixInstructions: [
      "Add a clear non-color cue such as `text-decoration: underline` to links inside text blocks (especially on default and hover/focus states).",
      "Alternatively, ensure at least 3:1 contrast between the link color and surrounding text plus 4.5:1 against the background, and a clear hover/focus cue.",
    ],
    codeExample: `main p a {\n  text-decoration: underline;\n  text-underline-offset: 2px;\n}`,
    verificationSteps: [
      "Preview the page in grayscale or DevTools Rendering → Emulate vision deficiencies.",
      "Re-run LaunchLens to verify the finding is cleared.",
    ],
  },
  "a11y-aria-valid-attr-value": {
    title: "ARIA attribute contains an invalid value",
    explanation:
      "An element specifies an `aria-*` attribute whose value is malformed, empty, or references an element ID that does not exist in the current DOM (for example `aria-controls=\"missing-id\"`).",
    visitorImpact:
      "Screen readers may ignore the attribute or fail to expose the relationship between a control and the region it updates.",
    technicalImpact:
      "Violates WAI-ARIA attribute value constraints and WCAG 2.2 Success Criterion 4.1.2 (Name, Role, Value).",
    fixInstructions: [
      "Verify the attribute value matches the WAI-ARIA allowed token list, boolean (`true`/`false`), or existing DOM element ID(s).",
      "For custom elements or lazy-rendered drawers/sidebars, ensure the referenced ID exists in the same light DOM tree before setting `aria-controls` / `aria-labelledby`, or omit the attribute until the target mounts.",
    ],
    codeExample: `<button type="button" aria-expanded="false" aria-controls="main-sidebar">Toggle sidebar</button>\n<aside id="main-sidebar">...</aside>`,
    verificationSteps: [
      "Inspect the flagged `aria-*` attribute and verify any referenced ID exists via `document.getElementById(...)`.",
      "Re-run LaunchLens to confirm the violation is resolved.",
    ],
    manualReviewRequired: true,
  },
};

export function normalizeIssueToFinding(raw: RawIssue): Finding {
  const template = RULE_TEMPLATES[raw.ruleId];
  if (template) {
    return {
      id: randomUUID(),
      ruleId: raw.ruleId,
      category: raw.category,
      severity: raw.severity,
      title: raw.title ?? template.title,
      explanation: raw.customExplanation ?? template.explanation,
      affectedUrl: raw.affectedUrl,
      evidence: raw.evidence,
      visitorImpact: template.visitorImpact,
      technicalImpact: template.technicalImpact,
      fixInstructions: template.fixInstructions,
      codeExample: template.codeExample,
      verificationSteps: template.verificationSteps,
      confidence: raw.confidence ?? "high",
      manualReviewRequired: raw.manualReviewRequired ?? template.manualReviewRequired ?? false,
      selector: raw.selector,
    };
  }

  // Fallback for dynamic rules (e.g., axe-core rule IDs not explicitly templated)
  return {
    id: randomUUID(),
    ruleId: raw.ruleId,
    category: raw.category,
    severity: raw.severity,
    title: raw.title ?? `Audit finding: ${raw.ruleId}`,
    explanation:
      raw.customExplanation ??
      `Automated audit detected an issue matching rule "${raw.ruleId}".`,
    affectedUrl: raw.affectedUrl,
    evidence: raw.evidence,
    visitorImpact:
      "Visitors relying on assistive technology, standard browsers, or mobile devices may experience degraded usability.",
    technicalImpact: `Fails deterministic or standards-based check (${raw.ruleId}).`,
    fixInstructions: [
      "Inspect the affected element or header shown in the evidence.",
      "Apply the standards-compliant fix and re-test the affected URL.",
    ],
    verificationSteps: [
      "Verify the fix in browser DevTools.",
      "Re-run LaunchLens to confirm the finding no longer triggers.",
    ],
    confidence: raw.confidence ?? "medium",
    manualReviewRequired: raw.manualReviewRequired ?? false,
    selector: raw.selector,
  };
}
