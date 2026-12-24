import { redactToken } from "../../../cli/dist/api-client.js";
import { PR_COMMENT_MARKER } from "./comment-renderer.ts";
import type { PrCommentPublishResult, PrEventMetadata } from "./types.ts";

export interface PublishPrCommentParams {
  enabled: boolean;
  githubToken?: string;
  prContext: PrEventMetadata;
  body: string;
  apiBaseUrl?: string;
  fetchImpl?: typeof fetch;
}

interface GithubCommentItem {
  id: number;
  body?: string;
  html_url?: string;
}

function safeErr(err: unknown, token?: string): string {
  const msg = err instanceof Error ? err.message : String(err);
  return redactToken(msg, token);
}

export async function publishPrComment(
  params: PublishPrCommentParams,
): Promise<PrCommentPublishResult> {
  if (!params.enabled) {
    return { status: "skipped_disabled", message: "PR commenting is disabled." };
  }

  const { prContext } = params;
  if (!prContext.owner || !prContext.repo || !prContext.pullRequestNumber) {
    return {
      status: "skipped_no_pr",
      message: "No pull request context available for commenting.",
    };
  }

  if (prContext.isFork) {
    return {
      status: "skipped_fork",
      message: "Skipping PR comment for fork pull request (read-only safety policy).",
    };
  }

  const token = (params.githubToken ?? "").trim();
  if (!token) {
    return {
      status: "skipped_missing_token",
      message: "GitHub token not provided; skipping PR comment.",
    };
  }

  const fetchImpl = params.fetchImpl ?? globalThis.fetch;
  const apiBase = (params.apiBaseUrl ?? "https://api.github.com").replace(/\/+$/, "");
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "Content-Type": "application/json",
    "X-GitHub-Api-Version": "2022-11-28",
  };

  const MAX_COMMENT_PAGES = 5;
  const baseCommentsUrl = `${apiBase}/repos/${encodeURIComponent(prContext.owner)}/${encodeURIComponent(prContext.repo)}/issues/${prContext.pullRequestNumber}/comments`;

  try {
    let existing: GithubCommentItem | undefined;
    for (let page = 1; page <= MAX_COMMENT_PAGES; page++) {
      const listRes = await fetchImpl(`${baseCommentsUrl}?per_page=100&page=${page}`, {
        method: "GET",
        headers,
      });
      if (!listRes.ok) {
        return {
          status: "failed",
          message: `Failed to list PR comments (HTTP ${listRes.status}).`,
        };
      }

      const parsed = (await listRes.json().catch(() => null)) as GithubCommentItem[] | null;
      if (!Array.isArray(parsed)) {
        return {
          status: "failed",
          message: "Failed to parse PR comments response from GitHub API.",
        };
      }

      existing = parsed.find(
        (c) => typeof c.body === "string" && c.body.includes(PR_COMMENT_MARKER),
      );
      if (existing || parsed.length < 100) {
        break;
      }
    }

    if (existing) {
      const patchUrl = `${apiBase}/repos/${encodeURIComponent(prContext.owner)}/${encodeURIComponent(prContext.repo)}/issues/comments/${existing.id}`;
      const patchRes = await fetchImpl(patchUrl, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ body: params.body }),
      });

      if (patchRes.ok) {
        const updated = (await patchRes.json().catch(() => ({}))) as Partial<GithubCommentItem>;
        return {
          status: "updated",
          commentId: updated.id ?? existing.id,
          commentUrl: updated.html_url ?? existing.html_url,
          message: `Updated existing LaunchLens PR comment #${existing.id}.`,
        };
      }

      // Comment may have been deleted between list and patch; recreate cleanly
      if (patchRes.status !== 404) {
        return {
          status: "failed",
          message: `Failed to update PR comment #${existing.id} (HTTP ${patchRes.status}).`,
        };
      }
    }

    const createRes = await fetchImpl(baseCommentsUrl, {
      method: "POST",
      headers,
      body: JSON.stringify({ body: params.body }),
    });

    if (!createRes.ok) {
      return {
        status: "failed",
        message: `Failed to create PR comment (HTTP ${createRes.status}).`,
      };
    }

    const created = (await createRes.json().catch(() => ({}))) as Partial<GithubCommentItem>;
    return {
      status: "created",
      commentId: created.id,
      commentUrl: created.html_url,
      message: `Created LaunchLens PR comment #${created.id ?? "unknown"}.`,
    };
  } catch (err) {
    return {
      status: "failed",
      message: `GitHub PR comment request failed: ${safeErr(err, token)}`,
    };
  }
}
