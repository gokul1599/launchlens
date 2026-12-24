import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { LaunchLensApiError, normalizeApiBaseUrl } from "./api-client.js";

export type CliOutputFormat = "table" | "json" | "html" | "pdf";
export type CliMode = "local" | "remote";
export type CliFailOnSeverity = "critical" | "high" | "medium" | "low";

export interface LaunchLensConfig {
  apiUrl?: string;
  mode?: CliMode;
  maxPages?: number;
  timeout?: number;
  formats?: CliOutputFormat[];
  output?: string;
  failOn?: CliFailOnSeverity;
  failOnScoreBelow?: number;
  failOnA11yBelow?: number;
  failOnIncomplete?: boolean;
  aiSummary?: boolean;
}

export const DEFAULT_CONFIG_FILENAME = "launchlens.config.json";

const ALLOWED_FORMATS = new Set<CliOutputFormat>(["table", "json", "html", "pdf"]);
const ALLOWED_MODES = new Set<CliMode>(["local", "remote"]);
const ALLOWED_FAIL_ON = new Set<CliFailOnSeverity>(["critical", "high", "medium", "low"]);
const FORBIDDEN_SECRET_KEYS = new Set([
  "apikey",
  "api_key",
  "groqapikey",
  "groq_api_key",
  "accesstoken",
  "access_token",
  "token",
  "secret",
  "password",
  "authorization",
  "credentials",
]);
const ALLOWED_KEYS = new Set([
  "apiUrl",
  "mode",
  "maxPages",
  "timeout",
  "formats",
  "output",
  "failOn",
  "failOnScoreBelow",
  "failOnA11yBelow",
  "failOnIncomplete",
  "aiSummary",
]);

function invalidConfig(message: string): never {
  throw new LaunchLensApiError(`Invalid configuration: ${message}`, "validation");
}

function assertPositiveInt(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    invalidConfig(`"${field}" must be an integer between ${min} and ${max}.`);
  }
  return value;
}

export function validateConfigObject(raw: unknown): LaunchLensConfig {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    invalidConfig("Configuration file must contain a JSON object.");
  }

  const record = raw as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (FORBIDDEN_SECRET_KEYS.has(key.toLowerCase())) {
      invalidConfig(
        `Field "${key}" is not allowed. Never store API keys, credentials, or capability tokens in configuration files.`,
      );
    }
    if (!ALLOWED_KEYS.has(key)) {
      invalidConfig(`Unknown field "${key}".`);
    }
  }

  const config: LaunchLensConfig = {};

  if (record.apiUrl !== undefined) {
    if (typeof record.apiUrl !== "string" || record.apiUrl.trim().length === 0) {
      invalidConfig(`"apiUrl" must be a non-empty http(s) URL string.`);
    }
    config.apiUrl = normalizeApiBaseUrl(record.apiUrl);
  }

  if (record.mode !== undefined) {
    if (record.mode === "local") {
      invalidConfig(
        '"mode": "local" is not supported by the hosted-only @launchlens/cli package. Use "remote" or run @launchlens/cli-local inside the monorepo.',
      );
    }
    if (typeof record.mode !== "string" || !ALLOWED_MODES.has(record.mode as CliMode)) {
      invalidConfig(`"mode" must be "remote".`);
    }
    config.mode = record.mode as CliMode;
  }

  if (record.maxPages !== undefined) {
    config.maxPages = assertPositiveInt(record.maxPages, "maxPages", 1, 20);
  }

  if (record.timeout !== undefined) {
    config.timeout = assertPositiveInt(record.timeout, "timeout", 5000, 600_000);
  }

  if (record.formats !== undefined) {
    if (!Array.isArray(record.formats) || record.formats.length === 0) {
      invalidConfig(`"formats" must be a non-empty array of "table", "json", "html", or "pdf".`);
    }
    const deduped: CliOutputFormat[] = [];
    for (const item of record.formats) {
      if (typeof item !== "string" || !ALLOWED_FORMATS.has(item as CliOutputFormat)) {
        invalidConfig(
          `"formats" contains invalid value "${String(item)}". Allowed: table, json, html, pdf.`,
        );
      }
      const fmt = item as CliOutputFormat;
      if (!deduped.includes(fmt)) {
        deduped.push(fmt);
      }
    }
    config.formats = deduped;
  }

  if (record.output !== undefined) {
    if (typeof record.output !== "string" || record.output.trim().length === 0 || record.output.includes("\0")) {
      invalidConfig(`"output" must be a non-empty path string.`);
    }
    config.output = record.output;
  }

  if (record.failOn !== undefined) {
    if (typeof record.failOn !== "string" || !ALLOWED_FAIL_ON.has(record.failOn as CliFailOnSeverity)) {
      invalidConfig(`"failOn" must be one of "critical", "high", "medium", or "low".`);
    }
    config.failOn = record.failOn as CliFailOnSeverity;
  }

  if (record.failOnScoreBelow !== undefined) {
    config.failOnScoreBelow = assertPositiveInt(record.failOnScoreBelow, "failOnScoreBelow", 0, 100);
  }

  if (record.failOnA11yBelow !== undefined) {
    config.failOnA11yBelow = assertPositiveInt(record.failOnA11yBelow, "failOnA11yBelow", 0, 100);
  }

  if (record.failOnIncomplete !== undefined) {
    if (typeof record.failOnIncomplete !== "boolean") {
      invalidConfig(`"failOnIncomplete" must be a boolean.`);
    }
    config.failOnIncomplete = record.failOnIncomplete;
  }

  if (record.aiSummary !== undefined) {
    if (typeof record.aiSummary !== "boolean") {
      invalidConfig(`"aiSummary" must be a boolean.`);
    }
    config.aiSummary = record.aiSummary;
  }

  return config;
}

export interface LoadedConfigResult {
  config: LaunchLensConfig;
  sourcePath: string | null;
}

export async function loadConfigFile(options?: {
  explicitPath?: string;
  cwd?: string;
}): Promise<LoadedConfigResult> {
  const cwd = options?.cwd ?? process.cwd();
  const hasExplicit = options?.explicitPath !== undefined;

  if (hasExplicit) {
    const trimmed = options.explicitPath!.trim();
    if (!trimmed || trimmed.includes("\0")) {
      invalidConfig("Invalid --config path.");
    }
    const resolved = path.resolve(cwd, trimmed);
    let content: string;
    try {
      content = await readFile(resolved, "utf8");
    } catch {
      invalidConfig(`Configuration file not found or unreadable: ${resolved}`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch {
      invalidConfig(`Configuration file contains invalid JSON: ${resolved}`);
    }
    return {
      config: validateConfigObject(parsed),
      sourcePath: resolved,
    };
  }

  const discovered = path.join(cwd, DEFAULT_CONFIG_FILENAME);
  try {
    await access(discovered);
  } catch {
    return { config: {}, sourcePath: null };
  }

  let content: string;
  try {
    content = await readFile(discovered, "utf8");
  } catch {
    invalidConfig(`Configuration file unreadable: ${discovered}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    invalidConfig(`Configuration file contains invalid JSON: ${discovered}`);
  }
  return {
    config: validateConfigObject(parsed),
    sourcePath: discovered,
  };
}
