import {
  TYPST_THEME_LABELS,
  TYPST_THEME_VALUES,
} from "../generated/typst-themes";
import type {
  LocationInputMode,
  LocationMatchStrictness,
  LocationSearchScope,
} from "../location-preferences";

export { TYPST_THEME_LABELS, TYPST_THEME_VALUES };

export interface ResumeProjectCatalogItem {
  id: string;
  name: string;
  description: string;
  date: string;
  isVisibleInBase: boolean;
}

export interface ResumeProjectsSettings {
  maxProjects: number;
  lockedProjectIds: string[];
  aiSelectableProjectIds: string[];
}

export const LLM_PROVIDER_VALUES = [
  "atlascloud",
  "litellm",
  "openrouter",
  "orcarouter",
  "requesty",
  "api_route",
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
export type LlmProviderId = (typeof LLM_PROVIDER_VALUES)[number];

export const WEB_SEARCH_PROVIDER_VALUES = ["bing", "searxng", "brave"] as const;
export type WebSearchProviderId = (typeof WEB_SEARCH_PROVIDER_VALUES)[number];

export const LLM_PURPOSE_VALUES = [
  "scoring",
  "tailoring",
  "projectSelection",
] as const;
export type LlmPurpose = (typeof LLM_PURPOSE_VALUES)[number];

export type LlmPurposeOverride = {
  provider?: LlmProviderId | null;
  baseUrl?: string | null;
  model?: string | null;
};

export type LlmPurposeOverrides = Partial<
  Record<LlmPurpose, LlmPurposeOverride>
>;

export type LlmPurposeApiKeys = Partial<Record<LlmPurpose, string | null>>;
export type LlmPurposeApiKeyHints = Partial<Record<LlmPurpose, string | null>>;

export const PDF_RENDERER_VALUES = ["rxresume", "latex", "typst"] as const;
export type PdfRenderer = (typeof PDF_RENDERER_VALUES)[number];
export const PDF_RENDERER_LABELS: Record<PdfRenderer, string> = {
  rxresume: "RxResume export",
  latex: "Local LaTeX (Jake template)",
  typst: "Local Typst",
};

export type TypstTheme = (typeof TYPST_THEME_VALUES)[number];

export const PDF_PAPER_SIZE_VALUES = ["auto", "a4", "letter"] as const;
export type PdfPaperSize = (typeof PDF_PAPER_SIZE_VALUES)[number];
export const PDF_PAPER_SIZE_LABELS: Record<PdfPaperSize, string> = {
  auto: "Renderer default",
  a4: "A4",
  letter: "US Letter",
};

export const CHAT_STYLE_LANGUAGE_MODE_VALUES = [
  "manual",
  "match-resume",
  "match-job-description",
] as const;

export type ChatStyleLanguageMode =
  (typeof CHAT_STYLE_LANGUAGE_MODE_VALUES)[number];

export const CHAT_STYLE_MANUAL_LANGUAGE_VALUES = [
  "english",
  "german",
  "french",
  "spanish",
] as const;

export type ChatStyleManualLanguage =
  (typeof CHAT_STYLE_MANUAL_LANGUAGE_VALUES)[number];

export const CHAT_STYLE_MANUAL_LANGUAGE_LABELS: Record<
  ChatStyleManualLanguage,
  string
> = {
  english: "English",
  german: "German",
  french: "French",
  spanish: "Spanish",
};

export interface ResumeProfile {
  basics?: {
    name?: string;
    label?: string;
    image?: string;
    email?: string;
    phone?: string;
    url?: string;
    summary?: string;
    headline?: string;
    location?: {
      address?: string;
      postalCode?: string;
      city?: string;
      countryCode?: string;
      region?: string;
    };
    profiles?: Array<{
      network?: string;
      username?: string;
      url?: string;
    }>;
  };
  sections?: {
    summary?: {
      id?: string;
      visible?: boolean;
      name?: string;
      content?: string;
    };
    skills?: {
      id?: string;
      visible?: boolean;
      name?: string;
      items?: Array<{
        id: string;
        name: string;
        description: string;
        level: number;
        keywords: string[];
        visible: boolean;
      }>;
    };
    projects?: {
      id?: string;
      visible?: boolean;
      name?: string;
      items?: Array<{
        id: string;
        name: string;
        description: string;
        date: string;
        summary: string;
        visible: boolean;
        keywords?: string[];
        url?: string;
      }>;
    };
    experience?: {
      id?: string;
      visible?: boolean;
      name?: string;
      items?: Array<{
        id: string;
        company: string;
        position: string;
        location: string;
        date: string;
        summary: string;
        visible: boolean;
      }>;
    };
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface ProfileStatusResponse {
  exists: boolean;
  error: string | null;
}

export interface ValidationResult {
  valid: boolean;
  message: string | null;
  status?: number | null;
}

export interface SearchTermsSuggestionResponse {
  terms: string[];
  source: "ai" | "fallback";
}

export type OnboardingRequirementId = "profile" | "model" | "resume";

export type OnboardingRequirementStatus =
  | "ready"
  | "needs_action"
  | "invalid"
  | "checking_unavailable";

export type OnboardingRequirementPrimaryAction =
  | "connect_model"
  | "save_profile"
  | "confirm_resume"
  | "upload_resume"
  | "connect_rxresume"
  | "select_rxresume_template"
  | "recheck"
  | "none";

export type OnboardingRequirement = {
  id: OnboardingRequirementId;
  status: OnboardingRequirementStatus;
  title: string;
  message: string;
  primaryAction: OnboardingRequirementPrimaryAction;
  details?: Record<string, unknown>;
};

export type OnboardingStatusResponse = {
  complete: boolean;
  nextRequirementId: OnboardingRequirementId | null;
  requirements: OnboardingRequirement[];
};

export interface DemoInfoResponse {
  demoMode: boolean;
  resetCadenceHours: number;
  lastResetAt: string | null;
  nextResetAt: string | null;
  baselineVersion: string | null;
  baselineName: string | null;
}

export type Resolved<T> = { value: T; default: T; override: T | null };
export type ModelResolved = { value: string; override: string | null };

export interface AppSettings {
  // Typed settings (Resolved):
  model: Resolved<string>;
  llmProvider: Resolved<string>;
  llmBaseUrl: Resolved<string>;
  llmPurposeOverrides: Resolved<LlmPurposeOverrides>;
  pipelineWebhookUrl: Resolved<string>;
  jobCompleteWebhookUrl: Resolved<string>;
  resumeProjects: Resolved<ResumeProjectsSettings>;
  pdfRenderer: Resolved<PdfRenderer>;
  typstTheme: Resolved<TypstTheme>;
  typstBodyFont: Resolved<string>;
  typstHeadingFont: Resolved<string>;
  typstPrimaryColor: Resolved<string>;
  typstTextColor: Resolved<string>;
  typstBackgroundColor: Resolved<string>;
  typstSecondaryBackgroundColor: Resolved<string>;
  pdfPaperSize: Resolved<PdfPaperSize>;
  ukvisajobsMaxJobs: Resolved<number>;
  adzunaMaxJobsPerTerm: Resolved<number>;
  gradcrackerMaxJobsPerTerm: Resolved<number>;
  startupjobsMaxJobsPerTerm: Resolved<number>;
  seekMaxJobsPerTerm: Resolved<number>;
  naukriMaxJobsPerTerm: Resolved<number>;
  jobindexMaxJobsPerTerm: Resolved<number>;
  searchTerms: Resolved<string[]>;
  workplaceTypes: Resolved<Array<"remote" | "hybrid" | "onsite">>;
  onboardingProfileCompleted: Resolved<boolean>;
  onboardingLlmCompleted: Resolved<boolean>;
  onboardingResumeConfirmedSource: Resolved<string>;
  onboardingLegacyMigrationPending: Resolved<boolean>;
  blockedCompanyKeywords: Resolved<string[]>;
  scoringInstructions: Resolved<string>;
  ghostwriterSystemPromptTemplate: Resolved<string>;
  ghostwriterStopSlopEnabled: Resolved<boolean>;
  tailoringPromptTemplate: Resolved<string>;
  scoringPromptTemplate: Resolved<string>;
  investigatorSummarySystemPromptTemplate: Resolved<string>;
  investigatorSourceProviders: Resolved<string[]>;
  investigatorPeopleProviders: Resolved<string[]>;
  investigatorSalaryProviders: Resolved<string[]>;
  investigatorBingSearchApiKey: Resolved<string | null>;
  investigatorBingSearchEndpoint: Resolved<string>;
  investigatorBingSearchMarket: Resolved<string>;
  investigatorBingSearchResultLimit: Resolved<number>;
  investigatorSummarySourceLimit: Resolved<number>;
  investigatorSummaryExcerptMaxChars: Resolved<number>;
  webSearchProviders: Resolved<WebSearchProviderId[]>;
  webSearchResultLimit: Resolved<number>;
  webSearchMarket: Resolved<string>;
  webSearchBingEndpoint: Resolved<string>;
  webSearchSearxngBaseUrl: Resolved<string>;
  searchCities: Resolved<string>;
  locationSearchMode: Resolved<LocationInputMode>;
  locationLatitude: Resolved<number | null>;
  locationLongitude: Resolved<number | null>;
  locationRadiusMiles: Resolved<number>;
  locationSearchScope: Resolved<LocationSearchScope>;
  locationMatchStrictness: Resolved<LocationMatchStrictness>;
  jobspyResultsWanted: Resolved<number>;
  jobspyCountryIndeed: Resolved<string>;
  showSponsorInfo: Resolved<boolean>;
  renderMarkdownInJobDescriptions: Resolved<boolean>;
  autoTailorOnManualImport: Resolved<boolean>;
  chatStyleTone: Resolved<string>;
  chatStyleFormality: Resolved<string>;
  chatStyleConstraints: Resolved<string>;
  chatStyleDoNotUse: Resolved<string>;
  chatStyleLanguageMode: Resolved<ChatStyleLanguageMode>;
  chatStyleManualLanguage: Resolved<ChatStyleManualLanguage>;
  chatStyleSummaryMaxWords: Resolved<number | null>;
  chatStyleMaxKeywordsPerSkill: Resolved<number | null>;
  backupEnabled: Resolved<boolean>;
  backupHour: Resolved<number>;
  backupMaxCount: Resolved<number>;
  penalizeMissingSalary: Resolved<boolean>;
  missingSalaryPenalty: Resolved<number>;
  autoSkipScoreThreshold: Resolved<number | null>;

  // Model variants (no own default, fallback to model.value):
  modelScorer: ModelResolved;
  modelTailoring: ModelResolved;
  modelProjectSelection: ModelResolved;

  // Simple strings:
  rxresumeBaseResumeId: string | null;
  rxresumeUrl: string | null;
  ukvisajobsEmail: string | null;
  adzunaAppId: string | null;

  // Secret hints:
  llmApiKeyHint: string | null;
  llmPurposeApiKeyHints: LlmPurposeApiKeyHints;
  rxresumeApiKeyHint: string | null;
  ukvisajobsPasswordHint: string | null;
  adzunaAppKeyHint: string | null;
  apifyTokenHint: string | null;
  webhookSecretHint: string | null;
  webSearchBingApiKeyHint: string | null;
  webSearchSearxngApiKeyHint: string | null;
  webSearchBraveApiKeyHint: string | null;

  // Computed:
  profileProjects: ResumeProjectCatalogItem[];
}
