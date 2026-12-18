"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Globe, Loader2, ShieldAlert } from "lucide-react";

export function ScanForm() {
  const router = useRouter();
  const [url, setUrl] = useState("");
  const [maxPages, setMaxPages] = useState(5);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);

    const trimmed = url.trim();
    if (!trimmed) {
      setError("Please enter a website URL to scan.");
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await fetch("/api/scans", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: trimmed, maxPages }),
      });
      const data = (await res.json()) as {
        reportUrl?: string;
        error?: string;
      };
      if (!res.ok || !data.reportUrl) {
        setError(data.error ?? "Could not start scan. Please check the URL and try again.");
        setIsSubmitting(false);
        return;
      }
      router.push(data.reportUrl);
    } catch {
      setError("Network error while submitting scan. Please try again.");
      setIsSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="w-full max-w-2xl" noValidate>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-stretch">
        <div className="relative flex-1">
          <label htmlFor="scan-url-input" className="sr-only">
            Website URL
          </label>
          <Globe
            className="pointer-events-none absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-400"
            aria-hidden="true"
          />
          <input
            id="scan-url-input"
            type="url"
            name="url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://example.com"
            autoComplete="url"
            disabled={isSubmitting}
            className="h-12 w-full rounded-lg border border-slate-300 bg-white pl-11 pr-4 text-base text-slate-900 shadow-sm placeholder:text-slate-400 focus:border-teal-700 focus:ring-2 focus:ring-teal-700/20 disabled:bg-slate-100"
          />
        </div>

        <div className="flex items-center gap-2">
          <label htmlFor="max-pages-select" className="sr-only">
            Max pages to scan
          </label>
          <select
            id="max-pages-select"
            value={maxPages}
            onChange={(e) => setMaxPages(Number(e.target.value))}
            disabled={isSubmitting}
            className="h-12 rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-slate-700 shadow-sm focus:border-teal-700"
          >
            <option value={1}>1 page</option>
            <option value={3}>Up to 3 pages</option>
            <option value={5}>Up to 5 pages</option>
            <option value={10}>Up to 10 pages</option>
          </select>

          <button
            type="submit"
            disabled={isSubmitting}
            className="inline-flex h-12 items-center justify-center gap-2 rounded-lg bg-teal-700 px-6 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                Starting…
              </>
            ) : (
              <>
                Run Scan
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </>
            )}
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          data-testid="scan-error"
          className="mt-3 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800"
        >
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}
    </form>
  );
}
