import type { Page } from "playwright";
import type { RawIssue } from "@launchlens/recommendation-engine";

const RESPONSIVE_VIEWPORTS = [
  { width: 320, height: 640, label: "320x640 (small mobile)" },
  { width: 375, height: 812, label: "375x812 (mobile)" },
  { width: 390, height: 844, label: "390x844 (mobile)" },
  { width: 768, height: 1024, label: "768x1024 (tablet)" },
  { width: 1440, height: 900, label: "1440x900 (desktop)" },
] as const;

export async function runMobileAudit(page: Page, pageUrl: string): Promise<RawIssue[]> {
  const issues: RawIssue[] = [];
  const originalViewport = page.viewportSize();

  try {
    const overflowViewports: string[] = [];
    let firstOverflowSelector = "";
    let firstOverflowDetail = "";
    let hasValidViewport = true;
    let viewportContent = "";
    let smallTextCount = 0;
    let clippedSelector = "";
    let clippedDetail = "";

    for (const vp of RESPONSIVE_VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.waitForTimeout(80);

      const checks = await page.evaluate(() => {
        const buildSafeSelector = (el: Element): string => {
          const tag = el.tagName.toLowerCase();
          if (el.id) {
            const safeId = el.id.replace(/\s+/g, "").slice(0, 64);
            return `${tag}#${safeId}`.slice(0, 120);
          }
          const classList = Array.from(el.classList)
            .filter((c) => c && c.length <= 40)
            .slice(0, 3)
            .map((c) => `.${c.replace(/[^a-zA-Z0-9_-]/g, "")}`)
            .filter((c) => c.length > 1)
            .join("");
          if (classList) {
            return `${tag}${classList}`.slice(0, 120);
          }
          const parent = el.parentElement;
          if (parent && parent.tagName) {
            const pTag = parent.tagName.toLowerCase();
            const pId = parent.id ? `#${parent.id.replace(/\s+/g, "").slice(0, 40)}` : "";
            return `${pTag}${pId} > ${tag}`.slice(0, 120);
          }
          return tag;
        };

        const viewportMeta = document.querySelector('meta[name="viewport"]');
        const vpContent = viewportMeta?.getAttribute("content") ?? "";
        const validVp =
          vpContent.includes("width=device-width") || vpContent.includes("initial-scale=");

        const docEl = document.documentElement;
        const scrollWidth = docEl.scrollWidth;
        const innerWidth = window.innerWidth;
        const hasOverflow = scrollWidth > innerWidth + 2;

        let overflowSel = "";
        let overflowDesc = "";
        if (hasOverflow) {
          const candidates = Array.from(document.querySelectorAll("*")).slice(0, 500);
          for (const el of candidates) {
            const rect = el.getBoundingClientRect();
            if (rect.right > innerWidth + 2 && rect.width > 0) {
              overflowSel = buildSafeSelector(el);
              const overflowPx = Math.round(rect.right - innerWidth);
              overflowDesc = `${overflowSel} (right=${Math.round(rect.right)}px > ${innerWidth}px, +${overflowPx}px)`;
              break;
            }
          }
        }

        const isInteractiveOrFocusable = (el: Element): boolean => {
          const tag = el.tagName.toLowerCase();
          if (tag === "button" || tag === "input" || tag === "select" || tag === "textarea") {
            return true;
          }
          if (tag === "a" && el.hasAttribute("href")) return true;
          const tabIndexAttr = el.getAttribute("tabindex");
          if (tabIndexAttr !== null) {
            const parsed = Number.parseInt(tabIndexAttr, 10);
            if (!Number.isNaN(parsed) && parsed >= 0) return true;
          }
          return false;
        };

        const isVisuallyHiddenOrDecorative = (
          el: Element,
          style: CSSStyleDeclaration,
        ): boolean => {
          // Never exempt interactive or focusable elements automatically.
          if (isInteractiveOrFocusable(el)) return false;

          const clip = (style.clip ?? "").replace(/\s+/g, "").toLowerCase();
          const clipPath = (style.clipPath ?? "").replace(/\s+/g, "").toLowerCase();
          const hasHiddenClip =
            clip === "rect(0px,0px,0px,0px)" ||
            clip === "rect(0,0,0,0)" ||
            clip === "rect(1px,1px,1px,1px)" ||
            clipPath.includes("inset(50%)") ||
            clipPath.includes("inset(100%)");

          const rect = el.getBoundingClientRect();
          const isTinyBox = rect.width <= 2 && rect.height <= 2;
          const isHiddenOverflow =
            style.overflow === "hidden" || style.overflowX === "hidden";

          if (hasHiddenClip && isHiddenOverflow) {
            return true;
          }

          if (isTinyBox && isHiddenOverflow) {
            const hasSrOnlyTraits =
              style.position === "absolute" ||
              style.position === "fixed" ||
              style.whiteSpace === "nowrap" ||
              style.borderTopWidth === "0px" ||
              Number.parseFloat(style.marginLeft) < 0 ||
              Number.parseFloat(style.marginTop) < 0;
            if (hasSrOnlyTraits) return true;

            if (el.getAttribute("aria-hidden") === "true") {
              return true;
            }
          }

          return false;
        };

        let clippedSel = "";
        let clippedDesc = "";
        const clipCandidates = Array.from(
          document.querySelectorAll("div, section, nav, main, article, aside"),
        ).slice(0, 400);
        for (const el of clipCandidates) {
          const style = window.getComputedStyle(el);
          if (style.display === "none" || style.visibility === "hidden") continue;
          if (isVisuallyHiddenOrDecorative(el, style)) continue;
          if (
            style.overflowX === "hidden" &&
            el.scrollWidth > el.clientWidth + 4 &&
            el.clientWidth > 0
          ) {
            clippedSel = buildSafeSelector(el);
            const overflowPx = Math.round(el.scrollWidth - el.clientWidth);
            clippedDesc = `${clippedSel} (scrollWidth=${el.scrollWidth}px > clientWidth=${el.clientWidth}px, +${overflowPx}px, overflow-x: ${style.overflowX})`;
            break;
          }
        }

        let smallCount = 0;
        if (window.innerWidth <= 400) {
          const paragraphs = Array.from(document.querySelectorAll("p, li, span")).slice(0, 30);
          for (const el of paragraphs) {
            const text = el.textContent?.trim() ?? "";
            if (text.length < 15) continue;
            const fontSize = Number.parseFloat(window.getComputedStyle(el).fontSize);
            if (!Number.isNaN(fontSize) && fontSize < 12) {
              smallCount += 1;
            }
          }
        }

        return {
          validVp,
          vpContent,
          hasOverflow,
          overflowSel,
          overflowDesc,
          clippedSel,
          clippedDesc,
          smallCount,
        };
      });

      hasValidViewport = checks.validVp;
      viewportContent = checks.vpContent;
      if (checks.hasOverflow) {
        overflowViewports.push(vp.label);
        if (!firstOverflowSelector && checks.overflowSel) {
          firstOverflowSelector = checks.overflowSel;
          firstOverflowDetail = checks.overflowDesc;
        }
      }
      if (!clippedSelector && checks.clippedSel) {
        clippedSelector = checks.clippedSel;
        clippedDetail = checks.clippedDesc;
      }
      smallTextCount = Math.max(smallTextCount, checks.smallCount);
    }

    if (!hasValidViewport) {
      issues.push({
        ruleId: "mobile-missing-viewport",
        category: "mobile",
        severity: "high",
        affectedUrl: pageUrl,
        evidence: viewportContent
          ? `Found viewport meta "${viewportContent}", missing width=device-width.`
          : 'No <meta name="viewport"> tag found.',
        selector: 'meta[name="viewport"]',
      });
    }

    if (overflowViewports.length > 0) {
      issues.push({
        ruleId: "mobile-horizontal-overflow",
        category: "mobile",
        severity: "high",
        affectedUrl: pageUrl,
        evidence: `Horizontal overflow detected at viewport(s): ${overflowViewports.join(", ")}.${
          firstOverflowDetail ? ` Offending element: ${firstOverflowDetail}` : ""
        }`,
        ...(firstOverflowSelector ? { selector: firstOverflowSelector } : {}),
      });
    }

    if (clippedSelector) {
      issues.push({
        ruleId: "mobile-clipped-content",
        category: "mobile",
        severity: "medium",
        affectedUrl: pageUrl,
        evidence: `Container with overflow-x: hidden clips inner content: ${clippedDetail}`,
        selector: clippedSelector,
      });
    }

    if (smallTextCount >= 3) {
      issues.push({
        ruleId: "mobile-small-text",
        category: "mobile",
        severity: "low",
        affectedUrl: pageUrl,
        evidence: `${smallTextCount} body text elements rendered smaller than 12px on mobile viewports.`,
      });
    }
  } finally {
    if (originalViewport && !page.isClosed()) {
      await page.setViewportSize(originalViewport).catch(() => undefined);
    }
  }

  return issues;
}
