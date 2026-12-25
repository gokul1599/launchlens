"use client";

import { useMemo, useState } from "react";
import type {
  Category,
  Finding,
  ScanReport,
  Severity,
} from "@launchlens/shared";
import { hasRequestBudgetLimitations } from "@launchlens/shared/coverage";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Download,
  ExternalLink,
  FileCode2,
  Info,
  Loader2,
  ShieldCheck,
  Sparkles,
} from "lucide-react";

const SEVERITY_BADGE: Record<Severity, string> = {
  critical: "bg-red-700 text-white",
  high: "bg-orange-700 text-white",
  medium: "bg-amber-700 text-white",
  low: "bg-sky-700 text-white",
  info: "bg-slate-600 text-white",
};

const CATEGORY_LABELS: Record<Category, string> = {
  performance: "Performance",
  accessibility: "Accessibility",
  seo: "SEO",
  links: "Broken Links",
  mobile: "Mobile",
  security: "Security",
};

interface ExecutivePriorityView {
  title: string;
  category: Category;
  priority: "critical" | "high" | "medium" | "low";
  relatedRuleIds: string[];
  impact: string;
  recommendedSteps: string[];
  estimatedEffort: "low" | "medium" | "high";
}

interface ExecutiveSummaryPayload {
  aiUsed: boolean;
  source: "ai" | "deterministic_fallback";
  cached?: boolean;
  reason?: string;
  summary: {
    summary: string;
    overallAssessment: string;
    topPriorities: ExecutivePriorityView[];
    improvementRoadmap: string[];
    caveats: string[];
  };
}

interface ReportDashboardProps {
  report: ScanReport;
  exportBaseUrl?: string;
  explainUrl?: string;
  isSample?: boolean;
}

export function ReportDashboard({
  report,
  exportBaseUrl,
  explainUrl,
  isSample = false,
}: ReportDashboardProps) {
  const [severityFilter, setSeverityFilter] = useState<Severity | "all">("all");
  const [categoryFilter, setCategoryFilter] = useState<Category | "all">("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportingFormat, setExportingFormat] = useState<string | null>(null);
  const [selectedFindingId, setSelectedFindingId] = useState<string | null>(
    report.findings[0]?.id ?? null,
  );
  const [aiResult, setAiResult] = useState<ExecutiveSummaryPayload | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  async function handleGenerateAiSummary() {
    if (!explainUrl) return;
    setAiLoading(true);
    setAiError(null);
    try {
      const res = await fetch(explainUrl, { method: "POST" });
      const body = (await res.json().catch(() => ({}))) as Partial<ExecutiveSummaryPayload> & {
        error?: string;
      };
      if (!res.ok || !body.summary) {
        setAiError(body.error ?? "Unable to generate executive summary right now.");
        return;
      }
      setAiResult(body as ExecutiveSummaryPayload);
    } catch {
      setAiError("Network error while requesting executive summary.");
    } finally {
      setAiLoading(false);
    }
  }

  async function handleExport(fmt: "json" | "html" | "pdf") {
    if (!exportBaseUrl) return;
    setExportError(null);
    setExportingFormat(fmt);
    try {
      const res = await fetch(`${exportBaseUrl}&format=${fmt}`);
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setExportError(body.error ?? `Failed to export ${fmt.toUpperCase()} report.`);
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `launchlens-report.${fmt}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch {
      setExportError(`Network error while exporting ${fmt.toUpperCase()} report.`);
    } finally {
      setExportingFormat(null);
    }
  }

  const filteredFindings = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return report.findings.filter((f) => {
      if (severityFilter !== "all" && f.severity !== severityFilter) return false;
      if (categoryFilter !== "all" && f.category !== categoryFilter) return false;
      if (
        q &&
        !f.title.toLowerCase().includes(q) &&
        !f.ruleId.toLowerCase().includes(q) &&
        !f.evidence.toLowerCase().includes(q) &&
        !f.affectedUrl.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [report.findings, severityFilter, categoryFilter, searchQuery]);

  const activeFinding: Finding | null = useMemo(() => {
    return (
      filteredFindings.find((f) => f.id === selectedFindingId) ??
      filteredFindings[0] ??
      null
    );
  }, [filteredFindings, selectedFindingId]);

  return (
    <div className="space-y-8">
      {/* Header Summary */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex flex-col justify-between gap-4 md:flex-row md:items-center">
          <div>
            <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-500">
              {isSample && (
                <span className="rounded-full bg-teal-50 px-2.5 py-0.5 font-semibold text-teal-800 ring-1 ring-teal-200">
                  Sample Report
                </span>
              )}
              <span>Scanned {new Date(report.createdAt).toLocaleString()}</span>
              <span>·</span>
              <span>v{report.scannerVersion}</span>
              <span>·</span>
              <span>{report.summary.pagesScanned} page(s)</span>
              <span>·</span>
              <span>{(report.metadata.durationMs / 1000).toFixed(1)}s</span>
            </div>
            <h2 className="mt-1.5 flex items-center gap-2 break-all text-xl font-bold text-slate-900">
              {report.normalizedUrl}
              <a
                href={report.normalizedUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-slate-400 hover:text-slate-700"
                aria-label="Open scanned website in new tab"
              >
                <ExternalLink className="h-4 w-4" />
              </a>
            </h2>
            <p className="mt-1 text-sm text-slate-600">{report.summary.headline}</p>
            {(() => {
              const pagesScanned = report.summary.pagesScanned ?? report.pages.length;
              const pagesAttempted = report.summary.pagesAttempted;
              const pagesFailed = report.summary.pagesFailed ?? report.failedPages?.length ?? 0;
              const pagesSkipped = report.summary.pagesSkipped ?? 0;
              const auditFailures = report.summary.auditFailures ?? 0;
              const budget = report.metadata.requestBudget;
              const hasBudgetLimits = hasRequestBudgetLimitations(budget);

              const showBlocked =
                report.outcome === "FAILED" ||
                (report.overallScore === null && pagesScanned === 0);

              if (showBlocked) {
                return (
                  <div
                    role="alert"
                    className="mt-2 inline-flex max-w-full flex-wrap items-start gap-1.5 rounded-md border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-medium text-rose-900"
                  >
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>
                      Audit could not be completed: target website was inaccessible. Website quality
                      scores and findings are unavailable.
                    </span>
                  </div>
                );
              }

              const showWarning =
                report.outcome === "COMPLETED_WITH_WARNINGS" ||
                pagesFailed > 0 ||
                pagesSkipped > 0 ||
                auditFailures > 0 ||
                hasBudgetLimits;

              if (!showWarning) return null;

              const details: string[] = [`${pagesScanned} accessible`];
              if (typeof pagesAttempted === "number") {
                details.push(`${pagesAttempted} attempted`);
              }
              if (pagesFailed > 0) {
                details.push(`${pagesFailed} inaccessible/failed`);
              }
              if (pagesSkipped > 0) {
                details.push(`${pagesSkipped} skipped (page limit reached)`);
              }
              if (auditFailures > 0) {
                details.push(`${auditFailures} incomplete audit(s)`);
              }

              const budgetNotes: string[] = [];
              if ((budget?.exhaustedDocuments ?? 0) > 0) {
                budgetNotes.push(`${budget?.exhaustedDocuments} document req(s)`);
              }
              if ((budget?.exhaustedRedirects ?? 0) > 0) {
                budgetNotes.push(`${budget?.exhaustedRedirects} redirect req(s)`);
              }
              if ((budget?.exhaustedNonMainDocuments ?? 0) > 0) {
                budgetNotes.push(`${budget?.exhaustedNonMainDocuments} iframe req(s)`);
              }
              if ((budget?.exhaustedUnknownFrames ?? 0) > 0) {
                budgetNotes.push(`${budget?.exhaustedUnknownFrames} unknown-frame req(s)`);
              }
              if ((budget?.exhaustedSubresources ?? 0) > 0) {
                budgetNotes.push(`${budget?.exhaustedSubresources} subresource req(s)`);
              }
              if ((budget?.subresourceRedirectLoopsBlocked ?? 0) > 0) {
                budgetNotes.push(
                  `${budget?.subresourceRedirectLoopsBlocked} subresource redirect loop(s)`,
                );
              }
              if ((budget?.subresourceRedirectChainTooLongBlocked ?? 0) > 0) {
                budgetNotes.push(
                  `${budget?.subresourceRedirectChainTooLongBlocked} subresource redirect chain limit(s)`,
                );
              }
              if ((budget?.continueErrors ?? 0) > 0) {
                budgetNotes.push(`${budget?.continueErrors} request continue error(s)`);
              }
              if ((budget?.exhaustedTotalRequests ?? 0) > 0) {
                budgetNotes.push(`${budget?.exhaustedTotalRequests} total-cap req(s)`);
              }

              return (
                <div
                  role="status"
                  className="mt-2 inline-flex max-w-full flex-wrap items-start gap-1.5 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs font-medium text-amber-900"
                >
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>
                    Completed with warnings: {details.join(" · ")}
                    {budgetNotes.length > 0
                      ? `. Request-budget limits reached: ${budgetNotes.join(", ")}`
                      : ""}
                    {report.unassessedChecks.length > 0 ? (
                      <>
                        . Some assessments were incomplete — see{" "}
                        <a href="#unassessed-checks" className="underline hover:text-amber-950">
                          Incomplete or Unassessed Checks
                        </a>{" "}
                        for details.
                      </>
                    ) : (
                      ". Some assessments were incomplete."
                    )}
                  </span>
                </div>
              );
            })()}
          </div>

          <div className="flex flex-wrap items-center gap-4">
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-2.5 text-center">
              <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Overall
              </div>
              <div className="text-2xl font-bold text-slate-900">
                {report.overallScore !== null ? `${report.overallScore}/100` : "Unassessed"}
              </div>
            </div>

            {exportBaseUrl && (
              <div className="flex items-center gap-2">
                {(["json", "html", "pdf"] as const).map((fmt) => (
                  <button
                    key={fmt}
                    type="button"
                    onClick={() => void handleExport(fmt)}
                    disabled={exportingFormat !== null}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    {exportingFormat === fmt ? "Exporting…" : fmt.toUpperCase()}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Severity Distribution Bar */}
        {report.summary.totalFindings > 0 && (
          <div className="mt-5 border-t border-slate-100 pt-4">
            <div className="mb-1.5 flex items-center justify-between text-xs text-slate-600">
              <span className="font-semibold text-slate-700">Severity Distribution</span>
              <span>
                {report.summary.findingCounts.critical} critical ·{" "}
                {report.summary.findingCounts.high} high · {report.summary.findingCounts.medium}{" "}
                medium · {report.summary.findingCounts.low} low ·{" "}
                {report.summary.findingCounts.info} info
              </span>
            </div>
            <div
              className="flex h-2.5 w-full overflow-hidden rounded-full bg-slate-100"
              role="img"
              aria-label={`Severity distribution: ${report.summary.findingCounts.critical} critical, ${report.summary.findingCounts.high} high, ${report.summary.findingCounts.medium} medium, ${report.summary.findingCounts.low} low, ${report.summary.findingCounts.info} info`}
            >
              {(
                [
                  ["critical", "bg-red-700"],
                  ["high", "bg-orange-600"],
                  ["medium", "bg-amber-500"],
                  ["low", "bg-sky-600"],
                  ["info", "bg-slate-400"],
                ] as const
              ).map(([sev, colorClass]) => {
                const count = report.summary.findingCounts[sev];
                if (count === 0) return null;
                const pct = (count / report.summary.totalFindings) * 100;
                return (
                  <div
                    key={sev}
                    style={{ width: `${pct}%` }}
                    className={colorClass}
                    title={`${sev}: ${count}`}
                  />
                );
              })}
            </div>
          </div>
        )}

        {exportError && (
          <div
            role="alert"
            className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-medium text-red-800"
          >
            {exportError}
          </div>
        )}
      </section>

      {/* AI Website Intelligence (Optional, On-Demand) */}
      {explainUrl && (
        <section
          aria-label="AI Website Intelligence"
          className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm"
        >
          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
            <div>
              <h3 className="inline-flex items-center gap-2 text-base font-bold text-slate-900">
                <Sparkles className="h-4 w-4 text-teal-700" aria-hidden="true" />
                AI Website Intelligence
              </h3>
              <p className="mt-0.5 text-xs text-slate-600">
                Optional executive summary and prioritized developer action plan. Deterministic
                scores, severities, and findings below remain authoritative.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleGenerateAiSummary()}
              disabled={aiLoading}
              className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60"
            >
              {aiLoading ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  Generating…
                </>
              ) : aiResult ? (
                "Regenerate Summary"
              ) : (
                "Generate AI Executive Summary"
              )}
            </button>
          </div>

          {aiError && (
            <div
              role="alert"
              className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-medium text-red-800"
            >
              {aiError}
            </div>
          )}

          {aiResult && (
            <div className="mt-5 space-y-4 border-t border-slate-100 pt-4">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {aiResult.aiUsed ? (
                  <span className="rounded-full bg-teal-50 px-2.5 py-0.5 font-semibold text-teal-800 ring-1 ring-teal-200">
                    AI-generated (Groq)
                  </span>
                ) : (
                  <span className="rounded-full bg-slate-100 px-2.5 py-0.5 font-semibold text-slate-700 ring-1 ring-slate-200">
                    Deterministic fallback
                  </span>
                )}
                {aiResult.cached && (
                  <span className="rounded-full bg-sky-50 px-2.5 py-0.5 font-medium text-sky-800 ring-1 ring-sky-200">
                    Cached
                  </span>
                )}
                {!aiResult.aiUsed && aiResult.reason && (
                  <span className="text-slate-500">
                    AI unavailable ({aiResult.reason}); generated from verified report rules.
                  </span>
                )}
              </div>

              <div className="space-y-1.5 text-sm text-slate-800">
                <p className="font-medium">{aiResult.summary.summary}</p>
                <p className="text-slate-600">{aiResult.summary.overallAssessment}</p>
              </div>

              {aiResult.summary.topPriorities.length > 0 && (
                <div>
                  <h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-500">
                    Top Priorities
                  </h4>
                  <div className="grid gap-3 md:grid-cols-3">
                    {aiResult.summary.topPriorities.map((p, idx) => (
                      <div
                        key={`${p.title}-${idx}`}
                        className="rounded-lg border border-slate-200 bg-slate-50/60 p-3.5 text-xs"
                      >
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${SEVERITY_BADGE[p.priority]}`}
                          >
                            {p.priority}
                          </span>
                          <span className="font-semibold text-slate-600">
                            {CATEGORY_LABELS[p.category]}
                          </span>
                          <span className="ml-auto rounded bg-white px-1.5 py-0.5 text-[10px] font-medium text-slate-600 ring-1 ring-slate-200">
                            Effort: {p.estimatedEffort}
                          </span>
                        </div>
                        <p className="mt-2 font-semibold text-slate-900">{p.title}</p>
                        <p className="mt-1 text-slate-600">{p.impact}</p>
                        <ul className="mt-2 list-disc space-y-0.5 pl-4 text-slate-700">
                          {p.recommendedSteps.map((step, sIdx) => (
                            <li key={sIdx}>{step}</li>
                          ))}
                        </ul>
                        <div className="mt-2 flex flex-wrap gap-1 font-mono text-[10px] text-slate-500">
                          {p.relatedRuleIds.map((r) => (
                            <span key={r} className="rounded bg-white px-1.5 py-0.5 ring-1 ring-slate-200">
                              {r}
                            </span>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {aiResult.summary.improvementRoadmap.length > 0 && (
                <div>
                  <h4 className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500">
                    Improvement Roadmap
                  </h4>
                  <ol className="list-decimal space-y-1 pl-5 text-xs text-slate-700">
                    {aiResult.summary.improvementRoadmap.map((item, idx) => (
                      <li key={idx}>{item}</li>
                    ))}
                  </ol>
                </div>
              )}

              {aiResult.summary.caveats.length > 0 && (
                <p className="text-[11px] text-slate-500">
                  {aiResult.summary.caveats.join(" · ")}
                </p>
              )}
            </div>
          )}
        </section>
      )}

      {/* Category Scores */}
      <section aria-label="Category scores" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {report.categoryScores.map((cat) => (
          <button
            key={cat.category}
            type="button"
            onClick={() =>
              setCategoryFilter((prev) => (prev === cat.category ? "all" : cat.category))
            }
            className={`rounded-xl border p-4 text-left transition-colors ${
              categoryFilter === cat.category
                ? "border-teal-700 bg-teal-50/40 ring-1 ring-teal-700"
                : "border-slate-200 bg-white hover:border-slate-300"
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                {CATEGORY_LABELS[cat.category]}
              </span>
              <span className="text-lg font-bold text-slate-900">
                {cat.assessed && cat.score !== null ? `${cat.score}/100` : "Unassessed"}
              </span>
            </div>
            <div className="mt-2 text-xs text-slate-600">
              {cat.assessed ? (
                <span>
                  {cat.findingCounts.critical} critical · {cat.findingCounts.high} high ·{" "}
                  {cat.findingCounts.medium} medium · {cat.findingCounts.low} low
                </span>
              ) : (
                <span className="text-amber-700">{cat.reason ?? "Check did not execute."}</span>
              )}
            </div>
          </button>
        ))}
      </section>

      {/* Findings + Detailed Recommendation View */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-lg font-bold text-slate-900">
            Actionable Findings ({filteredFindings.length})
          </h3>
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="finding-search" className="sr-only">
              Search findings
            </label>
            <input
              id="finding-search"
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter by rule, URL, or text…"
              className="h-8 rounded-lg border border-slate-300 bg-white px-3 text-xs text-slate-900 placeholder:text-slate-400"
            />
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by severity">
            {(["all", "critical", "high", "medium", "low", "info"] as const).map((sev) => (
              <button
                key={sev}
                type="button"
                onClick={() => setSeverityFilter(sev)}
                className={`rounded-full px-3 py-1 text-xs font-semibold capitalize transition-colors ${
                  severityFilter === sev
                    ? "bg-slate-900 text-white"
                    : "bg-white text-slate-700 ring-1 ring-slate-200 hover:bg-slate-100"
                }`}
              >
                {sev}
              </button>
            ))}
          </div>
          </div>
        </div>

        {filteredFindings.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white p-8 text-center">
            <CheckCircle2 className="mx-auto h-8 w-8 text-teal-700" aria-hidden="true" />
            <p className="mt-2 font-semibold text-slate-900">
              No findings match the current filter.
            </p>
            <p className="mt-1 text-sm text-slate-600">
              Try clearing category or severity filters, or review unassessed checks below.
            </p>
          </div>
        ) : (
          <div className="grid gap-6 lg:grid-cols-12">
            {/* Finding List */}
            <div className="min-w-0 space-y-2.5 lg:col-span-5">
              {filteredFindings.map((f) => {
                const isActive = activeFinding?.id === f.id;
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setSelectedFindingId(f.id)}
                    className={`w-full rounded-xl border p-4 text-left transition-colors ${
                      isActive
                        ? "border-teal-700 bg-white shadow-sm ring-1 ring-teal-700"
                        : "border-slate-200 bg-white hover:border-slate-300"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[11px] font-bold uppercase ${SEVERITY_BADGE[f.severity]}`}
                        >
                          {f.severity}
                        </span>
                        <span className="text-xs font-medium text-slate-500">
                          {CATEGORY_LABELS[f.category]}
                        </span>
                      </div>
                      <ChevronRight className="h-4 w-4 text-slate-400" aria-hidden="true" />
                    </div>
                    <div className="mt-2 font-semibold text-slate-900">{f.title}</div>
                    <div className="mt-1 truncate font-mono text-xs text-slate-500">
                      {f.affectedUrl}
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Detailed Finding View */}
            {activeFinding && (
              <div className="min-w-0 rounded-xl border border-slate-200 bg-white p-6 shadow-sm lg:col-span-7">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-xs font-bold uppercase ${SEVERITY_BADGE[activeFinding.severity]}`}
                  >
                    {activeFinding.severity}
                  </span>
                  <span className="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-700">
                    {activeFinding.ruleId}
                  </span>
                  <span className="text-xs text-slate-500">
                    Confidence: {activeFinding.confidence}
                  </span>
                  {activeFinding.manualReviewRequired && (
                    <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800 ring-1 ring-amber-200">
                      <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                      Manual review recommended
                    </span>
                  )}
                </div>

                <h4 className="mt-3 text-xl font-bold text-slate-900">{activeFinding.title}</h4>
                <p className="mt-2 text-sm leading-relaxed text-slate-700">
                  {activeFinding.explanation}
                </p>

                <div className="mt-5 space-y-3 border-t border-slate-100 pt-4 text-sm">
                  <div>
                    <div className="flex flex-wrap items-center gap-2 font-semibold text-slate-900">
                      <span>
                        {(activeFinding.affectedPageCount ?? 1) > 1
                          ? `Affected URLs (${activeFinding.affectedPageCount} pages)`
                          : "Affected URL"}
                      </span>
                      {activeFinding.scope === "site_wide" && (
                        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700 ring-1 ring-slate-200">
                          Site-wide template issue
                        </span>
                      )}
                      {activeFinding.duplicatePenaltySuppressed && (
                        <span className="rounded-full bg-sky-50 px-2 py-0.5 text-[11px] font-medium text-sky-800 ring-1 ring-sky-200">
                          Score penalty deduplicated
                        </span>
                      )}
                    </div>
                    {activeFinding.affectedUrls && activeFinding.affectedUrls.length > 1 ? (
                      <ul className="mt-1 space-y-0.5 break-all font-mono text-xs text-slate-600">
                        {activeFinding.affectedUrls.map((u) => (
                          <li key={u}>{u}</li>
                        ))}
                      </ul>
                    ) : (
                      <div className="mt-0.5 break-all font-mono text-xs text-slate-600">
                        {activeFinding.affectedUrl}
                      </div>
                    )}
                  </div>
                  {activeFinding.selector && (
                    <div>
                      <div className="font-semibold text-slate-900">Selector</div>
                      <div className="mt-0.5 font-mono text-xs text-slate-600">
                        {activeFinding.selector}
                      </div>
                    </div>
                  )}
                  <div>
                    <div className="font-semibold text-slate-900">Observed Evidence</div>
                    <div className="mt-1 rounded-lg bg-slate-50 p-3 font-mono text-xs text-slate-800 ring-1 ring-slate-200">
                      {activeFinding.evidence}
                    </div>
                  </div>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div>
                      <div className="font-semibold text-slate-900">Who is affected (Visitor Impact)</div>
                      <div className="mt-1 text-slate-600">{activeFinding.visitorImpact}</div>
                    </div>
                    <div>
                      <div className="font-semibold text-slate-900">Why it matters (Technical)</div>
                      <div className="mt-1 text-slate-600">{activeFinding.technicalImpact}</div>
                    </div>
                  </div>
                </div>

                <div className="mt-5 space-y-4 border-t border-slate-100 pt-4 text-sm">
                  <div>
                    <h5 className="font-semibold text-slate-900">How to fix it</h5>
                    <ol className="mt-1.5 list-decimal space-y-1 pl-5 text-slate-700">
                      {activeFinding.fixInstructions.map((step, idx) => (
                        <li key={idx}>{step}</li>
                      ))}
                    </ol>
                  </div>

                  {activeFinding.codeExample && (
                    <div>
                      <h5 className="flex items-center gap-1.5 font-semibold text-slate-900">
                        <FileCode2 className="h-4 w-4 text-slate-500" aria-hidden="true" />
                        Example fix
                      </h5>
                      <pre
                        tabIndex={0}
                        aria-label="Example fix code"
                        className="mt-1.5 overflow-x-auto rounded-lg bg-slate-900 p-3.5 font-mono text-xs text-slate-100"
                      >
                        <code>{activeFinding.codeExample}</code>
                      </pre>
                    </div>
                  )}

                  <div>
                    <h5 className="flex items-center gap-1.5 font-semibold text-slate-900">
                      <ShieldCheck className="h-4 w-4 text-teal-700" aria-hidden="true" />
                      How to verify
                    </h5>
                    <ul className="mt-1.5 list-disc space-y-1 pl-5 text-slate-700">
                      {activeFinding.verificationSteps.map((step, idx) => (
                        <li key={idx}>{step}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Pages Scanned & Lab Metrics */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <h3 className="text-base font-bold text-slate-900">Pages Scanned ({report.pages.length})</h3>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                <th className="py-2 pr-4">URL</th>
                <th className="py-2 pr-4">Status</th>
                <th className="py-2 pr-4">Title</th>
                <th className="py-2 pr-4">Lab LCP</th>
                <th className="py-2 pr-4">Lab CLS</th>
                <th className="py-2">Lab TBT</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {report.pages.map((p) => (
                <tr key={p.url}>
                  <td className="max-w-xs truncate py-2.5 pr-4 font-mono text-xs text-slate-800">
                    {p.url}
                  </td>
                  <td className="py-2.5 pr-4 font-mono text-xs">
                    {p.statusCode ?? "—"}
                  </td>
                  <td className="max-w-xs truncate py-2.5 pr-4 text-slate-700">
                    {p.title ?? "—"}
                  </td>
                  <td className="py-2.5 pr-4 font-mono text-xs">
                    {p.performanceMetrics?.lcpMs !== null &&
                    p.performanceMetrics?.lcpMs !== undefined
                      ? `${p.performanceMetrics.lcpMs} ms`
                      : "—"}
                  </td>
                  <td className="py-2.5 pr-4 font-mono text-xs">
                    {p.performanceMetrics?.cls !== null &&
                    p.performanceMetrics?.cls !== undefined
                      ? p.performanceMetrics.cls
                      : "—"}
                  </td>
                  <td className="py-2.5 font-mono text-xs">
                    {p.performanceMetrics?.tbtMs !== null &&
                    p.performanceMetrics?.tbtMs !== undefined
                      ? `${p.performanceMetrics.tbtMs} ms`
                      : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-3 flex items-start gap-2 text-xs text-slate-500">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{report.metadata.measurementDisclaimer}</span>
        </p>
      </section>

      {/* Failed Pages */}
      {report.failedPages && report.failedPages.length > 0 && (
        <section className="rounded-xl border border-amber-200 bg-white p-6 shadow-sm">
          <h3 className="text-base font-bold text-slate-900">
            Failed Pages ({report.failedPages.length})
          </h3>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                  <th className="py-2 pr-4">URL</th>
                  <th className="py-2 pr-4">Status</th>
                  <th className="py-2 pr-4">Classification</th>
                  <th className="py-2">Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {report.failedPages.map((fp, idx) => (
                  <tr key={`${fp.url}-${idx}`}>
                    <td className="max-w-xs truncate py-2.5 pr-4 font-mono text-xs text-slate-800">
                      {fp.url}
                    </td>
                    <td className="py-2.5 pr-4 font-mono text-xs">{fp.statusCode ?? "—"}</td>
                    <td className="py-2.5 pr-4 font-mono text-xs text-amber-800">
                      {fp.classification}
                    </td>
                    <td className="py-2.5 text-xs text-slate-700">{fp.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Third-Party Embed Observations */}
      {report.thirdPartyObservations && report.thirdPartyObservations.length > 0 && (
        <section className="rounded-xl border border-slate-200 bg-slate-50/70 p-5">
          <h3 className="text-sm font-bold text-slate-900">
            Third-Party Embed Observations ({report.thirdPartyObservations.length})
          </h3>
          <p className="mt-1 text-xs text-slate-600">
            Cross-origin embedded frames are separated from host-controlled accessibility scores.
          </p>
          <ul className="mt-2.5 space-y-2 text-xs text-slate-700">
            {report.thirdPartyObservations.map((obs, idx) => (
              <li
                key={`${obs.origin}-${obs.pageUrl}-${idx}`}
                className="rounded-lg border border-slate-200 bg-white p-3"
              >
                <div className="font-mono font-semibold text-slate-900">{obs.origin}</div>
                <div className="mt-0.5 text-slate-600">{obs.reason}</div>
                <div className="mt-1 text-slate-700">
                  <strong>Recommended action:</strong> {obs.recommendation}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Unassessed / Incomplete Checks */}
      {report.unassessedChecks.length > 0 && (
        <section
          id="unassessed-checks"
          className="rounded-xl border border-amber-200 bg-amber-50/60 p-5"
        >
          <h3 className="text-sm font-bold text-amber-950">
            Incomplete or Unassessed Checks ({report.unassessedChecks.length})
          </h3>
          <ul className="mt-2 space-y-1.5 text-sm text-amber-900">
            {report.unassessedChecks.map((item, idx) => (
              <li key={idx}>
                <strong className="capitalize">{item.category}</strong> — {item.checkName}:{" "}
                {item.reason}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
