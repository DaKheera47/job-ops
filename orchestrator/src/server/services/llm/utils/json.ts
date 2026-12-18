import { logger } from "@infra/logger";

export function stripMarkdownCodeFences(content: string): string {
  // Remove only an enclosing Markdown fence in linear time, never backticks
  // inside JSON values.
  const trimmed = content.trim();
  if (
    !trimmed.startsWith("```") ||
    !trimmed.endsWith("```") ||
    trimmed.length < 6
  ) {
    return trimmed;
  }

  let inner = trimmed.slice(3, -3);
  if (
    inner.slice(0, 4).toLowerCase() === "json" &&
    (inner.length === 4 || !/[a-z0-9_-]/i.test(inner[4]))
  ) {
    inner = inner.slice(4);
  }

  return inner.trim();
}

export function isPlainJsonObject(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseJsonContent<T>(content: string, jobId?: string): T {
  const candidate = stripMarkdownCodeFences(content);

  // Prefer the complete value. Cropping to braces first corrupts valid arrays
  // and JSON strings, even when the provider already returned valid JSON.
  let initialError: unknown;
  try {
    return JSON.parse(candidate) as T;
  } catch (error) {
    initialError = error;
    // Some providers surround an object with prose; retain that fallback.
  }

  const firstBrace = candidate.indexOf("{");
  const lastBrace = candidate.lastIndexOf("}");

  if (
    firstBrace !== -1 &&
    lastBrace !== -1 &&
    lastBrace > firstBrace &&
    (firstBrace > 0 || lastBrace < candidate.length - 1)
  ) {
    const extracted = candidate.substring(firstBrace, lastBrace + 1);
    try {
      return JSON.parse(extracted) as T;
    } catch (error) {
      logger.error("Failed to parse LLM JSON content", {
        jobId: jobId ?? "unknown",
        sample: extracted.substring(0, 200),
      });
      throw new Error(
        `Failed to parse JSON response: ${error instanceof Error ? error.message : "unknown"}`,
      );
    }
  }

  logger.error("Failed to parse LLM JSON content", {
    jobId: jobId ?? "unknown",
    sample: candidate.substring(0, 200),
  });
  throw new Error(
    `Failed to parse JSON response: ${initialError instanceof Error ? initialError.message : "unknown"}`,
  );
}
