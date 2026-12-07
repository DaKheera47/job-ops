import type {
  ChatStyleLanguageMode,
  ChatStyleManualLanguage,
  LlmPurposeApiKeyHints,
  LlmPurposeOverrides,
  WebSearchProviderId,
} from "@shared/types.js";

export type EffectiveDefault<T> = {
  effective: T;
  default: T;
};

export type ModelValues = EffectiveDefault<string> & {
  scorer: string;
  tailoring: string;
  projectSelection: string;
  llmProvider: string;
  llmBaseUrl: string;
  llmApiKeyHint: string | null;
  llmPurposeOverrides: LlmPurposeOverrides;
  llmPurposeApiKeyHints: LlmPurposeApiKeyHints;
};

export type WebhookValues = EffectiveDefault<string>;
export type DisplayValues = {
  showSponsorInfo: EffectiveDefault<boolean>;
  renderMarkdownInJobDescriptions: EffectiveDefault<boolean>;
  autoTailorOnManualImport: EffectiveDefault<boolean>;
};
export type ChatValues = {
  tone: EffectiveDefault<string>;
  formality: EffectiveDefault<string>;
  constraints: EffectiveDefault<string>;
  doNotUse: EffectiveDefault<string>;
  languageMode: EffectiveDefault<ChatStyleLanguageMode>;
  manualLanguage: EffectiveDefault<ChatStyleManualLanguage>;
  stopSlopEnabled: EffectiveDefault<boolean>;
  summaryMaxWords: EffectiveDefault<number | null>;
  maxKeywordsPerSkill: EffectiveDefault<number | null>;
};

export type EnvSettingsValues = {
  readable: {
    ukvisajobsEmail: string;
    adzunaAppId: string;
  };
  private: {
    ukvisajobsPasswordHint: string | null;
    adzunaAppKeyHint: string | null;
    webhookSecretHint: string | null;
  };
};

export type BackupValues = {
  backupEnabled: EffectiveDefault<boolean>;
  backupHour: EffectiveDefault<number>;
  backupMaxCount: EffectiveDefault<number>;
};

export type ScoringValues = {
  penalizeMissingSalary: EffectiveDefault<boolean>;
  missingSalaryPenalty: EffectiveDefault<number>;
  autoSkipScoreThreshold: EffectiveDefault<number | null>;
  blockedCompanyKeywords: EffectiveDefault<string[]>;
};

export type TypstStyleValues = {
  bodyFont: EffectiveDefault<string>;
  headingFont: EffectiveDefault<string>;
  primaryColor: EffectiveDefault<string>;
  textColor: EffectiveDefault<string>;
  backgroundColor: EffectiveDefault<string>;
  secondaryBackgroundColor: EffectiveDefault<string>;
};

export type PromptTemplatesValues = {
  ghostwriterSystemPromptTemplate: EffectiveDefault<string>;
  tailoringPromptTemplate: EffectiveDefault<string>;
  scoringPromptTemplate: EffectiveDefault<string>;
};

export type InvestigatorValues = {
  summarySourceLimit: EffectiveDefault<number>;
  excerptMaxChars: EffectiveDefault<number>;
  systemPromptTemplate: EffectiveDefault<string>;
};

export type WebSearchValues = {
  providers: EffectiveDefault<WebSearchProviderId[]>;
  resultLimit: EffectiveDefault<number>;
  market: EffectiveDefault<string>;
  bingEndpoint: EffectiveDefault<string>;
  searxngBaseUrl: EffectiveDefault<string>;
  bingApiKeyHint: string | null;
  searxngApiKeyHint: string | null;
  braveApiKeyHint: string | null;
};
