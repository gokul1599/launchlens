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
    let hasValidViewport = true;
    let viewportContent = "";
    let smallTextCount = 0;
    let clippedSelector = "";

    for (const vp of RESPONSIVE_VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.waitForTimeout(80);

      const checks = await page.evaluate(() => {
        const viewportMeta = document.querySelector('meta[name="viewport"]');
        const vpContent = viewportMeta?.getAttribute("content") ?? "";
        const validVp =
          vpContent.includes("width=device-width") || vpContent.includes("initial-scale=");

        const docEl = document.documentElement;
        const scrollWidth = docEl.scrollWidth;
        const innerWidth = window.innerWidth;
        const hasOverflow = scrollWidth > innerWidth + 2;

        let overflowSel = "";
        if (hasOverflow) {
          for (const el of Array.from(document.querySelectorAll("*"))) {
            const rect = el.getBoundingClientRect();
            if (rect.right > innerWidth + 2 && rect.width > 0) {
              const tag = el.tagName.toLowerCase();
              const id = el.id ? `#${el.id}` : "";
              overflowSel = `${tag}${id} (right=${Math.round(rect.right)}px > ${innerWidth}px)`;
              break;
            }
          }
        }

        let clippedSel = "";
        for (const el of Array.from(document.querySelectorAll("div, section, nav, main")).slice(0, 60)) {
          const style = window.getComputedStyle(el);
          if (style.overflowX === "hidden" && el.scrollWidth > el.clientWidth + 4 && el.clientWidth > 0) {
            clippedSel = `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""} (scrollWidth=${el.scrollWidth}px > clientWidth=${el.clientWidth}px)`;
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
          clippedSel,
          smallCount,
        };
      });

      hasValidViewport = checks.validVp;
      viewportContent = checks.vpContent;
      if (checks.hasOverflow) {
        overflowViewports.push(vp.label);
        if (!firstOverflowSelector && checks.overflowSel) {
          firstOverflowSelector = checks.overflowSel;
        }
      }
      if (!clippedSelector && checks.clippedSel) {
        clippedSelector = checks.clippedSel;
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
          firstOverflowSelector ? ` Offending element: ${firstOverflowSelector}` : ""
        }`,
      });
    }

    if (clippedSelector) {
      issues.push({
        ruleId: "mobile-clipped-content",
        category: "mobile",
        severity: "medium",
        affectedUrl: pageUrl,
        evidence: `Container with overflow-x: hidden clips inner content: ${clippedSelector}`,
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
