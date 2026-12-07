import { z } from "zod";
import {
  LOCATION_INPUT_MODE_VALUES,
  LOCATION_MATCH_STRICTNESS_VALUES,
  LOCATION_SEARCH_SCOPE_VALUES,
} from "./location-preferences";
import { getDefaultPromptTemplate } from "./prompt-template-definitions";
import {
  CHAT_STYLE_LANGUAGE_MODE_VALUES,
  CHAT_STYLE_MANUAL_LANGUAGE_VALUES,
  type ChatStyleLanguageMode,
  type ChatStyleManualLanguage,
  LLM_PROVIDER_VALUES,
  LLM_PURPOSE_VALUES,
  type LlmProviderId,
  type LlmPurposeApiKeys,
  type LlmPurposeOverrides,
  PDF_PAPER_SIZE_VALUES,
  PDF_RENDERER_VALUES,
  type PdfPaperSize,
  type PdfRenderer,
  type ResumeProjectsSettings,
  TYPST_THEME_VALUES,
  type TypstTheme,
  WEB_SEARCH_PROVIDER_VALUES,
  type WebSearchProviderId,
} from "./types/settings";

function parseNonEmptyStringOrNull(raw: string | undefined): string | null {
  return raw === undefined || raw === "" ? null : raw;
}

export const HEX_COLOR_REGEX = /^#[0-9a-fA-F]{6}$/;

function parseIntOrNull(raw: string | undefined): number | null {
  if (!raw) return null;
  const parsed = parseInt(raw, 10);
  return Number.isNaN(parsed) ? null : parsed;
}

function parseNumberOrNull(raw: string | undefined): number | null {
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseJsonArrayOrNull(raw: string | undefined): string[] | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as string[]) : null;
  } catch {
    return null;
  }
}

function parseBitBoolOrNull(raw: string | undefined): boolean | null {
  if (!raw) return null;
  if (raw === "true" || raw === "1") return true;
  if (raw === "false" || raw === "0") return false;
  return null;
}

const GLM_PROVIDER_ALIASES = new Set([
  "zhipu",
  "zhipu_ai",
  "zhipuai",
  "bigmodel",
  "zai",
  "z_ai",
]);

/**
 * Map known GLM provider aliases to "glm".
 * `normalized` should already be lowercased with separators (-, .) replaced by underscores.
 */
export function mapGlmProviderAlias(normalized: string): string {
  return GLM_PROVIDER_ALIASES.has(normalized) ? "glm" : normalized;
}

function normalizeLlmProviderOrNull(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  const normalized = raw.trim().toLowerCase().replace(/[-.]/g, "_");
  const mapped = mapGlmProviderAlias(normalized);
  if (mapped === "claude") return "anthropic";
  return mapped || null;
}

export const DEFAULT_GEMINI_MODEL = "google/gemini-3-flash-preview";
export const DEFAULT_ATLAS_CLOUD_MODEL = "deepseek-ai/deepseek-v3.2";
export const DEFAULT_API_ROUTE_MODEL = "gpt-6.1-sol";
export const DEFAULT_OPENAI_MODEL = "gpt-5.4-mini";
export const DEFAULT_ANTHROPIC_MODEL = "claude-sonnet-4-6";
export const DEFAULT_GLM_MODEL = "glm-5.1";
export const DEFAULT_INVESTIGATOR_SUMMARY_SOURCE_LIMIT = 10;
export const DEFAULT_INVESTIGATOR_SUMMARY_EXCERPT_MAX_CHARS = 500;
export const DEFAULT_INVESTIGATOR_SUMMARY_SYSTEM_PROMPT =
  "You are an expert business intelligence analyst. Return a JSON object with exactly " +
  'three keys: "summary" (detailed markdown analysis), "facts" (string array of ' +
  'verifiable claims extracted from the sources), "hypotheses" (string array of ' +
  "plausible inferences not directly stated in the sources).";
export const DEFAULT_INVESTIGATOR_SOURCE_PROVIDERS = [
  "linked_jobs",
  "company_site",
  "web_search",
];
export const DEFAULT_INVESTIGATOR_PEOPLE_PROVIDERS = ["source_text"];
export const DEFAULT_INVESTIGATOR_SALARY_PROVIDERS = [
  "job_metadata",
  "source_text",
];
export const DEFAULT_INVESTIGATOR_BING_SEARCH_ENDPOINT =
  "https://api.bing.microsoft.com/v7.0/search";
export const DEFAULT_INVESTIGATOR_BING_SEARCH_MARKET = "en-US";
export const DEFAULT_INVESTIGATOR_BING_SEARCH_RESULT_LIMIT = 8;
export const DEFAULT_WEB_SEARCH_PROVIDERS: WebSearchProviderId[] = ["bing"];
export const DEFAULT_WEB_SEARCH_RESULT_LIMIT = 8;
export const DEFAULT_WEB_SEARCH_MARKET = "en-US";
export const DEFAULT_WEB_SEARCH_BING_ENDPOINT =
  "https://api.bing.microsoft.com/v7.0/search";
export const DEFAULT_WEB_SEARCH_SEARXNG_BASE_URL = "";
export const DEFAULT_CODEX_MODEL = "gpt-5.4-mini";
export const DEFAULT_CLAUDE_CLI_MODEL = "claude-sonnet-5";

export function getDefaultModelForProvider(
  provider: string | null | undefined,
  fallbackModel?: string | null,
): string {
  const trimmedFallback = fallbackModel?.trim();
  if (trimmedFallback) {
    return trimmedFallback;
  }

  const normalizedProvider = normalizeLlmProviderOrNull(provider ?? undefined);

  if (normalizedProvider === "api_route") {
    return DEFAULT_API_ROUTE_MODEL;
  }

  if (
    normalizedProvider === "atlascloud" ||
    normalizedProvider === "atlas_cloud"
  ) {
    return DEFAULT_ATLAS_CLOUD_MODEL;
  }

  if (normalizedProvider === "openai") {
    return DEFAULT_OPENAI_MODEL;
  }

  if (normalizedProvider === "anthropic") {
    return DEFAULT_ANTHROPIC_MODEL;
  }

  if (normalizedProvider === "gemini" || normalizedProvider === "gemini_cli") {
    return DEFAULT_GEMINI_MODEL;
  }

  if (normalizedProvider === "claude_cli") {
    return DEFAULT_CLAUDE_CLI_MODEL;
  }

  if (normalizedProvider === "glm") {
    return DEFAULT_GLM_MODEL;
  }

  if (normalizedProvider === "codex") {
    return DEFAULT_CODEX_MODEL;
  }

  // Both serve whatever the operator has installed or configured, so there
  // is no model name that is right everywhere.
  if (normalizedProvider === "ollama" || normalizedProvider === "litellm") {
    return "";
  }
  return DEFAULT_GEMINI_MODEL;
}

function serializeNullableNumber(
  value: number | null | undefined,
): string | null {
  return value !== null && value !== undefined ? String(value) : null;
}

function serializeNullableJsonArray(
  value: string[] | null | undefined,
): string | null {
  return value !== null && value !== undefined ? JSON.stringify(value) : null;
}

function serializeBitBool(value: boolean | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return value ? "1" : "0";
}

function createEnumParser<const TValues extends readonly [string, ...string[]]>(
  values: TValues,
): (raw: string | undefined) => TValues[number] | null {
  const allowedValues = new Set<string>(values);

  return (raw: string | undefined): TValues[number] | null => {
    if (!raw) return null;
    return allowedValues.has(raw) ? (raw as TValues[number]) : null;
  };
}

function createEnumArrayParser<
  const TValues extends readonly [string, ...string[]],
>(values: TValues): (raw: string | undefined) => TValues[number][] | null {
  const allowedValues = new Set<string>(values);

  return (raw: string | undefined): TValues[number][] | null => {
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return null;

      const out: TValues[number][] = [];
      const seen = new Set<string>();
      for (const value of parsed) {
        if (typeof value !== "string" || !allowedValues.has(value)) {
          return null;
        }
        if (seen.has(value)) continue;
        seen.add(value);
        out.push(value as TValues[number]);
      }
      if (out.length === 0) return null;
      return out;
    } catch {
      return null;
    }
  };
}

const parseChatStyleLanguageModeOrNull = createEnumParser(
  CHAT_STYLE_LANGUAGE_MODE_VALUES,
);

const parseChatStyleManualLanguageOrNull = createEnumParser(
  CHAT_STYLE_MANUAL_LANGUAGE_VALUES,
);
const parsePdfRendererOrNull = createEnumParser(PDF_RENDERER_VALUES);
const parseTypstThemeOrNull = createEnumParser(TYPST_THEME_VALUES);
function parseWebSearchProvidersOrNull(
  raw: string | undefined,
): WebSearchProviderId[] | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return null;

    const allowed = new Set<string>(WEB_SEARCH_PROVIDER_VALUES);
    const out: WebSearchProviderId[] = [];
    const seen = new Set<string>();
    for (const value of parsed) {
      if (typeof value !== "string" || !allowed.has(value)) return null;
      if (seen.has(value)) continue;
      seen.add(value);
      out.push(value as WebSearchProviderId);
    }
    return out;
  } catch {
    return null;
  }
}
const parsePdfPaperSizeOrNull = createEnumParser(PDF_PAPER_SIZE_VALUES);

const llmPurposeOverrideSchema = z.object({
  provider: z.preprocess(
    (value) =>
      typeof value === "string" ? normalizeLlmProviderOrNull(value) : value,
    z.enum(LLM_PROVIDER_VALUES).nullable().optional(),
  ),
  baseUrl: z.preprocess(
    (value) =>
      typeof value === "string" && value.trim() === "" ? null : value,
    z.string().trim().url().max(2000).nullable().optional(),
  ),
  model: z.preprocess(
    (value) => (value === "" ? null : value),
    z.string().trim().max(200).nullable().optional(),
  ),
});

export const llmPurposeOverridesSchema = z
  .object({
    scoring: llmPurposeOverrideSchema.optional(),
    tailoring: llmPurposeOverrideSchema.optional(),
    projectSelection: llmPurposeOverrideSchema.optional(),
  })
  .strict();

export const llmPurposeApiKeysSchema = z
  .object({
    scoring: z.string().trim().max(2000).nullable().optional(),
    tailoring: z.string().trim().max(2000).nullable().optional(),
    projectSelection: z.string().trim().max(2000).nullable().optional(),
  })
  .strict();

const WORKPLACE_TYPE_VALUES = ["remote", "hybrid", "onsite"] as const;
const parseWorkplaceTypesOrNull = createEnumArrayParser(WORKPLACE_TYPE_VALUES);
const parseLocationSearchScopeOrNull = createEnumParser(
  LOCATION_SEARCH_SCOPE_VALUES,
);
const parseLocationMatchStrictnessOrNull = createEnumParser(
  LOCATION_MATCH_STRICTNESS_VALUES,
);

function parseJsonObjectOrNull<T>(raw: string | undefined): T | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as T)
      : null;
  } catch {
    return null;
  }
}

function parseLlmPurposeOverrides(
  raw: string | undefined,
): LlmPurposeOverrides | null {
  const parsed = parseJsonObjectOrNull<unknown>(raw);
  if (!parsed) return null;

  const result = llmPurposeOverridesSchema.safeParse(parsed);
  return result.success ? normalizeLlmPurposeOverrides(result.data) : null;
}

function parseLlmPurposeApiKeys(
  raw: string | undefined,
): LlmPurposeApiKeys | null {
  const parsed = parseJsonObjectOrNull<unknown>(raw);
  if (!parsed) return null;

  const result = llmPurposeApiKeysSchema.safeParse(parsed);
  return result.success ? normalizeLlmPurposeApiKeys(result.data) : null;
}

function normalizeLlmPurposeApiKeys(
  value: LlmPurposeApiKeys | null | undefined,
): LlmPurposeApiKeys | null {
  if (!value) return null;

  const out: LlmPurposeApiKeys = {};
  for (const purpose of LLM_PURPOSE_VALUES) {
    const apiKey = value[purpose]?.trim();
    if (apiKey) {
      out[purpose] = apiKey;
    }
  }

  return Object.keys(out).length > 0 ? out : null;
}

function normalizeLlmPurposeOverrides(
  value: LlmPurposeOverrides | null | undefined,
): LlmPurposeOverrides | null {
  if (!value) return null;

  const out: LlmPurposeOverrides = {};
  for (const purpose of LLM_PURPOSE_VALUES) {
    const override = value[purpose];
    if (!override) continue;

    const provider = normalizeLlmProviderOrNull(
      override.provider ?? undefined,
    ) as LlmProviderId | null;
    const baseUrl = override.baseUrl?.trim() || null;
    const model = override.model?.trim() || null;
    const normalized = {
      ...(provider ? { provider } : {}),
      ...(baseUrl ? { baseUrl } : {}),
      ...(model ? { model } : {}),
    };

    if (Object.keys(normalized).length > 0) {
      out[purpose] = normalized;
    }
  }

  return Object.keys(out).length > 0 ? out : null;
}

export const resumeProjectsSchema = z.object({
  maxProjects: z.number().int().min(0).max(100),
  lockedProjectIds: z.array(z.string().trim().min(1)).max(200),
  aiSelectableProjectIds: z.array(z.string().trim().min(1)).max(200),
});

export const settingsRegistry = {
  // --- Typed Settings ---
  model: {
    kind: "typed" as const,
    schema: z.string().trim().max(200),
    default: (): string =>
      typeof process !== "undefined"
        ? getDefaultModelForProvider(
            process.env.LLM_PROVIDER,
            process.env.MODEL,
          )
        : DEFAULT_GEMINI_MODEL,
    parse: parseNonEmptyStringOrNull,
    serialize: (value: string | null | undefined): string | null =>
      value ?? null,
  },
  llmProvider: {
    kind: "typed" as const,
    envKey: "LLM_PROVIDER",
    schema: z.preprocess(
      (v) => (typeof v === "string" ? normalizeLlmProviderOrNull(v) : v),
      z.enum(LLM_PROVIDER_VALUES).nullable(),
    ),
    default: (): string =>
      typeof process !== "undefined"
        ? normalizeLlmProviderOrNull(process.env.LLM_PROVIDER) || "openrouter"
        : "openrouter",
    parse: normalizeLlmProviderOrNull,
    serialize: (value: string | null | undefined): string | null =>
      value ?? null,
  },
  llmBaseUrl: {
    kind: "typed" as const,
    envKey: "LLM_BASE_URL",
    schema: z.preprocess(
      (v) => (v === "" ? null : v),
      z.string().trim().url().max(2000).nullable(),
    ),
    default: (): string =>
      typeof process !== "undefined" ? process.env.LLM_BASE_URL || "" : "",
    parse: parseNonEmptyStringOrNull,
    serialize: (value: string | null | undefined): string | null =>
      value ?? null,
  },
  llmPurposeOverrides: {
    kind: "typed" as const,
    schema: llmPurposeOverridesSchema,
    default: (): LlmPurposeOverrides => ({}),
    parse: (raw: string | undefined): LlmPurposeOverrides | null =>
      parseLlmPurposeOverrides(raw),
    serialize: (
      value: LlmPurposeOverrides | null | undefined,
    ): string | null => {
      const normalized = normalizeLlmPurposeOverrides(value);
      return normalized ? JSON.stringify(normalized) : null;
    },
  },
  pipelineWebhookUrl: {
    kind: "typed" as const,
    schema: z.string().trim().max(2000),
    default: (): string =>
      typeof process !== "undefined"
        ? process.env.PIPELINE_WEBHOOK_URL || process.env.WEBHOOK_URL || ""
        : "",
    parse: parseNonEmptyStringOrNull,
    serialize: (value: string | null | undefined): string | null =>
      value ?? null,
  },
  jobCompleteWebhookUrl: {
    kind: "typed" as const,
    schema: z.string().trim().max(2000),
    default: (): string =>
      typeof process !== "undefined"
        ? process.env.JOB_COMPLETE_WEBHOOK_URL || ""
        : "",
    parse: parseNonEmptyStringOrNull,
    serialize: (value: string | null | undefined): string | null =>
      value ?? null,
  },
  resumeProjects: {
    kind: "typed" as const,
    schema: resumeProjectsSchema,
    default: (): ResumeProjectsSettings => ({
      maxProjects: 20,
      lockedProjectIds: [],
      aiSelectableProjectIds: [],
    }),
    parse: (raw: string | undefined): ResumeProjectsSettings | null => {
      if (!raw) return null;
      try {
        return JSON.parse(raw);
      } catch {
        return null;
      }
    },
    serialize: (
      value: ResumeProjectsSettings | null | undefined,
    ): string | null => {
      return value ? JSON.stringify(value) : null;
    },
  },
  pdfRenderer: {
    kind: "typed" as const,
    schema: z.enum(PDF_RENDERER_VALUES),
    default: (): PdfRenderer => "rxresume",
    parse: parsePdfRendererOrNull,
    serialize: (value: PdfRenderer | null | undefined): string | null =>
      value ?? null,
  },
  typstTheme: {
    kind: "typed" as const,
    schema: z.enum(TYPST_THEME_VALUES),
    default: (): TypstTheme => "classic",
    parse: parseTypstThemeOrNull,
    serialize: (value: TypstTheme | null | undefined): string | null =>
      value ?? null,
  },
  typstBodyFont: {
    kind: "typed" as const,
    schema: z.string().trim().max(200),
    default: (): string => "",
    parse: parseNonEmptyStringOrNull,
    serialize: (value: string | null | undefined): string | null =>
      value ?? null,
  },
  typstHeadingFont: {
    kind: "typed" as const,
    schema: z.string().trim().max(200),
    default: (): string => "",
    parse: parseNonEmptyStringOrNull,
    serialize: (value: string | null | undefined): string | null =>
      value ?? null,
  },
  typstPrimaryColor: {
    kind: "typed" as const,
    schema: z
      .string()
      .trim()
      .regex(/^(#[0-9a-fA-F]{6})?$/, "Must be a 6-digit hex color or empty"),
    default: (): string => "",
    parse: parseNonEmptyStringOrNull,
    serialize: (value: string | null | undefined): string | null =>
      value ?? null,
  },
  typstTextColor: {
    kind: "typed" as const,
    schema: z
      .string()
      .trim()
      .regex(/^(#[0-9a-fA-F]{6})?$/, "Must be a 6-digit hex color or empty"),
    default: (): string => "",
    parse: parseNonEmptyStringOrNull,
    serialize: (value: string | null | undefined): string | null =>
      value ?? null,
  },
  typstBackgroundColor: {
    kind: "typed" as const,
    schema: z
      .string()
      .trim()
      .regex(/^(#[0-9a-fA-F]{6})?$/, "Must be a 6-digit hex color or empty"),
    default: (): string => "",
    parse: parseNonEmptyStringOrNull,
    serialize: (value: string | null | undefined): string | null =>
      value ?? null,
  },
  typstSecondaryBackgroundColor: {
    kind: "typed" as const,
    schema: z
      .string()
      .trim()
      .regex(/^(#[0-9a-fA-F]{6})?$/, "Must be a 6-digit hex color or empty"),
    default: (): string => "",
    parse: parseNonEmptyStringOrNull,
    serialize: (value: string | null | undefined): string | null =>
      value ?? null,
  },
  pdfPaperSize: {
    kind: "typed" as const,
    schema: z.enum(PDF_PAPER_SIZE_VALUES),
    default: (): PdfPaperSize => "auto",
    parse: parsePdfPaperSizeOrNull,
    serialize: (value: PdfPaperSize | null | undefined): string | null =>
      value ?? null,
  },
  ukvisajobsMaxJobs: {
    kind: "typed" as const,
    schema: z.number().int().min(1).max(1000),
    default: (): number => 50,
    parse: parseIntOrNull,
    serialize: serializeNullableNumber,
  },
  adzunaMaxJobsPerTerm: {
    kind: "typed" as const,
    schema: z.number().int().min(1).max(1000),
    default: (): number =>
      parseInt(
        typeof process !== "undefined"
          ? process.env.ADZUNA_MAX_JOBS_PER_TERM || "50"
          : "50",
        10,
      ),
    parse: parseIntOrNull,
    serialize: serializeNullableNumber,
  },
  gradcrackerMaxJobsPerTerm: {
    kind: "typed" as const,
    schema: z.number().int().min(1).max(1000),
    default: (): number => 50,
    parse: parseIntOrNull,
    serialize: serializeNullableNumber,
  },
  startupjobsMaxJobsPerTerm: {
    kind: "typed" as const,
    schema: z.number().int().min(1).max(1000),
    default: (): number =>
      parseInt(
        typeof process !== "undefined"
          ? process.env.STARTUPJOBS_MAX_RESULTS || "50"
          : "50",
        10,
      ),
    parse: parseIntOrNull,
    serialize: serializeNullableNumber,
  },
  seekMaxJobsPerTerm: {
    kind: "typed" as const,
    schema: z.number().int().min(1).max(1000),
    default: (): number =>
      parseInt(
        typeof process !== "undefined"
          ? process.env.SEEK_MAX_JOBS_PER_TERM || "50"
          : "50",
        10,
      ),
    parse: parseIntOrNull,
    serialize: serializeNullableNumber,
  },
  naukriMaxJobsPerTerm: {
    kind: "typed" as const,
    schema: z.number().int().min(1).max(1000),
    default: (): number =>
      parseInt(
        typeof process !== "undefined"
          ? process.env.NAUKRI_MAX_JOBS_PER_TERM || "50"
          : "50",
        10,
      ),
    parse: parseIntOrNull,
    serialize: serializeNullableNumber,
  },
  jobindexMaxJobsPerTerm: {
    kind: "typed" as const,
    schema: z.number().int().min(1).max(1000),
    default: (): number =>
      parseInt(
        typeof process !== "undefined"
          ? process.env.JOBINDEX_MAX_JOBS_PER_TERM || "50"
          : "50",
        10,
      ),
    parse: parseIntOrNull,
    serialize: serializeNullableNumber,
  },
  searchTerms: {
    kind: "typed" as const,
    schema: z.array(z.string().trim().min(1).max(200)).max(100),
    default: (): string[] =>
      (typeof process !== "undefined"
        ? process.env.JOBSPY_SEARCH_TERMS || "web developer"
        : "web developer"
      )
        .split("|")
        .map((v) => v.trim())
        .filter(Boolean),
    parse: parseJsonArrayOrNull,
    serialize: serializeNullableJsonArray,
  },
  workplaceTypes: {
    kind: "typed" as const,
    schema: z.array(z.enum(WORKPLACE_TYPE_VALUES)).min(1).max(3),
    default: (): Array<(typeof WORKPLACE_TYPE_VALUES)[number]> => [
      "remote",
      "hybrid",
      "onsite",
    ],
    parse: parseWorkplaceTypesOrNull,
    serialize: serializeNullableJsonArray,
  },
  onboardingProfileCompleted: {
    kind: "typed" as const,
    schema: z.boolean(),
    default: (): boolean => false,
    parse: parseBitBoolOrNull,
    serialize: serializeBitBool,
  },
  onboardingLlmCompleted: {
    kind: "typed" as const,
    schema: z.boolean(),
    default: (): boolean => false,
    parse: parseBitBoolOrNull,
    serialize: serializeBitBool,
  },
  onboardingResumeConfirmedSource: {
    kind: "typed" as const,
    schema: z.string().trim().max(300),
    default: (): string => "",
    parse: parseNonEmptyStringOrNull,
    serialize: (value: string | null | undefined): string | null =>
      value ?? null,
  },
  onboardingLegacyMigrationPending: {
    kind: "typed" as const,
    schema: z.boolean(),
    default: (): boolean => false,
    parse: parseBitBoolOrNull,
    serialize: serializeBitBool,
  },
  blockedCompanyKeywords: {
    kind: "typed" as const,
    schema: z.array(z.string().trim().min(1).max(200)).max(200),
    default: (): string[] => [],
    parse: parseJsonArrayOrNull,
    serialize: serializeNullableJsonArray,
  },
  scoringInstructions: {
    kind: "typed" as const,
    schema: z.string().trim().max(4000),
    default: (): string => "",
    parse: parseNonEmptyStringOrNull,
    serialize: (value: string | null | undefined): string | null =>
      value ?? null,
  },
  ghostwriterSystemPromptTemplate: {
    kind: "typed" as const,
    schema: z.string().trim().max(12000),
    default: (): string =>
      getDefaultPromptTemplate("ghostwriterSystemPromptTemplate"),
    parse: parseNonEmptyStringOrNull,
    serialize: (value: string | null | undefined): string | null =>
      value ?? null,
  },
  ghostwriterStopSlopEnabled: {
    kind: "typed" as const,
    schema: z.boolean(),
    default: (): boolean => false,
    parse: parseBitBoolOrNull,
    serialize: serializeBitBool,
  },
  tailoringPromptTemplate: {
    kind: "typed" as const,
    schema: z.string().trim().max(12000),
    default: (): string => getDefaultPromptTemplate("tailoringPromptTemplate"),
    parse: parseNonEmptyStringOrNull,
    serialize: (value: string | null | undefined): string | null =>
      value ?? null,
  },
  scoringPromptTemplate: {
    kind: "typed" as const,
    schema: z.string().trim().max(12000),
    default: (): string => getDefaultPromptTemplate("scoringPromptTemplate"),
    parse: parseNonEmptyStringOrNull,
    serialize: (value: string | null | undefined): string | null =>
      value ?? null,
  },
  investigatorSummarySystemPromptTemplate: {
    kind: "typed" as const,
    schema: z.string().trim().max(12000),
    default: (): string => DEFAULT_INVESTIGATOR_SUMMARY_SYSTEM_PROMPT,
    parse: parseNonEmptyStringOrNull,
    serialize: (value: string | null | undefined): string | null =>
      value ?? null,
  },
  investigatorSourceProviders: {
    kind: "typed" as const,
    schema: z.array(z.string().trim().min(1).max(100)).min(1),
    default: (): string[] => DEFAULT_INVESTIGATOR_SOURCE_PROVIDERS,
    parse: parseJsonArrayOrNull,
    serialize: serializeNullableJsonArray,
  },
  investigatorPeopleProviders: {
    kind: "typed" as const,
    schema: z.array(z.string().trim().min(1).max(100)).min(1),
    default: (): string[] => DEFAULT_INVESTIGATOR_PEOPLE_PROVIDERS,
    parse: parseJsonArrayOrNull,
    serialize: serializeNullableJsonArray,
  },
  investigatorSalaryProviders: {
    kind: "typed" as const,
    schema: z.array(z.string().trim().min(1).max(100)).min(1),
    default: (): string[] => DEFAULT_INVESTIGATOR_SALARY_PROVIDERS,
    parse: parseJsonArrayOrNull,
    serialize: serializeNullableJsonArray,
  },
  investigatorBingSearchApiKey: {
    kind: "secret" as const,
    schema: z.string().trim().max(5000),
    default: (): string | null =>
      typeof process !== "undefined"
        ? process.env.INVESTIGATOR_BING_SEARCH_API_KEY ||
          process.env.BING_SEARCH_API_KEY ||
          null
        : null,
    parse: parseNonEmptyStringOrNull,
    serialize: (value: string | null | undefined): string | null =>
      value ?? null,
  },
  investigatorBingSearchEndpoint: {
    kind: "typed" as const,
    schema: z.string().trim().url().max(2000),
    default: (): string => DEFAULT_INVESTIGATOR_BING_SEARCH_ENDPOINT,
    parse: parseNonEmptyStringOrNull,
    serialize: (value: string | null | undefined): string | null =>
      value ?? null,
  },
  investigatorBingSearchMarket: {
    kind: "typed" as const,
    schema: z.string().trim().max(20),
    default: (): string => DEFAULT_INVESTIGATOR_BING_SEARCH_MARKET,
    parse: parseNonEmptyStringOrNull,
    serialize: (value: string | null | undefined): string | null =>
      value ?? null,
  },
  investigatorBingSearchResultLimit: {
    kind: "typed" as const,
    schema: z.number().int().min(1).max(50),
    default: (): number => DEFAULT_INVESTIGATOR_BING_SEARCH_RESULT_LIMIT,
    parse: (raw: string | undefined): number | null => {
      const parsed = raw ? parseInt(raw, 10) : NaN;
      if (Number.isNaN(parsed)) return null;
      return Math.min(50, Math.max(1, parsed));
    },
    serialize: serializeNullableNumber,
  },
  investigatorSummarySourceLimit: {
    kind: "typed" as const,
    schema: z.number().int().min(1).max(25),
    default: (): number => DEFAULT_INVESTIGATOR_SUMMARY_SOURCE_LIMIT,
    parse: (raw: string | undefined): number | null => {
      const parsed = raw ? parseInt(raw, 10) : NaN;
      if (Number.isNaN(parsed)) return null;
      return Math.min(25, Math.max(1, parsed));
    },
    serialize: serializeNullableNumber,
  },
  investigatorSummaryExcerptMaxChars: {
    kind: "typed" as const,
    schema: z.number().int().min(100).max(2000),
    default: (): number => DEFAULT_INVESTIGATOR_SUMMARY_EXCERPT_MAX_CHARS,
    parse: (raw: string | undefined): number | null => {
      const parsed = raw ? parseInt(raw, 10) : NaN;
      if (Number.isNaN(parsed)) return null;
      return Math.min(2000, Math.max(100, parsed));
    },
    serialize: serializeNullableNumber,
  },
  webSearchProviders: {
    kind: "typed" as const,
    schema: z.array(z.enum(WEB_SEARCH_PROVIDER_VALUES)),
    default: (): WebSearchProviderId[] => DEFAULT_WEB_SEARCH_PROVIDERS,
    parse: parseWebSearchProvidersOrNull,
    serialize: serializeNullableJsonArray,
  },
  webSearchResultLimit: {
    kind: "typed" as const,
    schema: z.number().int().min(1).max(25),
    default: (): number => DEFAULT_WEB_SEARCH_RESULT_LIMIT,
    parse: (raw: string | undefined): number | null => {
      const parsed = raw ? parseInt(raw, 10) : NaN;
      if (Number.isNaN(parsed)) return null;
      return Math.min(25, Math.max(1, parsed));
    },
    serialize: serializeNullableNumber,
  },
  webSearchMarket: {
    kind: "typed" as const,
    schema: z.string().trim().max(20),
    default: (): string => DEFAULT_WEB_SEARCH_MARKET,
    parse: parseNonEmptyStringOrNull,
    serialize: (value: string | null | undefined): string | null =>
      value ?? null,
  },
  webSearchBingEndpoint: {
    kind: "typed" as const,
    schema: z.string().trim().url().max(2000),
    default: (): string => DEFAULT_WEB_SEARCH_BING_ENDPOINT,
    parse: parseNonEmptyStringOrNull,
    serialize: (value: string | null | undefined): string | null =>
      value ?? null,
  },
  webSearchSearxngBaseUrl: {
    kind: "typed" as const,
    schema: z.string().trim().url().max(2000),
    default: (): string => DEFAULT_WEB_SEARCH_SEARXNG_BASE_URL,
    parse: parseNonEmptyStringOrNull,
    serialize: (value: string | null | undefined): string | null =>
      value ?? null,
  },
  searchCities: {
    kind: "typed" as const,
    schema: z.string().trim().max(3000),
    default: (): string =>
      typeof process !== "undefined"
        ? process.env.SEARCH_CITIES || process.env.JOBSPY_LOCATION || ""
        : "",
    parse: parseNonEmptyStringOrNull,
    serialize: (value: string | null | undefined): string | null =>
      value ?? null,
  },
  locationSearchMode: {
    kind: "typed" as const,
    schema: z.enum(LOCATION_INPUT_MODE_VALUES),
    default: () => "radius" as const,
    parse: parseNonEmptyStringOrNull,
    serialize: (value: string | null | undefined): string | null =>
      value ?? null,
  },
  locationLatitude: {
    kind: "typed" as const,
    schema: z.number().min(-90).max(90).nullable(),
    default: (): number | null => null,
    parse: parseNumberOrNull,
    serialize: serializeNullableNumber,
  },
  locationLongitude: {
    kind: "typed" as const,
    schema: z.number().min(-180).max(180).nullable(),
    default: (): number | null => null,
    parse: parseNumberOrNull,
    serialize: serializeNullableNumber,
  },
  locationRadiusMiles: {
    kind: "typed" as const,
    schema: z.number().int().min(1).max(200),
    default: (): number => 50,
    parse: parseIntOrNull,
    serialize: serializeNullableNumber,
  },
  locationSearchScope: {
    kind: "typed" as const,
    schema: z.enum(LOCATION_SEARCH_SCOPE_VALUES),
    default: () => "selected_only" as const,
    parse: parseLocationSearchScopeOrNull,
    serialize: (value: string | null | undefined): string | null =>
      value ?? null,
  },
  locationMatchStrictness: {
    kind: "typed" as const,
    schema: z.enum(LOCATION_MATCH_STRICTNESS_VALUES),
    default: () => "exact_only" as const,
    parse: parseLocationMatchStrictnessOrNull,
    serialize: (value: string | null | undefined): string | null =>
      value ?? null,
  },
  jobspyResultsWanted: {
    kind: "typed" as const,
    schema: z.number().int().min(1).max(1000),
    default: (): number =>
      parseInt(
        typeof process !== "undefined"
          ? process.env.JOBSPY_RESULTS_WANTED || "200"
          : "200",
        10,
      ),
    parse: parseIntOrNull,
    serialize: serializeNullableNumber,
  },
  jobspyCountryIndeed: {
    kind: "typed" as const,
    schema: z.string().trim().max(100),
    default: (): string =>
      typeof process !== "undefined"
        ? process.env.JOBSPY_COUNTRY_INDEED || ""
        : "",
    parse: parseNonEmptyStringOrNull,
    serialize: (value: string | null | undefined): string | null =>
      value ?? null,
  },
  showSponsorInfo: {
    kind: "typed" as const,
    schema: z.boolean(),
    default: (): boolean => true,
    parse: parseBitBoolOrNull,
    serialize: serializeBitBool,
  },
  renderMarkdownInJobDescriptions: {
    kind: "typed" as const,
    schema: z.boolean(),
    default: (): boolean => true,
    parse: parseBitBoolOrNull,
    serialize: serializeBitBool,
  },
  autoTailorOnManualImport: {
    kind: "typed" as const,
    schema: z.boolean(),
    default: (): boolean => true,
    parse: parseBitBoolOrNull,
    serialize: serializeBitBool,
  },
  chatStyleTone: {
    kind: "typed" as const,
    schema: z.string().trim().max(100),
    default: (): string =>
      typeof process !== "undefined"
        ? process.env.CHAT_STYLE_TONE || "professional"
        : "professional",
    parse: parseNonEmptyStringOrNull,
    serialize: (value: string | null | undefined): string | null =>
      value ?? null,
  },
  chatStyleFormality: {
    kind: "typed" as const,
    schema: z.string().trim().max(100),
    default: (): string =>
      typeof process !== "undefined"
        ? process.env.CHAT_STYLE_FORMALITY || "medium"
        : "medium",
    parse: parseNonEmptyStringOrNull,
    serialize: (value: string | null | undefined): string | null =>
      value ?? null,
  },
  chatStyleConstraints: {
    kind: "typed" as const,
    schema: z.string().trim().max(4000),
    default: (): string =>
      typeof process !== "undefined"
        ? process.env.CHAT_STYLE_CONSTRAINTS || ""
        : "",
    parse: parseNonEmptyStringOrNull,
    serialize: (value: string | null | undefined): string | null =>
      value ?? null,
  },
  chatStyleDoNotUse: {
    kind: "typed" as const,
    schema: z.string().trim().max(1000),
    default: (): string =>
      typeof process !== "undefined"
        ? process.env.CHAT_STYLE_DO_NOT_USE || ""
        : "",
    parse: parseNonEmptyStringOrNull,
    serialize: (value: string | null | undefined): string | null =>
      value ?? null,
  },
  chatStyleSummaryMaxWords: {
    kind: "typed" as const,
    schema: z.number().int().min(1).max(500).nullable(),
    default: (): number | null => null,
    parse: parseIntOrNull,
    serialize: serializeNullableNumber,
  },
  chatStyleMaxKeywordsPerSkill: {
    kind: "typed" as const,
    schema: z.number().int().min(1).max(50).nullable(),
    default: (): number | null => null,
    parse: parseIntOrNull,
    serialize: serializeNullableNumber,
  },
  chatStyleLanguageMode: {
    kind: "typed" as const,
    schema: z.enum(CHAT_STYLE_LANGUAGE_MODE_VALUES),
    default: (): ChatStyleLanguageMode =>
      parseChatStyleLanguageModeOrNull(
        typeof process !== "undefined"
          ? process.env.CHAT_STYLE_LANGUAGE_MODE
          : undefined,
      ) ?? "manual",
    parse: parseChatStyleLanguageModeOrNull,
    serialize: (
      value: ChatStyleLanguageMode | null | undefined,
    ): string | null => value ?? null,
  },
  chatStyleManualLanguage: {
    kind: "typed" as const,
    schema: z.enum(CHAT_STYLE_MANUAL_LANGUAGE_VALUES),
    default: (): ChatStyleManualLanguage =>
      parseChatStyleManualLanguageOrNull(
        typeof process !== "undefined"
          ? process.env.CHAT_STYLE_MANUAL_LANGUAGE
          : undefined,
      ) ?? "english",
    parse: parseChatStyleManualLanguageOrNull,
    serialize: (
      value: ChatStyleManualLanguage | null | undefined,
    ): string | null => value ?? null,
  },
  backupEnabled: {
    kind: "typed" as const,
    schema: z.boolean(),
    default: (): boolean => false,
    parse: parseBitBoolOrNull,
    serialize: serializeBitBool,
  },
  backupHour: {
    kind: "typed" as const,
    schema: z.number().int().min(0).max(23),
    default: (): number => 2,
    parse: (raw: string | undefined): number | null => {
      const parsed = raw ? parseInt(raw, 10) : NaN;
      if (Number.isNaN(parsed)) return null;
      return Math.min(23, Math.max(0, parsed));
    },
    serialize: serializeNullableNumber,
  },
  backupMaxCount: {
    kind: "typed" as const,
    schema: z.number().int().min(1).max(5),
    default: (): number => 5,
    parse: (raw: string | undefined): number | null => {
      const parsed = raw ? parseInt(raw, 10) : NaN;
      if (Number.isNaN(parsed)) return null;
      return Math.min(5, Math.max(1, parsed));
    },
    serialize: serializeNullableNumber,
  },
  penalizeMissingSalary: {
    kind: "typed" as const,
    schema: z.boolean(),
    default: (): boolean => {
      if (typeof process === "undefined") return false;
      const v = process.env.PENALIZE_MISSING_SALARY || "0";
      return v === "1" || v.toLowerCase() === "true";
    },
    parse: parseBitBoolOrNull,
    serialize: serializeBitBool,
  },
  missingSalaryPenalty: {
    kind: "typed" as const,
    schema: z.number().int().min(0).max(100),
    default: (): number => {
      if (typeof process === "undefined") return 10;
      const raw = process.env.MISSING_SALARY_PENALTY;
      if (!raw) return 10;
      const parsed = parseInt(raw, 10);
      return Number.isNaN(parsed) ? 10 : Math.min(100, Math.max(0, parsed));
    },
    parse: (raw: string | undefined): number | null => {
      const parsed = raw ? parseInt(raw, 10) : NaN;
      return Number.isNaN(parsed) ? null : Math.min(100, Math.max(0, parsed));
    },
    serialize: serializeNullableNumber,
  },
  autoSkipScoreThreshold: {
    kind: "typed" as const,
    schema: z.number().int().min(0).max(100),
    default: (): number | null => null,
    parse: (raw: string | undefined): number | null => {
      if (!raw || raw === "null" || raw === "") return null;
      const parsed = parseInt(raw, 10);
      return Number.isNaN(parsed) ? null : Math.min(100, Math.max(0, parsed));
    },
    serialize: (value: number | null | undefined): string | null => {
      return value === null || value === undefined ? null : String(value);
    },
  },

  // --- Model Variants ---
  modelScorer: {
    kind: "model" as const,
    schema: z.string().trim().max(200),
  },
  modelTailoring: {
    kind: "model" as const,
    schema: z.string().trim().max(200),
  },
  modelProjectSelection: {
    kind: "model" as const,
    schema: z.string().trim().max(200),
  },

  // --- Simple Strings ---
  rxresumeBaseResumeId: {
    kind: "string" as const,
    schema: z.string().trim().max(200),
  },
  rxresumeUrl: {
    kind: "string" as const,
    envKey: "RXRESUME_URL",
    schema: z.preprocess(
      (value) => (value === "" ? null : value),
      z.string().trim().url().max(2000).nullable(),
    ),
  },
  ukvisajobsEmail: {
    kind: "string" as const,
    envKey: "UKVISAJOBS_EMAIL",
    schema: z.string().trim().max(200),
  },
  adzunaAppId: {
    kind: "string" as const,
    envKey: "ADZUNA_APP_ID",
    schema: z.string().trim().max(200),
  },

  // --- Secrets ---
  llmApiKey: {
    kind: "secret" as const,
    envKey: "LLM_API_KEY",
    schema: z.string().trim().max(2000),
  },
  llmPurposeApiKeys: {
    kind: "secret" as const,
    schema: llmPurposeApiKeysSchema,
    parse: (raw: string | undefined): LlmPurposeApiKeys | null =>
      parseLlmPurposeApiKeys(raw),
    serialize: (value: LlmPurposeApiKeys | null | undefined): string | null => {
      const normalized = normalizeLlmPurposeApiKeys(value);
      return normalized ? JSON.stringify(normalized) : null;
    },
  },
  rxresumeApiKey: {
    kind: "secret" as const,
    envKey: "RXRESUME_API_KEY",
    schema: z.string().trim().max(2000),
  },
  ukvisajobsPassword: {
    kind: "secret" as const,
    envKey: "UKVISAJOBS_PASSWORD",
    schema: z.string().trim().max(2000),
  },
  adzunaAppKey: {
    kind: "secret" as const,
    envKey: "ADZUNA_APP_KEY",
    schema: z.string().trim().max(2000),
  },
  apifyToken: {
    kind: "secret" as const,
    envKey: "APIFY_TOKEN",
    schema: z.string().trim().max(2000),
  },
  webSearchBingApiKey: {
    kind: "secret" as const,
    envKey: "WEB_SEARCH_BING_API_KEY",
    schema: z.string().trim().max(2000),
  },
  webSearchSearxngApiKey: {
    kind: "secret" as const,
    envKey: "SEARXNG_API_KEY",
    schema: z.string().trim().max(2000),
  },
  webSearchBraveApiKey: {
    kind: "secret" as const,
    envKey: "BRAVE_SEARCH_API_KEY",
    schema: z.string().trim().max(2000),
  },
  webhookSecret: {
    kind: "secret" as const,
    envKey: "WEBHOOK_SECRET",
    schema: z.string().trim().max(2000),
  },

  // --- Aliases ---
  jobspyLocation: {
    kind: "alias" as const,
    schema: z.string().trim().max(100),
    target: "searchCities" as const,
  },
} as const;

export type SettingsRegistry = typeof settingsRegistry;
export type SettingsRegistryKey = keyof SettingsRegistry;
