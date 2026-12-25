/**
 * Settings page helpers.
 */

import { mapGlmProviderAlias } from "@shared/settings-registry";
import type { ResumeProjectsSettings } from "@shared/types";
import { arraysEqual } from "@/lib/utils";

export function resumeProjectsEqual(
  a: ResumeProjectsSettings,
  b: ResumeProjectsSettings,
) {
  return (
    a.maxProjects === b.maxProjects &&
    arraysEqual(a.lockedProjectIds, b.lockedProjectIds) &&
    arraysEqual(a.aiSelectableProjectIds, b.aiSelectableProjectIds)
  );
}

export const formatSecretHint = (hint: string | null) =>
  hint ? `${hint}********` : "Not set";

export const LLM_PROVIDERS = [
  "atlascloud",
  "litellm",
  "openrouter",
  "orcarouter",
  "requesty",
  "api_route",
  "trustedrouter",
  "lmstudio",
  "ollama",
  "openai",
  "anthropic",
  "openai_compatible",
  "glm",
  "gemini",
  "gemini_cli",
  "claude_cli",
  "codex",
] as const;

export type LlmProviderId = (typeof LLM_PROVIDERS)[number];
export const LLM_MODEL_SUGGESTION_PROVIDERS = [
  "atlascloud",
  "litellm",
  "openai",
  "anthropic",
  "glm",
  "gemini",
  "gemini_cli",
  "claude_cli",
  "ollama",
  "requesty",
  "api_route",
  "trustedrouter",
  "orcarouter",
] as const;

export const LLM_PROVIDER_LABELS: Record<LlmProviderId, string> = {
  atlascloud: "Atlas Cloud",
  litellm: "LiteLLM",
  openrouter: "OpenRouter",
  orcarouter: "OrcaRouter",
  requesty: "Requesty",
  api_route: "API Route",
  trustedrouter: "TrustedRouter",
  lmstudio: "LM Studio",
  ollama: "Ollama",
  openai: "OpenAI",
  anthropic: "Claude (Anthropic)",
  openai_compatible: "OpenAI-compatible",
  glm: "GLM",
  gemini: "Gemini",
  gemini_cli: "Gemini (CLI)",
  claude_cli: "Claude (CLI)",
  codex: "Codex",
};

const PROVIDERS_WITH_API_KEY = new Set<LlmProviderId>([
  "atlascloud",
  "openrouter",
  "orcarouter",
  "requesty",
  "api_route",
  "trustedrouter",
  "openai",
  "anthropic",
  "openai_compatible",
  "glm",
  "gemini",
]);

const PROVIDERS_WITH_OPTIONAL_API_KEY = new Set<LlmProviderId>([
  "litellm",
  "ollama",
]);

const PROVIDERS_WITH_BASE_URL = new Set<LlmProviderId>([
  "litellm",
  "lmstudio",
  "ollama",
  "openai_compatible",
  "glm",
]);

const PROVIDER_HINTS: Record<LlmProviderId, string> = {
  atlascloud:
    "Atlas Cloud provides OpenAI-compatible access to hosted text models with one API key.",
  litellm:
    "LiteLLM is a self-hosted AI gateway: one endpoint for 100+ providers (OpenAI, Anthropic, Gemini, Bedrock, Azure, Vertex AI, Ollama) with virtual keys, budgets and fallbacks.",
  openrouter:
    "OpenRouter uses your API key and supports model routing across providers.",
  orcarouter:
    "OrcaRouter uses your API key and routes requests across providers through an OpenAI-compatible endpoint with adaptive routing and guardrails.",
  requesty:
    "Requesty uses your API key and routes requests across providers through an OpenAI-compatible endpoint.",
  api_route:
    "API Route uses your API key with an OpenAI-compatible endpoint. Select an exact model ID available to your key.",
  trustedrouter:
    "TrustedRouter uses your API key and routes requests across providers through an OpenAI-compatible endpoint.",
  lmstudio: "LM Studio runs locally via its OpenAI-compatible server.",
  ollama:
    "Ollama typically runs locally. Add an API key only for Ollama-compatible endpoints protected by bearer auth.",
  openai: "OpenAI uses the Responses API with structured outputs.",
  anthropic:
    "Claude uses Anthropic's native Messages API with your Anthropic API key.",
  openai_compatible:
    "Use a bearer token with any chat-completions-compatible endpoint.",
  glm: "GLM uses the Z.AI chat completions API (OpenAI-compatible) with your API key.",
  gemini: "Gemini uses the native AI Studio API and requires a key.",
  gemini_cli:
    "Gemini (CLI) runs the official Google Gemini CLI on this host using your OAuth session or CLI API key — no JobOps LLM key.",
  claude_cli:
    "Claude (CLI) runs the official Claude Code CLI on this host using your subscription token or API key — no JobOps LLM key.",
  codex:
    "Codex runs through a local app-server process and uses your Codex login session.",
};

const PROVIDER_KEY_HELPERS: Record<
  LlmProviderId,
  { text: string; href?: string }
> = {
  atlascloud: {
    text: "Create a key at atlascloud.ai",
    href: "https://www.atlascloud.ai/console/api-keys",
  },
  litellm: {
    text: "Optional virtual key issued by your LiteLLM proxy",
    href: "https://docs.litellm.ai/docs/proxy/virtual_keys",
  },
  openrouter: {
    text: "Create a key at openrouter.ai",
    href: "https://openrouter.ai/keys",
  },
  orcarouter: {
    text: "Create a key at orcarouter.ai/console",
    href: "https://www.orcarouter.ai/console",
  },
  requesty: {
    text: "Create a key at app.requesty.ai/api-keys",
    href: "https://app.requesty.ai/api-keys",
  },
  api_route: {
    text: "Create a key at api-route.com/api-keys",
    href: "https://www.api-route.com/api-keys",
  },
  trustedrouter: {
    text: "Create a key at trustedrouter.com/console/api-keys",
    href: "https://trustedrouter.com/console/api-keys?utm_source=jobops",
  },
  lmstudio: { text: "No API key required for LM Studio" },
  ollama: {
    text: "Optional bearer token for Ollama-compatible endpoints that require auth",
  },
  openai: {
    text: "Create a key at platform.openai.com",
    href: "https://platform.openai.com/api-keys",
  },
  anthropic: {
    text: "Create a key at platform.claude.com",
    href: "https://platform.claude.com/settings/keys",
  },
  openai_compatible: {
    text: "Use the bearer token issued by your compatible provider",
  },
  glm: {
    text: "Create a key at z.ai",
    href: "https://z.ai/manage-apikey/apikey-list",
  },
  gemini: {
    text: "Create a key at aistudio.google.com/api-keys",
    href: "https://aistudio.google.com/app/apikey",
  },
  gemini_cli: {
    text: "Authenticate with the Gemini CLI (gemini login / OAuth); see docs link below",
  },
  claude_cli: {
    text: "Authenticate with the Claude CLI (claude setup-token); see docs link below",
  },
  codex: { text: "No API key required when Codex is authenticated locally" },
};

const BASE_URL_PROVIDERS = [
  "litellm",
  "lmstudio",
  "ollama",
  "openai_compatible",
  "glm",
] as const;
type BaseUrlProviderId = (typeof BASE_URL_PROVIDERS)[number];

const PROVIDER_BASE_URLS: Record<BaseUrlProviderId, string> = {
  litellm: "http://localhost:4000",
  lmstudio: "http://localhost:1234",
  ollama: "http://localhost:11434",
  openai_compatible: "https://api.example.com/v1/chat/completions",
  glm: "https://api.z.ai/api/paas/v4",
};

export function normalizeLlmProvider(
  value: string | null | undefined,
): LlmProviderId {
  const normalized = value?.trim().toLowerCase();
  if (!normalized) return "openrouter";
  const normalizedId = normalized.replace(/[-.]/g, "_");
  if (normalizedId === "claude") return "anthropic";
  if (normalizedId === "openai_compatible") return "openai_compatible";
  const mapped = mapGlmProviderAlias(normalizedId);
  return (LLM_PROVIDERS as readonly string[]).includes(mapped)
    ? (mapped as LlmProviderId)
    : "openrouter";
}

export function supportsLlmModelSuggestions(
  provider: string | null | undefined,
): boolean {
  const normalizedProvider = normalizeLlmProvider(provider);
  return (LLM_MODEL_SUGGESTION_PROVIDERS as readonly string[]).includes(
    normalizedProvider,
  );
}

export function getLlmProviderConfig(provider: string | null | undefined) {
  const normalizedProvider = normalizeLlmProvider(provider);
  const requiresApiKey = PROVIDERS_WITH_API_KEY.has(normalizedProvider);
  const showApiKey =
    requiresApiKey || PROVIDERS_WITH_OPTIONAL_API_KEY.has(normalizedProvider);
  const showBaseUrl = PROVIDERS_WITH_BASE_URL.has(normalizedProvider);
  const baseUrlPlaceholder = showBaseUrl
    ? PROVIDER_BASE_URLS[normalizedProvider as BaseUrlProviderId]
    : "";
  const baseUrlHelper = showBaseUrl
    ? normalizedProvider === "openai_compatible"
      ? "Enter a base URL or a full /v1/chat/completions endpoint."
      : normalizedProvider === "litellm"
        ? "Default: http://localhost:4000. From Docker Desktop, use http://host.docker.internal:4000, or the proxy service name when both run in one Compose project."
        : normalizedProvider === "ollama"
          ? "Default: http://localhost:11434. From Docker Desktop, use http://host.docker.internal:11434. On Linux Docker, use a container-reachable host gateway such as http://172.17.0.1:11434."
          : `Default: ${baseUrlPlaceholder}`
    : "";
  const providerHint = PROVIDER_HINTS[normalizedProvider];
  const keyHelper = PROVIDER_KEY_HELPERS[normalizedProvider];

  return {
    normalizedProvider,
    label: LLM_PROVIDER_LABELS[normalizedProvider],
    showApiKey,
    showBaseUrl,
    requiresApiKey,
    baseUrlPlaceholder,
    baseUrlHelper,
    providerHint,
    keyHelperText: keyHelper.text,
    keyHelperHref: keyHelper.href ?? null,
  };
}
