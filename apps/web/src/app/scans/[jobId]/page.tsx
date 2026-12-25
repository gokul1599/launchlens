"use client";

import { use, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import type { ScanJobStatus, ScanReport } from "@launchlens/shared";
import { getCustomerScanError } from "@/lib/scan-failure-display";
import {
  AlertCircle,
  ArrowLeft,
  Loader2,
  RotateCcw,
  StopCircle,
  Trash2,
} from "lucide-react";
import { ReportDashboard } from "@/components/ReportDashboard";

interface JobPayload {
  id: string;
  targetUrl: string;
  normalizedUrl: string;
  status: ScanJobStatus;
  progressStage: string;
  progressMessage: string;
  maxPages?: number;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  expiresAt: string;
  errorCode: string | null;
  errorMessage: string | null;
}

export default function ScanResultPage({
  params,
}: {
  params: Promise<{ jobId: string }>;
}) {
  const { jobId } = use(params);
  const router = useRouter();
  const searchParams = useSearchParams();
  const token = searchParams.get("token") ?? "";

  const [job, setJob] = useState<JobPayload | null>(null);
  const [report, setReport] = useState<ScanReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleted, setDeleted] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isCancelling, setIsCancelling] = useState(false);
  const [isRetrying, setIsRetrying] = useState(false);
  const keepReportBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!showDeleteConfirm) return;
    keepReportBtnRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setShowDeleteConfirm(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showDeleteConfirm]);

  useEffect(() => {
    if (!token) {
      setError("Missing scan access token in URL.");
      return;
    }

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function poll() {
      try {
        const res = await fetch(
          `/api/scans/${encodeURIComponent(jobId)}?token=${encodeURIComponent(token)}`,
          { cache: "no-store" },
        );
        const data = (await res.json()) as {
          job?: JobPayload;
          report?: ScanReport | null;
          error?: string;
        };
        if (cancelled) return;

        if (!res.ok || !data.job) {
          setError(data.error ?? "Unable to load scan job.");
          return;
        }

        setJob(data.job);
        if (data.report) {
          setReport(data.report);
        }

        if (data.job.status === "queued" || data.job.status === "running") {
          const ageMs = Date.now() - new Date(data.job.createdAt).getTime();
          if (data.job.status === "queued" && ageMs > 10 * 60 * 1000) {
            setError(
              "Scan remained queued without an active worker or sandbox. Please retry.",
            );
            return;
          }
          timer = setTimeout(poll, 1500);
        }
      } catch {
        if (!cancelled) {
          setError("Network error while checking scan status.");
        }
      }
    }

    void poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [jobId, token]);

  async function handleCancel() {
    setIsCancelling(true);
    try {
      await fetch(
        `/api/scans/${encodeURIComponent(jobId)}/cancel?token=${encodeURIComponent(token)}`,
        { method: "POST" },
      );
      setJob((prev) =>
        prev
          ? {
              ...prev,
              status: "cancelled",
              progressStage: "cancelled",
              progressMessage: "Scan cancelled by user.",
            }
          : prev,
      );
    } finally {
      setIsCancelling(false);
    }
  }

  async function handleDelete() {
    setIsDeleting(true);
    try {
      const res = await fetch(
        `/api/scans/${encodeURIComponent(jobId)}?token=${encodeURIComponent(token)}`,
        { method: "DELETE" },
      );
      if (res.ok) {
        setShowDeleteConfirm(false);
        setDeleted(true);
      } else {
        setError("Failed to delete report. Please try again.");
      }
    } finally {
      setIsDeleting(false);
    }
  }

  async function handleRetry() {
    if (!job) return;
    setIsRetrying(true);
    try {
      const res = await fetch("/api/scans", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: job.targetUrl, maxPages: job.maxPages ?? 5 }),
      });
      const data = (await res.json()) as { reportUrl?: string; error?: string };
      if (res.ok && data.reportUrl) {
        router.push(data.reportUrl);
      } else {
        setError(data.error ?? "Unable to retry scan.");
        setIsRetrying(false);
      }
    } catch {
      setError("Network error while retrying scan.");
      setIsRetrying(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-800 bg-slate-950 text-slate-100">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-4 sm:px-6">
          <Link
            href="/"
            className="inline-flex items-center gap-2 text-sm font-semibold text-slate-200 hover:text-white"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            LaunchLens
          </Link>

          {job && !deleted && (
            <div className="flex items-center gap-2">
              {(job.status === "queued" || job.status === "running") && (
                <button
                  type="button"
                  onClick={handleCancel}
                  disabled={isCancelling}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-800 disabled:opacity-60"
                >
                  <StopCircle className="h-3.5 w-3.5" aria-hidden="true" />
                  {isCancelling ? "Cancelling…" : "Cancel Scan"}
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowDeleteConfirm(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-red-800/70 bg-red-950/60 px-3 py-1.5 text-xs font-semibold text-red-200 hover:bg-red-900/70"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                Delete Report
              </button>
            </div>
          )}
        </div>
      </header>

      {showDeleteConfirm && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-dialog-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <h2 id="delete-dialog-title" className="text-lg font-bold text-slate-900">
              Delete this scan report?
            </h2>
            <p className="mt-2 text-sm text-slate-600">
              This permanently removes the scan job, findings, and access token from the database.
              This action cannot be undone.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                ref={keepReportBtnRef}
                type="button"
                onClick={() => setShowDeleteConfirm(false)}
                disabled={isDeleting}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Keep Report
              </button>
              <button
                type="button"
                onClick={handleDelete}
                disabled={isDeleting}
                className="rounded-lg bg-red-700 px-4 py-2 text-xs font-semibold text-white hover:bg-red-800 disabled:opacity-60"
              >
                {isDeleting ? "Deleting…" : "Confirm Delete"}
              </button>
            </div>
          </div>
        </div>
      )}

      <main className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
        {deleted ? (
          <div className="rounded-xl border border-slate-200 bg-white p-8 text-center">
            <h1 className="text-lg font-bold text-slate-900">Report deleted</h1>
            <p className="mt-1 text-sm text-slate-600">
              This scan job and its report have been permanently removed.
            </p>
            <Link
              href="/"
              className="mt-4 inline-flex rounded-lg bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800"
            >
              Start a new scan
            </Link>
          </div>
        ) : error ? (
          <div
            role="alert"
            className="flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 p-5 text-sm text-red-900"
          >
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
            <div>
              <h1 className="font-bold">Unable to load scan</h1>
              <p className="mt-1">{error}</p>
            </div>
          </div>
        ) : !job ? (
          <div className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600">
            <Loader2 className="h-5 w-5 animate-spin text-teal-700" aria-hidden="true" />
            Loading scan job…
          </div>
        ) : job.status === "queued" || job.status === "running" ? (
          <div
            aria-live="polite"
            className="rounded-xl border border-slate-200 bg-white p-8 shadow-sm"
          >
            <div className="flex items-center gap-3">
              <Loader2 className="h-6 w-6 animate-spin text-teal-700" aria-hidden="true" />
              <div>
                <h1 className="text-lg font-bold text-slate-900">
                  {job.status === "queued" ? "Scan queued" : "Scanning website"}
                </h1>
                <p className="text-sm text-slate-600">{job.normalizedUrl}</p>
              </div>
            </div>
            <div className="mt-6 rounded-lg border border-slate-200 bg-slate-50 p-4">
              <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Worker Status ({job.progressStage})
              </div>
              <p className="mt-1 text-sm font-medium text-slate-800">{job.progressMessage}</p>
            </div>
            <p className="mt-4 text-xs text-slate-500">
              Ensure the LaunchLens scanning worker is running (<code>npm run dev:worker</code>).
            </p>
          </div>
        ) : job.status === "failed" || job.status === "cancelled" || job.status === "expired" ? (
          (() => {
            const presentation =
              job.status === "failed"
                ? getCustomerScanError(job.errorCode, job.errorMessage)
                : job.status === "cancelled"
                  ? {
                      title: "Scan cancelled",
                      statusLabel: null,
                      summary: job.progressMessage || "This scan was cancelled before completion.",
                      detail: "No website quality score was generated.",
                      recommendedAction: "Start a new scan whenever you are ready.",
                    }
                  : {
                      title: "Scan expired",
                      statusLabel: null,
                      summary: job.progressMessage || "Scan job expired before completion.",
                      detail: "No website quality score was generated.",
                      recommendedAction: "Retry the scan to generate a fresh report.",
                    };

            return (
              <div
                role="alert"
                className="rounded-xl border border-amber-200 bg-amber-50 p-6 sm:p-7"
              >
                <div className="flex flex-wrap items-center gap-2.5">
                  <AlertCircle className="h-5 w-5 shrink-0 text-amber-800" aria-hidden="true" />
                  <h1 className="text-lg font-bold text-amber-950">{presentation.title}</h1>
                  {presentation.statusLabel && (
                    <span className="inline-flex items-center rounded-md border border-amber-300 bg-white/80 px-2 py-0.5 font-mono text-xs font-semibold text-amber-900">
                      {presentation.statusLabel}
                    </span>
                  )}
                </div>
                <p className="mt-3 text-sm font-medium text-amber-950">{presentation.summary}</p>
                <p className="mt-1 text-sm text-amber-900">{presentation.detail}</p>
                <div className="mt-4 rounded-lg border border-amber-200/80 bg-white/70 px-4 py-3 text-xs text-amber-950">
                  <span className="font-semibold">Recommended action: </span>
                  {presentation.recommendedAction}
                </div>
                <div className="mt-5 flex flex-wrap gap-3">
                  <button
                    type="button"
                    onClick={handleRetry}
                    disabled={isRetrying}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
                  >
                    <RotateCcw className="h-4 w-4" aria-hidden="true" />
                    {isRetrying ? "Retrying…" : "Retry Scan"}
                  </button>
                  <Link
                    href="/"
                    className="inline-flex items-center rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800"
                  >
                    Try Another URL
                  </Link>
                </div>
              </div>
            );
          })()
        ) : report ? (
          <ReportDashboard
            report={report}
            exportBaseUrl={`/api/scans/${encodeURIComponent(jobId)}/export?token=${encodeURIComponent(token)}`}
            explainUrl={`/api/scans/${encodeURIComponent(jobId)}/explain?token=${encodeURIComponent(token)}`}
          />
        ) : null}
      </main>
    </div>
  );
}
