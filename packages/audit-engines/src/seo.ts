import * as cheerio from "cheerio";
import type { RawIssue } from "@launchlens/recommendation-engine";

export interface SeoAuditResult {
  title: string | null;
  issues: RawIssue[];
  internalLinks: string[];
  allLinks: string[];
}

export function runSeoAudit(html: string, pageUrl: string): SeoAuditResult {
  const $ = cheerio.load(html);
  const issues: RawIssue[] = [];
  const baseUrl = new URL(pageUrl);

  const titleText = $("title").first().text().trim();
  if (!titleText) {
    issues.push({
      ruleId: "seo-missing-title",
      category: "seo",
      severity: "high",
      affectedUrl: pageUrl,
      evidence: "No non-empty <title> element found in <head>.",
      selector: "head > title",
    });
  }

  const metaDescription = $('meta[name="description"]').attr("content")?.trim() ?? "";
  if (!metaDescription) {
    issues.push({
      ruleId: "seo-missing-meta-description",
      category: "seo",
      severity: "medium",
      affectedUrl: pageUrl,
      evidence: 'Missing <meta name="description" content="..."> tag.',
      selector: 'meta[name="description"]',
    });
  }

  const canonical = $('link[rel="canonical"]').attr("href")?.trim() ?? "";
  if (!canonical) {
    issues.push({
      ruleId: "seo-missing-canonical",
      category: "seo",
      severity: "low",
      affectedUrl: pageUrl,
      evidence: 'No <link rel="canonical"> found in <head>.',
      selector: 'link[rel="canonical"]',
    });
  }

  const robots = $('meta[name="robots"]').attr("content")?.toLowerCase() ?? "";
  if (robots.includes("noindex")) {
    issues.push({
      ruleId: "seo-robots-noindex",
      category: "seo",
      severity: "info",
      title: "Page has robots noindex directive",
      affectedUrl: pageUrl,
      evidence: `<meta name="robots" content="${robots}">`,
      customExplanation:
        "This page instructs search engines not to index it. Ensure this is intentional before launch.",
      manualReviewRequired: true,
    });
  }

  const ogTitle = $('meta[property="og:title"]').attr("content")?.trim();
  const ogDesc = $('meta[property="og:description"]').attr("content")?.trim();
  const ogImage = $('meta[property="og:image"]').attr("content")?.trim();
  const missingOg = [
    !ogTitle ? "og:title" : null,
    !ogDesc ? "og:description" : null,
    !ogImage ? "og:image" : null,
  ].filter((x): x is string => Boolean(x));

  if (missingOg.length > 0) {
    issues.push({
      ruleId: "seo-missing-opengraph",
      category: "seo",
      severity: "low",
      affectedUrl: pageUrl,
      evidence: `Missing Open Graph tags: ${missingOg.join(", ")}`,
    });
  }

  // Language attribute
  const htmlLang = $("html").attr("lang")?.trim() ?? "";
  if (!htmlLang) {
    issues.push({
      ruleId: "a11y-html-lang",
      category: "seo",
      severity: "medium",
      affectedUrl: pageUrl,
      evidence: "Root <html> element is missing a lang attribute.",
      selector: "html",
    });
  }

  // Structured data (JSON-LD)
  const ldJsonScripts = $('script[type="application/ld+json"]');
  if (ldJsonScripts.length === 0) {
    issues.push({
      ruleId: "seo-missing-structured-data",
      category: "seo",
      severity: "info",
      affectedUrl: pageUrl,
      evidence: 'No <script type="application/ld+json"> structured data found.',
    });
  } else {
    ldJsonScripts.each((idx, el) => {
      const rawJson = $(el).text().trim();
      if (!rawJson) return;
      try {
        JSON.parse(rawJson);
      } catch {
        issues.push({
          ruleId: "seo-invalid-structured-data",
          category: "seo",
          severity: "medium",
          affectedUrl: pageUrl,
          evidence: `JSON-LD script #${idx + 1} contains invalid JSON.`,
        });
      }
    });
  }

  // Image alt attributes
  let missingAltImages = 0;
  $("img").each((_, el) => {
    if ($(el).attr("alt") === undefined) {
      missingAltImages += 1;
    }
  });
  if (missingAltImages > 0) {
    issues.push({
      ruleId: "seo-missing-image-alt",
      category: "seo",
      severity: "medium",
      affectedUrl: pageUrl,
      evidence: `${missingAltImages} <img> element(s) are missing an alt attribute.`,
    });
  }

  // Heading hierarchy check
  const headings: number[] = [];
  $("h1, h2, h3, h4, h5, h6").each((_, el) => {
    const tag = el.tagName.toLowerCase();
    const level = Number.parseInt(tag.slice(1), 10);
    if (!Number.isNaN(level)) headings.push(level);
  });

  const h1Count = headings.filter((h) => h === 1).length;
  let skippedLevel = false;
  for (let i = 1; i < headings.length; i++) {
    const prev = headings[i - 1] ?? 1;
    const curr = headings[i] ?? 1;
    if (curr > prev + 1) {
      skippedLevel = true;
      break;
    }
  }
  if (h1Count === 0 || skippedLevel) {
    issues.push({
      ruleId: "a11y-heading-order",
      category: "seo",
      severity: "medium",
      affectedUrl: pageUrl,
      evidence:
        h1Count === 0
          ? "No <h1> heading found on the page."
          : `Heading levels skip hierarchy: ${headings.map((h) => `h${h}`).join(" -> ")}`,
    });
  }

  // Collect links
  const internalSet = new Set<string>();
  const allSet = new Set<string>();

  $("a[href]").each((_, el) => {
    const rawHref = $(el).attr("href")?.trim();
    if (!rawHref) return;
    if (
      rawHref.startsWith("#") ||
      rawHref.startsWith("mailto:") ||
      rawHref.startsWith("tel:") ||
      rawHref.startsWith("javascript:")
    ) {
      return;
    }
    try {
      const resolved = new URL(rawHref, baseUrl);
      if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return;
      resolved.hash = "";
      const hrefStr = resolved.toString();
      allSet.add(hrefStr);
      if (resolved.origin === baseUrl.origin) {
        internalSet.add(hrefStr);
      }
    } catch {
      // Ignore malformed hrefs
    }
  });

  return {
    title: titleText || null,
    issues,
    internalLinks: Array.from(internalSet),
    allLinks: Array.from(allSet),
  };
}
