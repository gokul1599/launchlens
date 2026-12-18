import path from "node:path";
import type { NextConfig } from "next";

const monorepoRoot = path.resolve(__dirname, "../..");

const nextConfig: NextConfig = {
  // Keep Next.js workspace resolution inside LaunchLens.
  turbopack: {
    root: monorepoRoot,
  },

  // Include workspace packages in production file tracing.
  outputFileTracingRoot: monorepoRoot,

  serverExternalPackages: ["pg", "pdfkit"],

  transpilePackages: [
    "@launchlens/shared",
    "@launchlens/database",
    "@launchlens/report-generator",
    "@launchlens/recommendation-engine",
  ],

  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          {
            key: "Referrer-Policy",
            value: "strict-origin-when-cross-origin",
          },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=()",
          },
        ],
      },
    ];
  },
};

export default nextConfig;