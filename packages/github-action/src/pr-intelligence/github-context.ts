import { readFile } from "node:fs/promises";
import type { PrEventMetadata } from "./types.ts";

const SUPPORTED_PR_ACTIONS = new Set([
  "opened",
  "reopened",
  "synchronize",
  "ready_for_review",
]);

function splitRepository(repoFull: string): { owner: string; repo: string } {
  const parts = repoFull.split("/");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { owner: "", repo: "" };
  }
  return { owner: parts[0], repo: parts[1] };
}

function safeString(val: unknown, maxLen = 256): string | undefined {
  if (typeof val !== "string") return undefined;
  const cleaned = val.replace(/[\r\n\0]+/g, " ").trim();
  if (!cleaned) return undefined;
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 3)}...` : cleaned;
}

export async function readPrEventContext(
  env: Record<string, string | undefined> = process.env,
): Promise<PrEventMetadata> {
  const eventName = (env.GITHUB_EVENT_NAME ?? "").trim();
  const repository = (env.GITHUB_REPOSITORY ?? "").trim();
  const { owner, repo } = splitRepository(repository);
  const commitSha = safeString(env.GITHUB_SHA, 64);

  const base: PrEventMetadata = {
    eventName,
    repository,
    owner,
    repo,
    commitSha,
    isFork: false,
    isSupportedPrEvent: false,
  };

  if (eventName !== "pull_request") {
    return base;
  }

  const eventPath = env.GITHUB_EVENT_PATH;
  if (!eventPath) {
    return base;
  }

  let payload: Record<string, unknown>;
  try {
    const raw = await readFile(eventPath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return base;
    }
    payload = parsed as Record<string, unknown>;
  } catch {
    return base;
  }

  const action = safeString(payload.action, 64);
  const pr =
    payload.pull_request && typeof payload.pull_request === "object"
      ? (payload.pull_request as Record<string, unknown>)
      : undefined;

  if (!pr) {
    return { ...base, eventAction: action };
  }

  const prNumber =
    typeof pr.number === "number" && Number.isInteger(pr.number) && pr.number > 0
      ? pr.number
      : undefined;

  const head =
    pr.head && typeof pr.head === "object"
      ? (pr.head as Record<string, unknown>)
      : undefined;
  const baseRef =
    pr.base && typeof pr.base === "object"
      ? (pr.base as Record<string, unknown>)
      : undefined;
  const headRepo =
    head?.repo && typeof head.repo === "object"
      ? (head.repo as Record<string, unknown>)
      : undefined;
  const baseRepo =
    baseRef?.repo && typeof baseRef.repo === "object"
      ? (baseRef.repo as Record<string, unknown>)
      : undefined;
  const user =
    pr.user && typeof pr.user === "object"
      ? (pr.user as Record<string, unknown>)
      : undefined;

  const headFull = safeString(headRepo?.full_name, 200);
  const baseFull = safeString(baseRepo?.full_name, 200) ?? repository;
  // Fail closed: if headRepo is null/missing (e.g. deleted fork), treat as a fork PR
  const isFork =
    headRepo === undefined ||
    headRepo.fork === true ||
    (headFull !== undefined && baseFull.length > 0 && headFull !== baseFull);

  return {
    eventName,
    eventAction: action,
    repository,
    owner,
    repo,
    pullRequestNumber: prNumber,
    pullRequestTitle: safeString(pr.title, 180),
    sourceBranch: safeString(head?.ref, 128),
    targetBranch: safeString(baseRef?.ref, 128),
    commitSha: safeString(head?.sha, 64) ?? commitSha,
    author: safeString(user?.login, 100),
    isFork,
    isSupportedPrEvent:
      action !== undefined && SUPPORTED_PR_ACTIONS.has(action) && prNumber !== undefined,
  };
}
