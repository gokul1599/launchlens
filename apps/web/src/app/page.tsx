import {
  Accessibility,
  Gauge,
  Link2Off,
  Search,
  ShieldCheck,
  Smartphone,
  Terminal,
} from "lucide-react";
import { ScanForm } from "@/components/ScanForm";
import { ReportDashboard } from "@/components/ReportDashboard";
import { SAMPLE_REPORT } from "@/lib/sample-report";

function GitHubIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
      className={className}
    >
      <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
    </svg>
  );
}

const AUDIT_ENGINES = [
  {
    name: "Performance",
    icon: Gauge,
    description:
      "Lighthouse laboratory measurements for LCP, CLS, TBT, FCP, and Speed Index—distinct from field data.",
  },
  {
    name: "Accessibility",
    icon: Accessibility,
    description:
      "Automated axe-core WCAG 2.2 AA checks for alt text, form labels, contrast, language, and heading order.",
  },
  {
    name: "SEO Basics",
    icon: Search,
    description:
      "Deterministic checks for titles, meta descriptions, canonicals, robots directives, and Open Graph tags.",
  },
  {
    name: "Broken Links",
    icon: Link2Off,
    description:
      "Verifies internal and external links, redirect chains, and loops with conservative timeouts.",
  },
  {
    name: "Mobile Layout",
    icon: Smartphone,
    description:
      "Playwright viewport testing for missing viewport meta, horizontal overflow, and readable body text.",
  },
  {
    name: "Security Headers",
    icon: ShieldCheck,
    description:
      "Inspects HTTPS, HSTS, CSP, X-Content-Type-Options, Referrer-Policy, and Permissions-Policy.",
  },
];

const WORKFLOW_STEPS = [
  { step: "1. Detect", text: "Playwright, Lighthouse, and axe-core inspect live rendered pages." },
  { step: "2. Explain", text: "Every issue states what is wrong, where it is, and who it affects." },
  { step: "3. Prioritize", text: "Findings are ranked from Critical to Info with clear evidence." },
  { step: "4. Fix", text: "Concrete remediation steps and copyable code examples." },
  { step: "5. Verify", text: "Exact steps to confirm the fix in DevTools or CI." },
];

export default function HomePage() {
  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-teal-700 focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-white"
      >
        Skip to main content
      </a>
      {/* Top Navigation — Dark Navy & Graphite Foundation */}
      <header className="border-b border-slate-800 bg-slate-950 text-slate-100">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-4 sm:px-6">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-teal-700 text-sm font-bold text-white">
              LL
            </div>
            <span className="text-lg font-bold tracking-tight text-white">LaunchLens</span>
            <span className="hidden rounded-full bg-slate-800 px-2 py-0.5 text-xs font-medium text-slate-300 ring-1 ring-slate-700 sm:inline-block">
              Apache-2.0
            </span>
          </div>

          <nav aria-label="Primary" className="flex items-center gap-3 text-sm font-medium sm:gap-5">
            <a href="#features" className="hidden text-slate-300 hover:text-white sm:inline-block">
              Checks
            </a>
            <a href="#sample-report" className="hidden text-slate-300 hover:text-white sm:inline-block">
              Sample Report
            </a>
            <a href="#cli" className="hidden text-slate-300 hover:text-white sm:inline-block">
              CLI &amp; CI
            </a>
            <a
              href="https://github.com/gokul1599/launchlens"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-slate-200 hover:bg-slate-800"
            >
              <GitHubIcon className="h-4 w-4" />
              GitHub
            </a>
          </nav>
        </div>
      </header>

      <main id="main-content">
        {/* Hero */}
        <section className="border-b border-slate-800 bg-slate-900 py-16 text-white sm:py-20">
          <div className="mx-auto max-w-6xl px-4 sm:px-6">
            <p className="text-sm font-semibold uppercase tracking-wider text-teal-400">
              Open-Source Website Quality Intelligence
            </p>
            <h1 className="mt-3 max-w-3xl text-3xl font-bold tracking-tight text-white sm:text-5xl">
              Don&apos;t just launch your website. Know it&apos;s ready.
            </h1>
            <p className="mt-4 max-w-2xl text-base leading-relaxed text-slate-300 sm:text-lg">
              Run real Playwright, Lighthouse, and axe-core audits on any public URL. Get
              evidence-backed findings, visitor impact explanations, and copyable fixes—no AI
              required.
            </p>

            <div className="mt-8">
              <ScanForm />
            </div>

            <p className="mt-3 text-xs text-slate-400">
              SSRF-protected · Private/localhost URLs blocked on hosted scanner · Anonymous reports
              expire after 7 days
            </p>
          </div>
        </section>

        {/* How It Works */}
        <section className="border-b border-slate-200 bg-slate-50 py-12">
          <div className="mx-auto max-w-6xl px-4 sm:px-6">
            <h2 className="text-sm font-bold uppercase tracking-wider text-slate-500">
              Core Workflow
            </h2>
            <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
              {WORKFLOW_STEPS.map((item) => (
                <div
                  key={item.step}
                  className="rounded-xl border border-slate-200 bg-white p-4"
                >
                  <div className="text-sm font-bold text-teal-800">{item.step}</div>
                  <p className="mt-1 text-xs leading-relaxed text-slate-600">{item.text}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* 6 Engines */}
        <section id="features" className="border-b border-slate-200 bg-white py-16">
          <div className="mx-auto max-w-6xl px-4 sm:px-6">
            <h2 className="text-2xl font-bold text-slate-900">Six deterministic audit engines</h2>
            <p className="mt-2 max-w-2xl text-sm text-slate-600">
              Every score is backed by observable DOM, HTTP, and laboratory metrics. Unexecuted
              checks are marked unassessed—never guessed.
            </p>

            <div className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {AUDIT_ENGINES.map((engine) => {
                const Icon = engine.icon;
                return (
                  <div
                    key={engine.name}
                    className="rounded-xl border border-slate-200 bg-slate-50/50 p-5"
                  >
                    <Icon className="h-5 w-5 text-teal-700" aria-hidden="true" />
                    <h3 className="mt-3 font-bold text-slate-900">{engine.name}</h3>
                    <p className="mt-1.5 text-sm leading-relaxed text-slate-600">
                      {engine.description}
                    </p>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* Sample Report */}
        <section id="sample-report" className="border-b border-slate-200 bg-slate-50 py-16">
          <div className="mx-auto max-w-6xl px-4 sm:px-6">
            <div className="mb-8">
              <h2 className="text-2xl font-bold text-slate-900">Interactive Sample Report</h2>
              <p className="mt-1 text-sm text-slate-600">
                Explore how LaunchLens turns raw audit signals into clear explanations and fixes.
              </p>
            </div>
            <ReportDashboard report={SAMPLE_REPORT} isSample />
          </div>
        </section>

        {/* CLI & GitHub Action */}
        <section id="cli" className="border-b border-slate-200 bg-white py-16">
          <div className="mx-auto max-w-6xl px-4 sm:px-6">
            <div className="grid gap-8 lg:grid-cols-2">
              <div>
                <div className="inline-flex items-center gap-2 text-sm font-semibold text-teal-700">
                  <Terminal className="h-4 w-4" aria-hidden="true" />
                  Developer CLI &amp; GitHub Action
                </div>
                <h2 className="mt-2 text-2xl font-bold text-slate-900">
                  One scanning engine everywhere
                </h2>
                <p className="mt-2 text-sm leading-relaxed text-slate-600">
                  Run LaunchLens locally from your terminal or block regressions in CI/CD without
                  requiring a cloud account or AI API key.
                </p>
              </div>
              <pre className="min-w-0 overflow-x-auto rounded-xl bg-slate-900 p-5 font-mono text-xs leading-relaxed text-slate-100">
                <code>{`npx launchlens scan https://example.com \\
  --format json,html,pdf \\
  --output ./reports \\
  --max-pages 5 \\
  --fail-on high`}</code>
              </pre>
            </div>
          </div>
        </section>

        {/* Open-Source Contribution */}
        <section className="bg-slate-50 py-14">
          <div className="mx-auto flex max-w-6xl flex-col justify-between gap-6 px-4 sm:px-6 md:flex-row md:items-center">
            <div>
              <h2 className="text-xl font-bold text-slate-900">Built in the open (Apache-2.0)</h2>
              <p className="mt-1 max-w-2xl text-sm text-slate-600">
                LaunchLens is free, open-source software. Core scanning, recommendations, exports,
                CLI, and CI workflows work locally without paid subscriptions or mandatory AI keys.
              </p>
            </div>
            <div className="flex flex-wrap gap-3">
              <a
                href="https://github.com/gokul1599/launchlens"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800"
              >
                <GitHubIcon className="h-4 w-4" />
                View on GitHub
              </a>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-slate-200 bg-slate-50 py-8 text-center text-xs text-slate-500">
        LaunchLens · Open-source under Apache-2.0 ·{" "}
        <a
          href="https://github.com/gokul1599/launchlens"
          className="underline hover:text-slate-800"
        >
          github.com/gokul1599/launchlens
        </a>
      </footer>
    </div>
  );
}
