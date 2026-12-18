import { z } from "zod";
import type { Finding } from "@launchlens/shared";

export const AiSummaryOutputSchema = z.object({
  plainLanguageSummary: z.string().min(1).max(600),
  suggestedFirstStep: z.string().min(1).max(400),
});

export type AiSummaryOutput = z.infer<typeof AiSummaryOutputSchema>;

export interface AiAdapterConfig {
  enabled: boolean;
  provider: "none" | "gemini" | "groq";
  apiKey?: string;
}

export function getAiConfigFromEnv(): AiAdapterConfig {
  const enabled = process.env.AI_ENABLED === "true";
  const providerRaw = (process.env.AI_PROVIDER ?? "none").toLowerCase();
  if (!enabled || providerRaw === "none") {
    return { enabled: false, provider: "none" };
  }
  if (providerRaw === "gemini") {
    return { enabled: true, provider: "gemini", apiKey: process.env.GEMINI_API_KEY };
  }
  if (providerRaw === "groq") {
    return { enabled: true, provider: "groq", apiKey: process.env.GROQ_API_KEY };
  }
  return { enabled: false, provider: "none" };
}

/**
 * Optional AI explanation helper.
 * Disabled by default. Never modifies scores, never invents evidence,
 * treats website content as untrusted, and validates output with Zod.
 */
export async function explainFindingWithOptionalAi(
  finding: Finding,
  config: AiAdapterConfig = getAiConfigFromEnv(),
): Promise<AiSummaryOutput | null> {
  if (!config.enabled || config.provider === "none" || !config.apiKey) {
    return null;
  }

  // Only pass sanitized metadata, never raw untrusted HTML scripts
  const safePrompt = [
    "You are explaining a deterministic website audit finding to a developer.",
    "Do not invent evidence or change severity. Respond strictly as JSON:",
    '{"plainLanguageSummary": "...", "suggestedFirstStep": "..."}',
    `Rule: ${finding.ruleId}`,
    `Category: ${finding.category}`,
    `Severity: ${finding.severity}`,
    `Title: ${finding.title}`,
    `Deterministic Explanation: ${finding.explanation}`,
  ].join("\n");

  try {
    if (config.provider === "gemini") {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(config.apiKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: safePrompt }] }],
            generationConfig: { responseMimeType: "application/json" },
          }),
          signal: AbortSignal.timeout(10000),
        },
      );
      if (!res.ok) return null;
      const json = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const text = json.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!text) return null;
      return AiSummaryOutputSchema.parse(JSON.parse(text));
    }

    if (config.provider === "groq") {
      const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${config.apiKey}`,
        },
        body: JSON.stringify({
          model: "llama-3.1-8b-instant",
          messages: [{ role: "user", content: safePrompt }],
          response_format: { type: "json_object" },
        }),
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) return null;
      const json = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const text = json.choices?.[0]?.message?.content;
      if (!text) return null;
      return AiSummaryOutputSchema.parse(JSON.parse(text));
    }
  } catch {
    return null;
  }

  return null;
}
