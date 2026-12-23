import { defaultTreeAdapter, parse, type DefaultTreeAdapterTypes } from "parse5";
import type { RawIssue } from "@launchlens/recommendation-engine";

export interface SeoAuditResult {
  title: string | null;
  issues: RawIssue[];
  internalLinks: string[];
  allLinks: string[];
}

type ElementNode = DefaultTreeAdapterTypes.Element;
type ParentNode = DefaultTreeAdapterTypes.ParentNode;
type Node = DefaultTreeAdapterTypes.Node;

function isTemplateNode(node: ElementNode): node is DefaultTreeAdapterTypes.Template {
  return node.tagName === "template" && "content" in node && Boolean(node.content);
}

function traverseElements(root: ParentNode, visit: (el: ElementNode) => void): void {
  const visited = new Set<Node>();
  const stack: Node[] = [...root.childNodes].reverse();

  while (stack.length > 0) {
    const node = stack.pop();
    if (!node || visited.has(node)) continue;
    visited.add(node);

    if (defaultTreeAdapter.isElementNode(node)) {
      visit(node);
      if (isTemplateNode(node)) {
        for (let i = node.content.childNodes.length - 1; i >= 0; i--) {
          const child = node.content.childNodes[i];
          if (child) stack.push(child);
        }
      }
      for (let i = node.childNodes.length - 1; i >= 0; i--) {
        const child = node.childNodes[i];
        if (child) stack.push(child);
      }
    }
  }
}

function getAttr(el: ElementNode, name: string): string | undefined {
  const lower = name.toLowerCase();
  return el.attrs.find((a) => a.name.toLowerCase() === lower)?.value;
}

function getTextContent(root: ParentNode): string {
  const chunks: string[] = [];
  const stack: Node[] = [...root.childNodes].reverse();

  while (stack.length > 0) {
    const node = stack.pop();
    if (!node) continue;
    if (defaultTreeAdapter.isTextNode(node)) {
      chunks.push(node.value);
    } else if (defaultTreeAdapter.isElementNode(node)) {
      if (isTemplateNode(node)) {
        for (let i = node.content.childNodes.length - 1; i >= 0; i--) {
          const child = node.content.childNodes[i];
          if (child) stack.push(child);
        }
      }
      for (let i = node.childNodes.length - 1; i >= 0; i--) {
        const child = node.childNodes[i];
        if (child) stack.push(child);
      }
    }
  }

  return chunks.join("");
}

export function runSeoAudit(html: string, pageUrl: string): SeoAuditResult {
  const document = parse(html);
  const issues: RawIssue[] = [];
  const baseUrl = new URL(pageUrl);

  let firstTitleEl: ElementNode | undefined;
  let firstMetaDescription: string | undefined;
  let hasMetaDescription = false;
  let firstCanonical: string | undefined;
  let hasCanonical = false;
  let firstRobots: string | undefined;
  let hasRobots = false;
  let ogTitle: string | undefined;
  let hasOgTitle = false;
  let ogDesc: string | undefined;
  let hasOgDesc = false;
  let ogImage: string | undefined;
  let hasOgImage = false;
  let firstHtmlEl: ElementNode | undefined;
  const ldJsonScripts: ElementNode[] = [];
  let missingAltImages = 0;
  let firstMissingAltSelector: string | undefined;
  const headings: Array<{ level: number; text: string; selector: string }> = [];
  const anchorHrefs: string[] = [];

  traverseElements(document, (el) => {
    const tag = el.tagName.toLowerCase();

    if (tag === "html" && !firstHtmlEl) {
      firstHtmlEl = el;
    } else if (tag === "title" && !firstTitleEl) {
      firstTitleEl = el;
    } else if (tag === "meta") {
      const nameAttr = getAttr(el, "name")?.trim().toLowerCase();
      const propAttr = getAttr(el, "property")?.trim().toLowerCase();
      const content = getAttr(el, "content");

      if (nameAttr === "description" && !hasMetaDescription) {
        hasMetaDescription = true;
        firstMetaDescription = content;
      } else if (nameAttr === "robots" && !hasRobots) {
        hasRobots = true;
        firstRobots = content;
      }

      if (propAttr === "og:title" && !hasOgTitle) {
        hasOgTitle = true;
        ogTitle = content?.trim();
      } else if (propAttr === "og:description" && !hasOgDesc) {
        hasOgDesc = true;
        ogDesc = content?.trim();
      } else if (propAttr === "og:image" && !hasOgImage) {
        hasOgImage = true;
        ogImage = content?.trim();
      }
    } else if (tag === "link") {
      const relTokens = (getAttr(el, "rel") ?? "")
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean);
      if (relTokens.includes("canonical") && !hasCanonical) {
        hasCanonical = true;
        firstCanonical = getAttr(el, "href");
      }
    } else if (tag === "script") {
      const scriptMime = (getAttr(el, "type") ?? "").split(";")[0]?.trim().toLowerCase();
      if (scriptMime === "application/ld+json") {
        ldJsonScripts.push(el);
      }
    } else if (tag === "img") {
      if (getAttr(el, "alt") === undefined) {
        missingAltImages += 1;
        if (missingAltImages === 1) {
          const idAttr = getAttr(el, "id")?.trim();
          const classAttr = getAttr(el, "class")?.trim();
          if (idAttr) {
            firstMissingAltSelector = `img#${idAttr.slice(0, 64)}`;
          } else if (classAttr) {
            const classes = classAttr
              .split(/\s+/)
              .filter((c) => c && c.length <= 40)
              .slice(0, 3)
              .map((c) => `.${c}`)
              .join("");
            if (classes) firstMissingAltSelector = `img${classes}`.slice(0, 120);
          }
        }
      }
    } else if (
      tag === "h1" ||
      tag === "h2" ||
      tag === "h3" ||
      tag === "h4" ||
      tag === "h5" ||
      tag === "h6"
    ) {
      const level = Number.parseInt(tag.slice(1), 10);
      if (!Number.isNaN(level)) {
        const headingText = getTextContent(el).replace(/\s+/g, " ").trim().slice(0, 60);
        const idAttr = getAttr(el, "id")?.trim();
        const selector = idAttr ? `${tag}#${idAttr.slice(0, 64)}` : tag;
        headings.push({ level, text: headingText, selector });
      }
    } else if (tag === "a") {
      const href = getAttr(el, "href");
      if (href !== undefined) {
        anchorHrefs.push(href);
      }
    }
  });

  const titleText = firstTitleEl ? getTextContent(firstTitleEl).trim() : "";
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

  const metaDescription = firstMetaDescription?.trim() ?? "";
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

  const canonical = firstCanonical?.trim() ?? "";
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

  const robots = firstRobots?.toLowerCase() ?? "";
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
  const htmlLang = (firstHtmlEl ? getAttr(firstHtmlEl, "lang") : undefined)?.trim() ?? "";
  if (!htmlLang) {
    issues.push({
      ruleId: "a11y-html-lang",
      category: "accessibility",
      severity: "medium",
      affectedUrl: pageUrl,
      evidence: "Root <html> element is missing a lang attribute.",
      selector: "html",
    });
  }

  // Structured data (JSON-LD)
  if (ldJsonScripts.length === 0) {
    issues.push({
      ruleId: "seo-missing-structured-data",
      category: "seo",
      severity: "info",
      affectedUrl: pageUrl,
      evidence: 'No <script type="application/ld+json"> structured data found.',
    });
  } else {
    ldJsonScripts.forEach((el, idx) => {
      const rawJson = getTextContent(el).trim();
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
  if (missingAltImages > 0) {
    issues.push({
      ruleId: "seo-missing-image-alt",
      category: "seo",
      severity: "medium",
      affectedUrl: pageUrl,
      evidence: `${missingAltImages} <img> element(s) are missing an alt attribute.`,
      // Only attach an element-level selector when a single image lacks alt so
      // cross-category deduplication never suppresses unrelated images.
      ...(missingAltImages === 1 && firstMissingAltSelector
        ? { selector: firstMissingAltSelector }
        : {}),
    });
  }

  // Heading hierarchy check
  const h1Count = headings.filter((h) => h.level === 1).length;
  let skippedTransition:
    | {
        prev: { level: number; text: string; selector: string };
        curr: { level: number; text: string; selector: string };
      }
    | undefined;
  for (let i = 1; i < headings.length; i++) {
    const prev = headings[i - 1];
    const curr = headings[i];
    if (prev && curr && curr.level > prev.level + 1) {
      skippedTransition = { prev, curr };
      break;
    }
  }
  if (h1Count === 0 || skippedTransition) {
    const evidence =
      h1Count === 0
        ? "No <h1> heading found on the page."
        : (() => {
            const p = skippedTransition!.prev;
            const c = skippedTransition!.curr;
            const pLabel = p.text ? `h${p.level} ("${p.text}")` : `h${p.level}`;
            const cLabel = c.text ? `h${c.level} ("${c.text}")` : `h${c.level}`;
            return `Heading level skipped: ${pLabel} -> ${cLabel}.`;
          })();
    issues.push({
      ruleId: "a11y-heading-order",
      category: "accessibility",
      severity: "medium",
      affectedUrl: pageUrl,
      evidence,
      selector: skippedTransition?.curr.selector,
    });
  }

  // Collect links
  const internalSet = new Set<string>();
  const allSet = new Set<string>();

  for (const raw of anchorHrefs) {
    const rawHref = raw.trim();
    if (!rawHref) continue;
    if (
      rawHref.startsWith("#") ||
      rawHref.startsWith("mailto:") ||
      rawHref.startsWith("tel:") ||
      rawHref.startsWith("javascript:")
    ) {
      continue;
    }
    try {
      const resolved = new URL(rawHref, baseUrl);
      if (resolved.protocol !== "http:" && resolved.protocol !== "https:") continue;
      resolved.hash = "";
      const hrefStr = resolved.toString();
      allSet.add(hrefStr);
      if (resolved.origin === baseUrl.origin) {
        internalSet.add(hrefStr);
      }
    } catch {
      // Ignore malformed hrefs
    }
  }

  return {
    title: titleText || null,
    issues,
    internalLinks: Array.from(internalSet),
    allLinks: Array.from(allSet),
  };
}
