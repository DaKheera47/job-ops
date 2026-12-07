import * as api from "@client/api";
import { PageHeader } from "@client/components/layout";
import {
  type SectionWorkspaceBadge,
  SectionWorkspaceNav,
  SectionWorkspacePanel,
} from "@client/components/section-workspace/SectionWorkspace";
import { useUpdateSettingsMutation } from "@client/hooks/queries/useSettingsMutation";
import { useRxResumeConfigState } from "@client/hooks/useRxResumeConfigState";
import { useTracerReadiness } from "@client/hooks/useTracerReadiness";
import {
  getRxResumeCredentialDrafts,
  getRxResumeCredentialPrecheckFailure,
  isRxResumeAvailabilityValidationFailure,
  isRxResumeBlockingValidationFailure,
  RXRESUME_PRECHECK_MESSAGES,
  toRxResumeValidationPayload,
  validateAndMaybePersistRxResumeMode,
} from "@client/lib/rxresume-config";
import { BackupSettingsSection } from "@client/pages/settings/components/BackupSettingsSection";
import { BillingSettingsSection } from "@client/pages/settings/components/BillingSettingsSection";
import { ChatSettingsSection } from "@client/pages/settings/components/ChatSettingsSection";
import { DangerZoneSection } from "@client/pages/settings/components/DangerZoneSection";
import { DisplaySettingsSection } from "@client/pages/settings/components/DisplaySettingsSection";
import { EnvironmentSettingsSection } from "@client/pages/settings/components/EnvironmentSettingsSection";
import { InvestigatorSettingsSection } from "@client/pages/settings/components/InvestigatorSettingsSection";
import { LogSettingsSection } from "@client/pages/settings/components/LogSettingsSection";
import { ModelSettingsSection } from "@client/pages/settings/components/ModelSettingsSection";
import { PromptTemplatesSection } from "@client/pages/settings/components/PromptTemplatesSection";
import { ReactiveResumeSection } from "@client/pages/settings/components/ReactiveResumeSection";
import { ScoringSettingsSection } from "@client/pages/settings/components/ScoringSettingsSection";
import { TracerLinksSettingsSection } from "@client/pages/settings/components/TracerLinksSettingsSection";
import { TypstStyleSettingsSection } from "@client/pages/settings/components/TypstStyleSettingsSection";
import { WebhooksSection } from "@client/pages/settings/components/WebhooksSection";
import { WebSearchSettingsSection } from "@client/pages/settings/components/WebSearchSettingsSection";
import {
  type LlmProviderId,
  normalizeLlmProvider,
  resumeProjectsEqual,
} from "@client/pages/settings/utils";
import { zodResolver } from "@hookform/resolvers/zod";
import { normalizeStringArray } from "@shared/normalize-string-array.js";
import {
  type UpdateSettingsInput,
  updateSettingsSchema,
} from "@shared/settings-schema.js";
import type {
  AppSettings,
  JobStatus,
  ResumeProjectCatalogItem,
  ResumeProjectsSettings,
  ValidationResult,
  WebSearchProviderId,
} from "@shared/types.js";
import { WEB_SEARCH_PROVIDER_VALUES } from "@shared/types.js";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Settings } from "lucide-react";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FormProvider,
  type Resolver,
  useForm,
  useWatch,
} from "react-hook-form";
import { useLocation } from "react-router-dom";
import { toast } from "sonner";
import { useQueryErrorToast } from "@/client/hooks/useQueryErrorToast";
import { formatUserFacingError } from "@/client/lib/error-format";
import { showErrorToast } from "@/client/lib/error-toast";
import { queryKeys } from "@/client/lib/queryKeys";
import { Button } from "@/components/ui/button";
import {
  findSettingsGroupBySection,
  getAllSettingsSectionIds,
  matchesSettingsSearch,
  SECTION_FIELD_MAP,
  SETTINGS_NAV_GROUPS,
  type SettingsGroupId,
  type SettingsSectionId,
} from "./sections";

const DEFAULT_FORM_VALUES: UpdateSettingsInput = {
  model: "",
  modelScorer: "",
  modelTailoring: "",
  modelProjectSelection: "",
  llmProvider: null,
  llmBaseUrl: "",
  llmApiKey: "",
  llmPurposeOverrides: {},
  llmPurposeApiKeys: {},
  pipelineWebhookUrl: "",
  jobCompleteWebhookUrl: "",
  resumeProjects: null,
  pdfRenderer: "rxresume",
  typstTheme: "classic",
  typstBodyFont: "",
  typstHeadingFont: "",
  typstPrimaryColor: "",
  typstTextColor: "",
  typstBackgroundColor: "",
  typstSecondaryBackgroundColor: "",
  pdfPaperSize: "auto",
  rxresumeBaseResumeId: null,
  showSponsorInfo: null,
  renderMarkdownInJobDescriptions: null,
  autoTailorOnManualImport: null,
  chatStyleTone: "",
  chatStyleFormality: "",
  chatStyleConstraints: "",
  chatStyleDoNotUse: "",
  ghostwriterStopSlopEnabled: null,
  chatStyleSummaryMaxWords: null,
  chatStyleMaxKeywordsPerSkill: null,
  chatStyleLanguageMode: null,
  chatStyleManualLanguage: null,
  rxresumeUrl: "",
  rxresumeApiKey: "",
  ukvisajobsEmail: "",
  ukvisajobsPassword: "",
  adzunaAppId: "",
  adzunaAppKey: "",
  webhookSecret: "",
  backupEnabled: null,
  backupHour: null,
  backupMaxCount: null,
  penalizeMissingSalary: null,
  missingSalaryPenalty: null,
  autoSkipScoreThreshold: null,
  blockedCompanyKeywords: [],
  ghostwriterSystemPromptTemplate: "",
  tailoringPromptTemplate: "",
  scoringPromptTemplate: "",
  investigatorSummarySystemPromptTemplate: "",
  investigatorSummarySourceLimit: null,
  investigatorSummaryExcerptMaxChars: null,
  webSearchProviders: [],
  webSearchResultLimit: null,
  webSearchMarket: "",
  webSearchBingEndpoint: null,
  webSearchSearxngBaseUrl: null,
  webSearchBingApiKey: "",
  webSearchSearxngApiKey: "",
  webSearchBraveApiKey: "",
};

type LlmProviderValue = LlmProviderId | null;
type RxResumeValidationBadgeState = {
  checked: boolean;
  valid: boolean;
  message: string | null;
  status: number | null;
};
const EMPTY_RXRESUME_VALIDATION_BADGE_STATE: RxResumeValidationBadgeState = {
  checked: false,
  valid: false,
  message: null,
  status: null,
};

const getRxResumeValidationFields = (): Array<keyof UpdateSettingsInput> => [
  "rxresumeApiKey",
  "rxresumeUrl",
];
const toRxResumeValidationBadgeState = (
  validation: ValidationResult,
): RxResumeValidationBadgeState => ({
  checked: true,
  valid: validation.valid,
  message: validation.valid ? null : (validation.message ?? null),
  status: validation.valid ? null : (validation.status ?? null),
});
const isRxResumeMissingConfigValidationFailure = (
  validation: ValidationResult,
): boolean =>
  !validation.valid &&
  validation.status === 400 &&
  /not configured/i.test(validation.message ?? "");

const normalizeLlmProviderValue = (
  value: string | null | undefined,
): LlmProviderValue => (value ? normalizeLlmProvider(value) : null);

const LEGACY_MODEL_KEYS = {
  scoring: "modelScorer",
  tailoring: "modelTailoring",
  projectSelection: "modelProjectSelection",
} as const;

const mapPurposeOverridesToForm = (data: AppSettings) => {
  const overrides = { ...(data.llmPurposeOverrides.override ?? {}) };
  for (const [purpose, modelKey] of Object.entries(LEGACY_MODEL_KEYS)) {
    const typedPurpose = purpose as keyof typeof LEGACY_MODEL_KEYS;
    const legacyModel = data[modelKey].override;
    if (legacyModel && !overrides[typedPurpose]?.model) {
      overrides[typedPurpose] = {
        ...overrides[typedPurpose],
        model: legacyModel,
      };
    }
  }
  return overrides;
};

const NULL_SETTINGS_PAYLOAD: UpdateSettingsInput = {
  model: null,
  modelScorer: null,
  modelTailoring: null,
  modelProjectSelection: null,
  llmProvider: null,
  llmBaseUrl: null,
  llmApiKey: null,
  llmPurposeOverrides: null,
  llmPurposeApiKeys: null,
  pipelineWebhookUrl: null,
  jobCompleteWebhookUrl: null,
  resumeProjects: null,
  pdfRenderer: null,
  typstTheme: null,
  typstBodyFont: null,
  typstHeadingFont: null,
  typstPrimaryColor: null,
  typstTextColor: null,
  typstBackgroundColor: null,
  typstSecondaryBackgroundColor: null,
  pdfPaperSize: null,
  rxresumeBaseResumeId: null,
  showSponsorInfo: null,
  renderMarkdownInJobDescriptions: null,
  autoTailorOnManualImport: null,
  chatStyleTone: null,
  chatStyleFormality: null,
  chatStyleConstraints: null,
  chatStyleDoNotUse: null,
  ghostwriterStopSlopEnabled: null,
  chatStyleSummaryMaxWords: null,
  chatStyleMaxKeywordsPerSkill: null,
  chatStyleLanguageMode: null,
  chatStyleManualLanguage: null,
  rxresumeUrl: null,
  rxresumeApiKey: null,
  ukvisajobsEmail: null,
  ukvisajobsPassword: null,
  adzunaAppId: null,
  adzunaAppKey: null,
  adzunaMaxJobsPerTerm: null,
  webhookSecret: null,
  backupEnabled: null,
  backupHour: null,
  backupMaxCount: null,
  penalizeMissingSalary: null,
  missingSalaryPenalty: null,
  autoSkipScoreThreshold: null,
  blockedCompanyKeywords: null,
  ghostwriterSystemPromptTemplate: null,
  tailoringPromptTemplate: null,
  scoringPromptTemplate: null,
  investigatorSummarySystemPromptTemplate: null,
  investigatorSummarySourceLimit: null,
  investigatorSummaryExcerptMaxChars: null,
  webSearchProviders: null,
  webSearchResultLimit: null,
  webSearchMarket: null,
  webSearchBingEndpoint: null,
  webSearchSearxngBaseUrl: null,
  webSearchBingApiKey: null,
  webSearchSearxngApiKey: null,
  webSearchBraveApiKey: null,
};

function getResetSettingsPayload(
  canEditLlmSettings: boolean,
): Partial<UpdateSettingsInput> {
  if (canEditLlmSettings) return NULL_SETTINGS_PAYLOAD;
  const payload: Partial<UpdateSettingsInput> = { ...NULL_SETTINGS_PAYLOAD };
  delete payload.model;
  delete payload.modelScorer;
  delete payload.modelTailoring;
  delete payload.modelProjectSelection;
  delete payload.llmProvider;
  delete payload.llmBaseUrl;
  delete payload.llmApiKey;
  delete payload.llmPurposeOverrides;
  delete payload.llmPurposeApiKeys;
  return payload;
}

const mapSettingsToForm = (data: AppSettings): UpdateSettingsInput => ({
  model: data.model.override ?? "",
  modelScorer: data.modelScorer.override ?? "",
  modelTailoring: data.modelTailoring.override ?? "",
  modelProjectSelection: data.modelProjectSelection.override ?? "",
  llmProvider: normalizeLlmProviderValue(
    data.llmProvider.override ?? data.llmProvider.value,
  ),
  llmBaseUrl: data.llmBaseUrl.override ?? "",
  llmApiKey: "",
  llmPurposeOverrides: mapPurposeOverridesToForm(data),
  llmPurposeApiKeys: {},
  pipelineWebhookUrl: data.pipelineWebhookUrl.override ?? "",
  jobCompleteWebhookUrl: data.jobCompleteWebhookUrl.override ?? "",
  resumeProjects: data.resumeProjects.override,
  pdfRenderer: data.pdfRenderer.override ?? data.pdfRenderer.value,
  typstTheme: data.typstTheme.override ?? data.typstTheme.value,
  typstBodyFont: data.typstBodyFont.override ?? "",
  typstHeadingFont: data.typstHeadingFont.override ?? "",
  typstPrimaryColor: data.typstPrimaryColor.override ?? "",
  typstTextColor: data.typstTextColor.override ?? "",
  typstBackgroundColor: data.typstBackgroundColor.override ?? "",
  typstSecondaryBackgroundColor:
    data.typstSecondaryBackgroundColor.override ?? "",
  pdfPaperSize: data.pdfPaperSize.override ?? data.pdfPaperSize.value,
  rxresumeBaseResumeId: data.rxresumeBaseResumeId,
  showSponsorInfo: data.showSponsorInfo.override,
  renderMarkdownInJobDescriptions:
    data.renderMarkdownInJobDescriptions.override,
  autoTailorOnManualImport: data.autoTailorOnManualImport.override,
  chatStyleTone: data.chatStyleTone.override ?? "",
  chatStyleFormality: data.chatStyleFormality.override ?? "",
  chatStyleConstraints: data.chatStyleConstraints.override ?? "",
  chatStyleDoNotUse: data.chatStyleDoNotUse.override ?? "",
  ghostwriterStopSlopEnabled: data.ghostwriterStopSlopEnabled.override,
  chatStyleSummaryMaxWords: data.chatStyleSummaryMaxWords.override ?? null,
  chatStyleMaxKeywordsPerSkill:
    data.chatStyleMaxKeywordsPerSkill.override ?? null,
  chatStyleLanguageMode: data.chatStyleLanguageMode.override ?? null,
  chatStyleManualLanguage: data.chatStyleManualLanguage.override ?? null,
  rxresumeUrl: data.rxresumeUrl ?? "",
  rxresumeApiKey: "",
  ukvisajobsEmail: data.ukvisajobsEmail ?? "",
  ukvisajobsPassword: "",
  adzunaAppId: data.adzunaAppId ?? "",
  adzunaAppKey: "",
  webhookSecret: "",
  backupEnabled: data.backupEnabled.override,
  backupHour: data.backupHour.override,
  backupMaxCount: data.backupMaxCount.override,
  penalizeMissingSalary: data.penalizeMissingSalary.override,
  missingSalaryPenalty: data.missingSalaryPenalty.override,
  autoSkipScoreThreshold: data.autoSkipScoreThreshold.override,
  blockedCompanyKeywords: data.blockedCompanyKeywords.override ?? [],
  ghostwriterSystemPromptTemplate:
    data.ghostwriterSystemPromptTemplate.value ?? "",
  tailoringPromptTemplate: data.tailoringPromptTemplate.value ?? "",
  scoringPromptTemplate: data.scoringPromptTemplate.value ?? "",
  investigatorSummarySystemPromptTemplate:
    data.investigatorSummarySystemPromptTemplate.override ?? "",
  investigatorSummarySourceLimit: data.investigatorSummarySourceLimit.override,
  investigatorSummaryExcerptMaxChars:
    data.investigatorSummaryExcerptMaxChars.override,
  webSearchProviders:
    data.webSearchProviders.override ?? data.webSearchProviders.value ?? [],
  webSearchResultLimit: data.webSearchResultLimit.override,
  webSearchMarket: data.webSearchMarket.override ?? "",
  webSearchBingEndpoint: data.webSearchBingEndpoint.override ?? null,
  webSearchSearxngBaseUrl: data.webSearchSearxngBaseUrl.override ?? null,
  webSearchBingApiKey: "",
  webSearchSearxngApiKey: "",
  webSearchBraveApiKey: "",
});

const normalizeString = (value: string | null | undefined) => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
};

const normalizePrivateInput = (value: string | null | undefined) => {
  const trimmed = value?.trim();
  if (trimmed === "") return null;
  return trimmed || undefined;
};

const normalizePurposeOverrides = (
  value: UpdateSettingsInput["llmPurposeOverrides"],
  options: { dropInheritedProviderOverrides?: boolean } = {},
) => {
  if (!value) return null;
  const out: NonNullable<UpdateSettingsInput["llmPurposeOverrides"]> = {};
  for (const purpose of Object.keys(LEGACY_MODEL_KEYS) as Array<
    keyof typeof LEGACY_MODEL_KEYS
  >) {
    const override = value[purpose];
    if (!override) continue;
    const provider = normalizeLlmProviderValue(override.provider ?? null);
    const baseUrl = normalizeString(override.baseUrl ?? null);
    const model = normalizeString(override.model ?? null);
    if (options.dropInheritedProviderOverrides && !provider) {
      continue;
    }
    if (provider || baseUrl || model) {
      out[purpose] = {
        ...(provider ? { provider } : {}),
        ...(baseUrl ? { baseUrl } : {}),
        ...(model ? { model } : {}),
      };
    }
  }
  return Object.keys(out).length > 0 ? out : null;
};

const normalizePurposeApiKeys = (
  value: UpdateSettingsInput["llmPurposeApiKeys"],
) => {
  if (!value) return null;
  const out: NonNullable<UpdateSettingsInput["llmPurposeApiKeys"]> = {};
  for (const purpose of Object.keys(LEGACY_MODEL_KEYS) as Array<
    keyof typeof LEGACY_MODEL_KEYS
  >) {
    if (!Object.hasOwn(value, purpose)) continue;
    const normalized = normalizePrivateInput(value[purpose] ?? null);
    if (typeof normalized === "string") {
      out[purpose] = normalized;
    }
  }
  return out;
};

const stringArraysEqual = (left: string[], right: string[]): boolean => {
  if (left.length !== right.length) return false;
  return left.every((value, index) => value === right[index]);
};

const normalizeWebSearchProviders = (
  value: WebSearchProviderId[] | null | undefined,
): WebSearchProviderId[] => {
  const allowed = new Set<string>(WEB_SEARCH_PROVIDER_VALUES);
  const out: WebSearchProviderId[] = [];
  const seen = new Set<string>();
  for (const provider of value ?? []) {
    if (!allowed.has(provider)) continue;
    if (seen.has(provider)) continue;
    seen.add(provider);
    out.push(provider);
  }
  return out;
};

const nullIfSame = <T,>(value: T | null | undefined, defaultValue: T) =>
  value === defaultValue ? null : (value ?? null);

const normalizeResumeProjectsForCatalog = (
  catalog: ResumeProjectCatalogItem[],
  current: ResumeProjectsSettings | null,
): ResumeProjectsSettings | null => {
  const allowed = new Set(catalog.map((project) => project.id));

  const base = current ?? {
    maxProjects: 0,
    lockedProjectIds: catalog
      .filter((project) => project.isVisibleInBase)
      .map((project) => project.id),
    aiSelectableProjectIds: [],
  };

  const lockedProjectIds = base.lockedProjectIds.filter((id) =>
    allowed.has(id),
  );
  const lockedSet = new Set(lockedProjectIds);
  const aiSelectableProjectIds = (
    current ? base.aiSelectableProjectIds : catalog.map((project) => project.id)
  )
    .filter((id) => allowed.has(id))
    .filter((id) => !lockedSet.has(id));
  const maxProjectsRaw = Number.isFinite(base.maxProjects)
    ? base.maxProjects
    : 0;
  const maxProjectsInt = Math.max(0, Math.floor(maxProjectsRaw));
  const maxProjects = Math.min(
    catalog.length,
    Math.max(lockedProjectIds.length, maxProjectsInt, 3),
  );
  return { maxProjects, lockedProjectIds, aiSelectableProjectIds };
};

const getDerivedSettings = (settings: AppSettings | null) => {
  const profileProjects = settings?.profileProjects ?? [];

  return {
    model: {
      effective: settings?.model?.value ?? "",
      default: settings?.model?.default ?? "",
      scorer: settings?.modelScorer?.value ?? "",
      tailoring: settings?.modelTailoring?.value ?? "",
      projectSelection: settings?.modelProjectSelection?.value ?? "",
      llmProvider: settings?.llmProvider?.value ?? "",
      llmBaseUrl: settings?.llmBaseUrl?.value ?? "",
      llmApiKeyHint: settings?.llmApiKeyHint ?? null,
      llmPurposeOverrides: settings?.llmPurposeOverrides?.value ?? {},
      llmPurposeApiKeyHints: settings?.llmPurposeApiKeyHints ?? {},
    },
    pipelineWebhook: {
      effective: settings?.pipelineWebhookUrl?.value ?? "",
      default: settings?.pipelineWebhookUrl?.default ?? "",
    },
    jobCompleteWebhook: {
      effective: settings?.jobCompleteWebhookUrl?.value ?? "",
      default: settings?.jobCompleteWebhookUrl?.default ?? "",
    },
    reactiveResume: {
      pdfRenderer: {
        effective: settings?.pdfRenderer?.value ?? "rxresume",
        default: settings?.pdfRenderer?.default ?? "rxresume",
      },
      typstTheme: {
        effective: settings?.typstTheme?.value ?? "classic",
        default: settings?.typstTheme?.default ?? "classic",
      },
      pdfPaperSize: {
        effective: settings?.pdfPaperSize?.value ?? "auto",
        default: settings?.pdfPaperSize?.default ?? "auto",
      },
    },
    typstStyle: {
      bodyFont: {
        effective: settings?.typstBodyFont?.value ?? "",
        default: settings?.typstBodyFont?.default ?? "",
      },
      headingFont: {
        effective: settings?.typstHeadingFont?.value ?? "",
        default: settings?.typstHeadingFont?.default ?? "",
      },
      primaryColor: {
        effective: settings?.typstPrimaryColor?.value ?? "",
        default: settings?.typstPrimaryColor?.default ?? "",
      },
      textColor: {
        effective: settings?.typstTextColor?.value ?? "",
        default: settings?.typstTextColor?.default ?? "",
      },
      backgroundColor: {
        effective: settings?.typstBackgroundColor?.value ?? "",
        default: settings?.typstBackgroundColor?.default ?? "",
      },
      secondaryBackgroundColor: {
        effective: settings?.typstSecondaryBackgroundColor?.value ?? "",
        default: settings?.typstSecondaryBackgroundColor?.default ?? "",
      },
    },
    display: {
      showSponsorInfo: {
        effective: settings?.showSponsorInfo?.value ?? true,
        default: settings?.showSponsorInfo?.default ?? true,
      },
      renderMarkdownInJobDescriptions: {
        effective: settings?.renderMarkdownInJobDescriptions?.value ?? true,
        default: settings?.renderMarkdownInJobDescriptions?.default ?? true,
      },
      autoTailorOnManualImport: {
        effective: settings?.autoTailorOnManualImport?.value ?? true,
        default: settings?.autoTailorOnManualImport?.default ?? true,
      },
    },
    chat: {
      tone: {
        effective: settings?.chatStyleTone?.value ?? "professional",
        default: settings?.chatStyleTone?.default ?? "professional",
      },
      formality: {
        effective: settings?.chatStyleFormality?.value ?? "medium",
        default: settings?.chatStyleFormality?.default ?? "medium",
      },
      constraints: {
        effective: settings?.chatStyleConstraints?.value ?? "",
        default: settings?.chatStyleConstraints?.default ?? "",
      },
      doNotUse: {
        effective: settings?.chatStyleDoNotUse?.value ?? "",
        default: settings?.chatStyleDoNotUse?.default ?? "",
      },
      stopSlopEnabled: {
        effective: settings?.ghostwriterStopSlopEnabled?.value ?? false,
        default: settings?.ghostwriterStopSlopEnabled?.default ?? false,
      },
      languageMode: {
        effective: settings?.chatStyleLanguageMode?.value ?? "manual",
        default: settings?.chatStyleLanguageMode?.default ?? "manual",
      },
      manualLanguage: {
        effective: settings?.chatStyleManualLanguage?.value ?? "english",
        default: settings?.chatStyleManualLanguage?.default ?? "english",
      },
      summaryMaxWords: {
        effective: settings?.chatStyleSummaryMaxWords?.value ?? null,
        default: settings?.chatStyleSummaryMaxWords?.default ?? null,
      },
      maxKeywordsPerSkill: {
        effective: settings?.chatStyleMaxKeywordsPerSkill?.value ?? null,
        default: settings?.chatStyleMaxKeywordsPerSkill?.default ?? null,
      },
    },
    envSettings: {
      readable: {
        ukvisajobsEmail: settings?.ukvisajobsEmail ?? "",
        adzunaAppId: settings?.adzunaAppId ?? "",
      },
      private: {
        ukvisajobsPasswordHint: settings?.ukvisajobsPasswordHint ?? null,
        adzunaAppKeyHint: settings?.adzunaAppKeyHint ?? null,
        webhookSecretHint: settings?.webhookSecretHint ?? null,
      },
    },
    defaultResumeProjects: settings?.resumeProjects?.default ?? null,

    profileProjects,
    maxProjectsTotal: profileProjects.length,

    backup: {
      backupEnabled: {
        effective: settings?.backupEnabled?.value ?? false,
        default: settings?.backupEnabled?.default ?? false,
      },
      backupHour: {
        effective: settings?.backupHour?.value ?? 2,
        default: settings?.backupHour?.default ?? 2,
      },
      backupMaxCount: {
        effective: settings?.backupMaxCount?.value ?? 5,
        default: settings?.backupMaxCount?.default ?? 5,
      },
    },
    scoring: {
      penalizeMissingSalary: {
        effective: settings?.penalizeMissingSalary?.value ?? false,
        default: settings?.penalizeMissingSalary?.default ?? false,
      },
      missingSalaryPenalty: {
        effective: settings?.missingSalaryPenalty?.value ?? 10,
        default: settings?.missingSalaryPenalty?.default ?? 10,
      },
      autoSkipScoreThreshold: {
        effective: settings?.autoSkipScoreThreshold?.value ?? null,
        default: settings?.autoSkipScoreThreshold?.default ?? null,
      },
      blockedCompanyKeywords: {
        effective: settings?.blockedCompanyKeywords?.value ?? [],
        default: settings?.blockedCompanyKeywords?.default ?? [],
      },
    },
    promptTemplates: {
      ghostwriterSystemPromptTemplate: {
        effective: settings?.ghostwriterSystemPromptTemplate?.value ?? "",
        default: settings?.ghostwriterSystemPromptTemplate?.default ?? "",
      },
      tailoringPromptTemplate: {
        effective: settings?.tailoringPromptTemplate?.value ?? "",
        default: settings?.tailoringPromptTemplate?.default ?? "",
      },
      scoringPromptTemplate: {
        effective: settings?.scoringPromptTemplate?.value ?? "",
        default: settings?.scoringPromptTemplate?.default ?? "",
      },
    },
    investigator: {
      systemPromptTemplate: {
        effective:
          settings?.investigatorSummarySystemPromptTemplate?.value ?? "",
        default:
          settings?.investigatorSummarySystemPromptTemplate?.default ?? "",
      },
      summarySourceLimit: {
        effective: settings?.investigatorSummarySourceLimit?.value ?? 10,
        default: settings?.investigatorSummarySourceLimit?.default ?? 10,
      },
      excerptMaxChars: {
        effective: settings?.investigatorSummaryExcerptMaxChars?.value ?? 500,
        default: settings?.investigatorSummaryExcerptMaxChars?.default ?? 500,
      },
    },
    webSearch: {
      providers: {
        effective: settings?.webSearchProviders?.value ?? [],
        default: settings?.webSearchProviders?.default ?? [],
      },
      resultLimit: {
        effective: settings?.webSearchResultLimit?.value ?? 8,
        default: settings?.webSearchResultLimit?.default ?? 8,
      },
      market: {
        effective: settings?.webSearchMarket?.value ?? "en-US",
        default: settings?.webSearchMarket?.default ?? "en-US",
      },
      bingEndpoint: {
        effective:
          settings?.webSearchBingEndpoint?.value ??
          "https://api.bing.microsoft.com/v7.0/search",
        default:
          settings?.webSearchBingEndpoint?.default ??
          "https://api.bing.microsoft.com/v7.0/search",
      },
      searxngBaseUrl: {
        effective: settings?.webSearchSearxngBaseUrl?.value ?? "",
        default: settings?.webSearchSearxngBaseUrl?.default ?? "",
      },
      bingApiKeyHint: settings?.webSearchBingApiKeyHint ?? null,
      searxngApiKeyHint: settings?.webSearchSearxngApiKeyHint ?? null,
      braveApiKeyHint: settings?.webSearchBraveApiKeyHint ?? null,
    },
  };
};

export const SettingsPage: React.FC = () => {
  const queryClient = useQueryClient();
  const location = useLocation();
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [activeSection, setActiveSection] =
    useState<SettingsSectionId>("model");
  const [openGroups, setOpenGroups] = useState<SettingsGroupId[]>([]);

  useEffect(() => {
    const hash = location.hash.replace(/^#/, "");
    const allSectionIds = getAllSettingsSectionIds();
    if (hash && allSectionIds.includes(hash as SettingsSectionId)) {
      setActiveSection(hash as SettingsSectionId);
      const parentGroup = findSettingsGroupBySection(hash as SettingsSectionId);
      if (parentGroup) {
        setOpenGroups((prev) =>
          prev.includes(parentGroup.id) ? prev : [...prev, parentGroup.id],
        );
      }
    }
  }, [location.hash]);

  const [settingsSearch, setSettingsSearch] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [isBillingBusy, setIsBillingBusy] = useState(false);
  const [rxresumeValidationStatus, setRxresumeValidationStatus] =
    useState<RxResumeValidationBadgeState>(
      EMPTY_RXRESUME_VALIDATION_BADGE_STATE,
    );
  const rxresumeSilentValidationAttemptedRef = useRef(false);
  const [statusesToClear, setStatusesToClear] = useState<JobStatus[]>([
    "discovered",
  ]);
  const [rxResumeBaseResumeIdDraft, setRxResumeBaseResumeIdDraft] = useState<
    string | null
  >(null);
  const [rxResumeProjectsOverride, setRxResumeProjectsOverride] = useState<
    ResumeProjectCatalogItem[] | null
  >(null);
  const [isFetchingRxResumeProjects, setIsFetchingRxResumeProjects] =
    useState(false);

  // Backup state
  const [isCreatingBackup, setIsCreatingBackup] = useState(false);
  const [isDeletingBackup, setIsDeletingBackup] = useState(false);
  const {
    readiness: tracerReadiness,
    isLoading: isTracerReadinessLoading,
    isChecking: isTracerReadinessChecking,
    refreshReadiness,
  } = useTracerReadiness();

  const methods = useForm<UpdateSettingsInput>({
    resolver: zodResolver(
      updateSettingsSchema,
    ) as Resolver<UpdateSettingsInput>,
    mode: "onChange",
    defaultValues: DEFAULT_FORM_VALUES,
  });

  const {
    clearErrors,
    handleSubmit,
    reset,
    setError,
    setValue,
    getValues,
    control,
    formState: { isDirty, errors, isValid, dirtyFields },
  } = methods;
  const { storedRxResume, setBaseResumeId } = useRxResumeConfigState(settings);

  const settingsQuery = useQuery({
    queryKey: queryKeys.settings.current(),
    queryFn: api.getSettings,
  });
  const appStatusQuery = useQuery({
    queryKey: queryKeys.app.status(),
    queryFn: api.getAppStatus,
  });
  const isHostedMode = appStatusQuery.data?.appMode === "hosted";
  const billingQuery = useQuery({
    queryKey: queryKeys.billing.status(),
    queryFn: api.getBillingStatus,
    enabled: isHostedMode,
  });
  const currentUserQuery = useQuery({
    queryKey: ["auth", "me"],
    queryFn: api.getCurrentAuthUser,
    retry: false,
  });
  const backupsQuery = useQuery({
    queryKey: queryKeys.backups.list(),
    queryFn: api.getBackups,
    enabled: currentUserQuery.data?.isSystemAdmin === true,
  });
  const updateSettingsMutation = useUpdateSettingsMutation();
  const isLoading = settingsQuery.isLoading;
  const backups = backupsQuery.data?.backups ?? [];
  const nextScheduled = backupsQuery.data?.nextScheduled ?? null;
  const isLoadingBackups = backupsQuery.isLoading;
  const canEditLlmSettings = isHostedMode
    ? (billingQuery.data?.userEditableLlmSettings ?? false)
    : (appStatusQuery.data?.capabilities.userEditableLlmSettings ?? true);
  useQueryErrorToast(appStatusQuery.error, "Failed to load app status");
  useQueryErrorToast(backupsQuery.error, "Failed to load backups");
  useQueryErrorToast(billingQuery.error, "Failed to load billing status");

  const openStripe = async (createSession: () => Promise<{ url: string }>) => {
    setIsBillingBusy(true);
    try {
      const { url } = await createSession();
      window.location.assign(url);
    } catch (error) {
      showErrorToast(error, "Failed to open Stripe");
      setIsBillingBusy(false);
    }
  };

  const resumeProjectsValue = useWatch({
    control,
    name: "resumeProjects",
  });
  const hasRxResumeAccess = Boolean(
    storedRxResume.hasV5 || rxresumeValidationStatus.valid,
  );

  useEffect(() => {
    if (!settingsQuery.data) return;
    setSettings(settingsQuery.data);
    reset(mapSettingsToForm(settingsQuery.data));
  }, [settingsQuery.data, reset]);

  useQueryErrorToast(settingsQuery.error, "Failed to load settings");

  useEffect(() => {
    if (!settings) return;
    const storedId = settings?.rxresumeBaseResumeId ?? null;
    setRxResumeBaseResumeIdDraft(storedId);
    setValue("rxresumeBaseResumeId", storedId, { shouldDirty: false });
    setRxResumeProjectsOverride(null);
  }, [settings, setValue]);

  useEffect(() => {
    let isMounted = true;
    const controller = new AbortController();

    if (!rxResumeBaseResumeIdDraft) {
      setRxResumeProjectsOverride(null);
      return () => {
        isMounted = false;
        controller.abort();
      };
    }

    if (!hasRxResumeAccess)
      return () => {
        isMounted = false;
        controller.abort();
      };

    setIsFetchingRxResumeProjects(true);
    api
      .getRxResumeProjects(rxResumeBaseResumeIdDraft, controller.signal)
      .then((projects) => {
        if (!isMounted) return;
        setRxResumeProjectsOverride(projects);
        const normalized = normalizeResumeProjectsForCatalog(
          projects,
          getValues("resumeProjects") ?? null,
        );
        if (normalized) {
          setValue("resumeProjects", normalized, { shouldDirty: false });
        }
      })
      .catch((error) => {
        if (!isMounted || error.name === "AbortError") return;
        showErrorToast(error, "Failed to load RxResume projects");
        setRxResumeProjectsOverride(null);
      })
      .finally(() => {
        if (!isMounted) return;
        setIsFetchingRxResumeProjects(false);
      });

    return () => {
      isMounted = false;
      controller.abort();
    };
  }, [rxResumeBaseResumeIdDraft, hasRxResumeAccess, getValues, setValue]);

  const derived = getDerivedSettings(settings);
  const {
    model,
    pipelineWebhook,
    jobCompleteWebhook,
    reactiveResume,
    display,
    typstStyle,
    chat,
    envSettings,
    defaultResumeProjects,
    profileProjects,
    backup,
    scoring,
    promptTemplates,
    investigator,
    webSearch,
  } = derived;

  const handleCreateBackup = async () => {
    setIsCreatingBackup(true);
    try {
      await api.createManualBackup();
      toast.success("Backup created successfully");
      await queryClient.invalidateQueries({ queryKey: queryKeys.backups.all });
    } catch (error) {
      showErrorToast(error, "Failed to create backup");
    } finally {
      setIsCreatingBackup(false);
    }
  };

  const handleDeleteBackup = async (filename: string) => {
    const confirmed = window.confirm(
      `Delete backup "${filename}"? This action cannot be undone.`,
    );
    if (!confirmed) {
      return;
    }
    setIsDeletingBackup(true);
    try {
      await api.deleteBackup(filename);
      toast.success("Backup deleted successfully");
      await queryClient.invalidateQueries({ queryKey: queryKeys.backups.all });
    } catch (error) {
      showErrorToast(error, "Failed to delete backup");
    } finally {
      setIsDeletingBackup(false);
    }
  };

  const handleVerifyTracerReadiness = useCallback(async () => {
    try {
      const readiness = await refreshReadiness(true);
      if (!readiness) {
        toast.error("Tracer links are unavailable. Verify your public URL.");
      } else if (readiness.canEnable) {
        toast.success("Tracer links are ready");
      } else {
        toast.error(
          readiness.reason ??
            "Tracer links are unavailable. Verify your public URL.",
        );
      }
    } catch (error) {
      showErrorToast(error, "Failed to verify tracer-link readiness");
    }
  }, [refreshReadiness]);

  const setRxResumeValidationStatus = useCallback(
    (validation: ValidationResult) => {
      setRxresumeValidationStatus(toRxResumeValidationBadgeState(validation));
    },
    [],
  );

  const clearRxResumeValidationFeedback = useCallback(() => {
    rxresumeSilentValidationAttemptedRef.current = false;
    setRxresumeValidationStatus(EMPTY_RXRESUME_VALIDATION_BADGE_STATE);
    clearErrors(["rxresumeApiKey"]);
  }, [clearErrors]);

  const validateRxresume = useCallback(
    async (options?: { silent?: boolean; persistOnSuccess?: boolean }) => {
      const { silent = false, persistOnSuccess = true } = options ?? {};
      if (silent) {
        rxresumeSilentValidationAttemptedRef.current = true;
      }
      const notify = !silent;
      const values = getValues();
      const draftCredentials = getRxResumeCredentialDrafts(values);
      const result = await validateAndMaybePersistRxResumeMode({
        stored: storedRxResume,
        draft: draftCredentials,
        validate: api.validateRxresume,
        persist: api.updateSettings,
        persistOnSuccess,
        skipPrecheck: silent,
        getPrecheckMessage: (failure) => RXRESUME_PRECHECK_MESSAGES[failure],
        getValidationErrorMessage: (error) =>
          formatUserFacingError(error, "RxResume validation failed"),
        getPersistErrorMessage: (error) =>
          formatUserFacingError(error, "RxResume validation failed"),
      });

      if (
        silent &&
        isRxResumeMissingConfigValidationFailure(result.validation)
      ) {
        setRxresumeValidationStatus(EMPTY_RXRESUME_VALIDATION_BADGE_STATE);
      } else {
        setRxResumeValidationStatus(result.validation);
      }

      if (result.updatedSettings) {
        setSettings(result.updatedSettings);
        queryClient.setQueryData(
          queryKeys.settings.current(),
          result.updatedSettings,
        );
        if (notify) {
          toast.success(`Reactive Resume validation passed`);
        }
        return;
      }

      if (!notify || result.validation.valid) {
        return;
      }

      if (result.precheckFailure) {
        toast.info(
          result.validation.message ??
            RXRESUME_PRECHECK_MESSAGES[result.precheckFailure],
        );
        return;
      }

      toast.error(
        result.validation.message || `Reactive Resume validation failed`,
      );
    },
    [getValues, queryClient, setRxResumeValidationStatus, storedRxResume],
  );

  useEffect(() => {
    if (!settings) return;

    if (
      !rxresumeValidationStatus.checked &&
      !rxresumeSilentValidationAttemptedRef.current
    ) {
      void validateRxresume({ silent: true, persistOnSuccess: false });
    }
  }, [rxresumeValidationStatus, settings, validateRxresume]);

  const effectiveProfileProjects = rxResumeProjectsOverride ?? profileProjects;
  const effectiveMaxProjectsTotal = effectiveProfileProjects.length;

  const lockedCount = resumeProjectsValue?.lockedProjectIds.length ?? 0;

  const canSave = isDirty && isValid;

  const onSave = async (data: UpdateSettingsInput) => {
    if (!settings) return;
    try {
      setIsSaving(true);

      // Prepare payload: nullify if equal to default
      const resumeProjectsData = data.resumeProjects;
      const resumeProjectsOverride =
        resumeProjectsData &&
        defaultResumeProjects &&
        resumeProjectsEqual(resumeProjectsData, defaultResumeProjects)
          ? null
          : resumeProjectsData;

      const envPayload: Partial<UpdateSettingsInput> = {};

      if (dirtyFields.rxresumeUrl) {
        envPayload.rxresumeUrl = normalizeString(data.rxresumeUrl);
      }

      if (dirtyFields.ukvisajobsEmail || dirtyFields.ukvisajobsPassword) {
        envPayload.ukvisajobsEmail = normalizeString(data.ukvisajobsEmail);
      }

      if (dirtyFields.adzunaAppId || dirtyFields.adzunaAppKey) {
        envPayload.adzunaAppId = normalizeString(data.adzunaAppId);
      }

      if (canEditLlmSettings && dirtyFields.llmProvider) {
        envPayload.llmProvider = data.llmProvider ?? null;
      }

      if (canEditLlmSettings && dirtyFields.llmBaseUrl) {
        envPayload.llmBaseUrl = normalizeString(data.llmBaseUrl);
      }

      if (canEditLlmSettings && dirtyFields.llmApiKey) {
        const value = normalizePrivateInput(data.llmApiKey);
        if (value !== undefined) envPayload.llmApiKey = value;
      }

      if (dirtyFields.rxresumeApiKey) {
        const value = normalizePrivateInput(data.rxresumeApiKey);
        if (value !== undefined) envPayload.rxresumeApiKey = value;
      }

      if (dirtyFields.ukvisajobsPassword) {
        const value = normalizePrivateInput(data.ukvisajobsPassword);
        if (value !== undefined) envPayload.ukvisajobsPassword = value;
      }

      if (dirtyFields.adzunaAppKey) {
        const value = normalizePrivateInput(data.adzunaAppKey);
        if (value !== undefined) envPayload.adzunaAppKey = value;
      }

      if (dirtyFields.webhookSecret) {
        const value = normalizePrivateInput(data.webhookSecret);
        if (value !== undefined) envPayload.webhookSecret = value;
      }

      if (dirtyFields.webSearchBingApiKey) {
        const value = normalizePrivateInput(data.webSearchBingApiKey);
        if (value !== undefined) envPayload.webSearchBingApiKey = value;
      }

      if (dirtyFields.webSearchSearxngApiKey) {
        const value = normalizePrivateInput(data.webSearchSearxngApiKey);
        if (value !== undefined) envPayload.webSearchSearxngApiKey = value;
      }

      if (dirtyFields.webSearchBraveApiKey) {
        const value = normalizePrivateInput(data.webSearchBraveApiKey);
        if (value !== undefined) envPayload.webSearchBraveApiKey = value;
      }
      const llmPayload: Partial<UpdateSettingsInput> = canEditLlmSettings
        ? {
            model: dirtyFields.llmProvider
              ? dirtyFields.model
                ? normalizeString(data.model)
                : null
              : normalizeString(data.model),
            ...(dirtyFields.llmProvider
              ? {
                  modelScorer: null,
                  modelTailoring: null,
                  modelProjectSelection: null,
                  llmPurposeOverrides: normalizePurposeOverrides(
                    data.llmPurposeOverrides,
                    { dropInheritedProviderOverrides: true },
                  ),
                }
              : {}),
            ...(dirtyFields.llmPurposeOverrides
              ? {
                  llmPurposeOverrides: normalizePurposeOverrides(
                    data.llmPurposeOverrides,
                  ),
                  modelScorer: null,
                  modelTailoring: null,
                  modelProjectSelection: null,
                }
              : {}),
            ...(dirtyFields.llmPurposeApiKeys
              ? {
                  llmPurposeApiKeys: normalizePurposeApiKeys(
                    data.llmPurposeApiKeys,
                  ),
                }
              : {}),
          }
        : {};

      const payload: Partial<UpdateSettingsInput> = {
        ...llmPayload,
        pipelineWebhookUrl: normalizeString(data.pipelineWebhookUrl),
        jobCompleteWebhookUrl: normalizeString(data.jobCompleteWebhookUrl),
        resumeProjects: resumeProjectsOverride,
        pdfRenderer: nullIfSame(
          data.pdfRenderer,
          reactiveResume.pdfRenderer.default,
        ),
        typstTheme: nullIfSame(
          data.typstTheme,
          reactiveResume.typstTheme.default,
        ),
        typstBodyFont: nullIfSame(
          normalizeString(data.typstBodyFont),
          typstStyle.bodyFont.default || null,
        ),
        typstHeadingFont: nullIfSame(
          normalizeString(data.typstHeadingFont),
          typstStyle.headingFont.default || null,
        ),
        typstPrimaryColor: nullIfSame(
          normalizeString(data.typstPrimaryColor),
          typstStyle.primaryColor.default || null,
        ),
        typstTextColor: nullIfSame(
          normalizeString(data.typstTextColor),
          typstStyle.textColor.default || null,
        ),
        typstBackgroundColor: nullIfSame(
          normalizeString(data.typstBackgroundColor),
          typstStyle.backgroundColor.default || null,
        ),
        typstSecondaryBackgroundColor: nullIfSame(
          normalizeString(data.typstSecondaryBackgroundColor),
          typstStyle.secondaryBackgroundColor.default || null,
        ),
        pdfPaperSize: nullIfSame(
          data.pdfPaperSize,
          reactiveResume.pdfPaperSize.default,
        ),
        ...(dirtyFields.rxresumeBaseResumeId
          ? { rxresumeBaseResumeId: normalizeString(data.rxresumeBaseResumeId) }
          : {}),
        showSponsorInfo: nullIfSame(
          data.showSponsorInfo,
          display.showSponsorInfo.default,
        ),
        renderMarkdownInJobDescriptions: nullIfSame(
          data.renderMarkdownInJobDescriptions,
          display.renderMarkdownInJobDescriptions.default,
        ),
        autoTailorOnManualImport: nullIfSame(
          data.autoTailorOnManualImport,
          display.autoTailorOnManualImport.default,
        ),
        chatStyleTone: normalizeString(data.chatStyleTone),
        chatStyleFormality: normalizeString(data.chatStyleFormality),
        chatStyleConstraints: normalizeString(data.chatStyleConstraints),
        chatStyleDoNotUse: normalizeString(data.chatStyleDoNotUse),
        ghostwriterStopSlopEnabled: nullIfSame(
          data.ghostwriterStopSlopEnabled,
          chat.stopSlopEnabled.default,
        ),
        chatStyleSummaryMaxWords: Number.isNaN(data.chatStyleSummaryMaxWords)
          ? null
          : (data.chatStyleSummaryMaxWords ?? null),
        chatStyleMaxKeywordsPerSkill: Number.isNaN(
          data.chatStyleMaxKeywordsPerSkill,
        )
          ? null
          : (data.chatStyleMaxKeywordsPerSkill ?? null),
        chatStyleLanguageMode: data.chatStyleLanguageMode ?? null,
        chatStyleManualLanguage: data.chatStyleManualLanguage ?? null,
        backupEnabled: nullIfSame(
          data.backupEnabled,
          backup.backupEnabled.default,
        ),
        backupHour: nullIfSame(data.backupHour, backup.backupHour.default),
        backupMaxCount: nullIfSame(
          data.backupMaxCount,
          backup.backupMaxCount.default,
        ),
        penalizeMissingSalary: nullIfSame(
          data.penalizeMissingSalary,
          scoring.penalizeMissingSalary.default,
        ),
        missingSalaryPenalty: nullIfSame(
          data.missingSalaryPenalty,
          scoring.missingSalaryPenalty.default,
        ),
        autoSkipScoreThreshold: nullIfSame(
          data.autoSkipScoreThreshold,
          scoring.autoSkipScoreThreshold.default,
        ),
        blockedCompanyKeywords: (() => {
          const normalized = normalizeStringArray(data.blockedCompanyKeywords);
          const normalizedDefault = normalizeStringArray(
            scoring.blockedCompanyKeywords.default,
          );
          return stringArraysEqual(normalized, normalizedDefault)
            ? null
            : normalized;
        })(),
        ghostwriterSystemPromptTemplate: nullIfSame(
          normalizeString(data.ghostwriterSystemPromptTemplate),
          promptTemplates.ghostwriterSystemPromptTemplate.default,
        ),
        tailoringPromptTemplate: nullIfSame(
          normalizeString(data.tailoringPromptTemplate),
          promptTemplates.tailoringPromptTemplate.default,
        ),
        scoringPromptTemplate: nullIfSame(
          normalizeString(data.scoringPromptTemplate),
          promptTemplates.scoringPromptTemplate.default,
        ),
        investigatorSummarySystemPromptTemplate: nullIfSame(
          normalizeString(data.investigatorSummarySystemPromptTemplate),
          investigator.systemPromptTemplate.default,
        ),
        investigatorSummarySourceLimit: nullIfSame(
          data.investigatorSummarySourceLimit,
          investigator.summarySourceLimit.default,
        ),
        investigatorSummaryExcerptMaxChars: nullIfSame(
          data.investigatorSummaryExcerptMaxChars,
          investigator.excerptMaxChars.default,
        ),
        webSearchProviders: (() => {
          const normalized = normalizeWebSearchProviders(
            data.webSearchProviders,
          );
          return stringArraysEqual(normalized, webSearch.providers.default)
            ? null
            : normalized;
        })(),
        webSearchResultLimit: nullIfSame(
          data.webSearchResultLimit,
          webSearch.resultLimit.default,
        ),
        webSearchMarket: nullIfSame(
          normalizeString(data.webSearchMarket),
          webSearch.market.default,
        ),
        webSearchBingEndpoint: nullIfSame(
          normalizeString(data.webSearchBingEndpoint),
          webSearch.bingEndpoint.default,
        ),
        webSearchSearxngBaseUrl: nullIfSame(
          normalizeString(data.webSearchSearxngBaseUrl),
          webSearch.searxngBaseUrl.default,
        ),
        ...envPayload,
      };

      const shouldValidateRxResumeBeforeSave = Boolean(
        dirtyFields.rxresumeUrl || dirtyFields.rxresumeApiKey,
      );
      let rxResumeSaveWarningMessage: string | null = null;

      if (shouldValidateRxResumeBeforeSave) {
        const validationDraft = getRxResumeCredentialDrafts(data);
        const precheckFailure = getRxResumeCredentialPrecheckFailure({
          stored: storedRxResume,
          draft: validationDraft,
        });

        if (!precheckFailure) {
          const preserveBlankFields = [
            ...(dirtyFields.rxresumeApiKey ? (["apiKey"] as const) : []),
            ...(dirtyFields.rxresumeUrl ? (["baseUrl"] as const) : []),
          ];
          const validation = await api.validateRxresume({
            ...toRxResumeValidationPayload(validationDraft, {
              preserveBlankFields: preserveBlankFields as Array<
                keyof ReturnType<typeof getRxResumeCredentialDrafts>
              >,
            }),
          });

          setRxResumeValidationStatus(validation);

          if (isRxResumeBlockingValidationFailure(validation)) {
            clearErrors(getRxResumeValidationFields());
            setError("rxresumeApiKey", {
              type: "manual",
              message:
                validation.message ?? "Reactive Resume API key is invalid.",
            });
            return;
          }

          clearErrors(getRxResumeValidationFields());
          if (isRxResumeAvailabilityValidationFailure(validation)) {
            rxResumeSaveWarningMessage =
              "Settings saved, but JobOps could not verify Reactive Resume because the instance is unavailable.";
          }
        }
      }

      const updated = await updateSettingsMutation.mutateAsync(payload);
      setSettings(updated);
      reset(mapSettingsToForm(updated));
      toast.success("Settings saved");
      if (rxResumeSaveWarningMessage) {
        toast.info(rxResumeSaveWarningMessage);
      }
    } catch (error) {
      showErrorToast(error, "Failed to save settings");
    } finally {
      setIsSaving(false);
    }
  };

  const handleClearDatabase = async () => {
    try {
      setIsSaving(true);
      const result = await api.clearDatabase();
      toast.success("Database cleared", {
        description: `Deleted ${result.jobsDeleted} jobs.`,
      });
    } catch (error) {
      showErrorToast(error, "Failed to clear database");
    } finally {
      setIsSaving(false);
    }
  };

  const handleClearByStatuses = async () => {
    if (statusesToClear.length === 0) {
      toast.error("No statuses selected");
      return;
    }
    try {
      setIsSaving(true);
      let totalDeleted = 0;
      const results: string[] = [];

      for (const status of statusesToClear) {
        const result = await api.deleteJobsByStatus(status);
        totalDeleted += result.count;
        if (result.count > 0) {
          results.push(`${result.count} ${status}`);
        }
      }

      if (totalDeleted > 0) {
        toast.success("Jobs cleared", {
          description: `Deleted ${totalDeleted} jobs: ${results.join(", ")}`,
        });
      } else {
        toast.info("No jobs found", {
          description: `No jobs with selected statuses found`,
        });
      }
    } catch (error) {
      showErrorToast(error, "Failed to clear jobs");
    } finally {
      setIsSaving(false);
    }
  };

  const handleClearByScore = async (threshold: number) => {
    try {
      setIsSaving(true);
      const result = await api.deleteJobsBelowScore(threshold);

      if (result.count > 0) {
        toast.success("Jobs cleared", {
          description: `Deleted ${result.count} jobs with score below ${threshold}. Applied jobs were preserved.`,
        });
      } else {
        toast.info("No jobs found", {
          description: `No jobs with score below ${threshold} found`,
        });
      }
    } catch (error) {
      showErrorToast(error, "Failed to clear jobs by score");
    } finally {
      setIsSaving(false);
    }
  };

  const toggleStatusToClear = (status: JobStatus) => {
    setStatusesToClear((prev) =>
      prev.includes(status)
        ? prev.filter((s) => s !== status)
        : [...prev, status],
    );
  };
  const handleReset = async () => {
    try {
      setIsSaving(true);
      const updated = await updateSettingsMutation.mutateAsync(
        getResetSettingsPayload(canEditLlmSettings),
      );
      setSettings(updated);
      reset(mapSettingsToForm(updated));
      toast.success("Reset to default");
    } catch (error) {
      showErrorToast(error, "Failed to reset settings");
    } finally {
      setIsSaving(false);
    }
  };

  const handleDiscardChanges = () => {
    if (!settings) return;
    reset(mapSettingsToForm(settings));
    toast.success("Discarded unsaved changes");
  };

  const visibleNavGroups = useMemo(
    () =>
      SETTINGS_NAV_GROUPS.map((group) => ({
        ...group,
        items: group.items.filter(
          (item) =>
            (item.id !== "billing" || isHostedMode) &&
            (canEditLlmSettings || item.id !== "model"),
        ),
      })).filter((group) => group.items.length > 0),
    [canEditLlmSettings, isHostedMode],
  );

  const filteredNavGroups = useMemo(
    () =>
      visibleNavGroups
        .map((group) => ({
          ...group,
          items: group.items.filter((item) =>
            matchesSettingsSearch(settingsSearch, item),
          ),
        }))
        .filter((group) => group.items.length > 0),
    [settingsSearch, visibleNavGroups],
  );

  useEffect(() => {
    const hash = location.hash.replace(/^#/, "");
    const allSectionIds = visibleNavGroups.flatMap((g) =>
      g.items.map((i) => i.id),
    );
    if (hash && allSectionIds.includes(hash as SettingsSectionId)) {
      setActiveSection(hash as SettingsSectionId);
      const parentGroup = visibleNavGroups.find((g) =>
        g.items.some((i) => i.id === hash),
      );
      if (parentGroup) {
        setOpenGroups((prev) =>
          prev.includes(parentGroup.id) ? prev : [...prev, parentGroup.id],
        );
      }
    }
  }, [location.hash, visibleNavGroups]);

  const visibleSectionIds = useMemo(
    () =>
      filteredNavGroups.flatMap((group) => group.items.map((item) => item.id)),
    [filteredNavGroups],
  );

  useEffect(() => {
    if (visibleSectionIds.length === 0) return;
    if (!visibleSectionIds.includes(activeSection)) {
      setActiveSection(visibleSectionIds[0]);
    }
  }, [activeSection, visibleSectionIds]);

  const firstVisibleGroup = visibleNavGroups[0] ?? SETTINGS_NAV_GROUPS[0];
  const firstVisibleSection = firstVisibleGroup.items[0];
  const activeSectionMeta =
    visibleNavGroups
      .flatMap((group) => group.items)
      .find((item) => item.id === activeSection) ?? firstVisibleSection;
  const activeGroup =
    visibleNavGroups.find((group) =>
      group.items.some((item) => item.id === activeSection),
    ) ?? firstVisibleGroup;

  const sectionHasDirtyState = (sectionId: SettingsSectionId) =>
    SECTION_FIELD_MAP[sectionId].some((field) => Boolean(dirtyFields[field]));
  const sectionHasErrors = (sectionId: SettingsSectionId) =>
    SECTION_FIELD_MAP[sectionId].some((field) => Boolean(errors[field]));

  const getSectionBadge = (
    sectionId: SettingsSectionId,
  ): SectionWorkspaceBadge | null => {
    if (sectionId === "danger-zone") {
      return { label: "Sensitive", variant: "destructive" as const };
    }
    if (sectionHasErrors(sectionId)) {
      return { label: "Needs attention", variant: "destructive" as const };
    }
    if (sectionHasDirtyState(sectionId)) {
      return { label: "Unsaved", variant: "secondary" as const };
    }

    switch (sectionId) {
      case "billing":
        return billingQuery.data
          ? {
              label: billingQuery.data.plan === "pro" ? "Pro" : "Free",
              variant:
                billingQuery.data.plan === "pro"
                  ? ("outline" as const)
                  : ("secondary" as const),
            }
          : null;
      case "model":
        return model.llmProvider
          ? { label: "Configured", variant: "outline" as const }
          : { label: "Using defaults", variant: "secondary" as const };
      case "chat":
        return chat.tone.effective || chat.constraints.effective
          ? { label: "Ready", variant: "outline" as const }
          : { label: "Using defaults", variant: "secondary" as const };
      case "prompt-templates":
        return promptTemplates.ghostwriterSystemPromptTemplate.effective !==
          promptTemplates.ghostwriterSystemPromptTemplate.default ||
          promptTemplates.tailoringPromptTemplate.effective !==
            promptTemplates.tailoringPromptTemplate.default ||
          promptTemplates.scoringPromptTemplate.effective !==
            promptTemplates.scoringPromptTemplate.default
          ? { label: "Customized", variant: "outline" as const }
          : { label: "Using defaults", variant: "secondary" as const };
      case "scoring":
        return scoring.autoSkipScoreThreshold.effective != null ||
          scoring.blockedCompanyKeywords.effective.length > 0
          ? { label: "Customized", variant: "outline" as const }
          : { label: "Default rules", variant: "secondary" as const };
      case "reactive-resume":
        return hasRxResumeAccess
          ? { label: "Connected", variant: "outline" as const }
          : null;
      case "webhooks":
        return pipelineWebhook.effective || jobCompleteWebhook.effective
          ? { label: "Configured", variant: "outline" as const }
          : { label: "Optional", variant: "secondary" as const };
      case "web-search":
        return webSearch.providers.effective.length > 0
          ? { label: "Configured", variant: "outline" as const }
          : { label: "Disabled", variant: "secondary" as const };
      case "tracer-links":
        return tracerReadiness?.status === "ready"
          ? { label: "Ready", variant: "outline" as const }
          : tracerReadiness
            ? { label: "Check required", variant: "secondary" as const }
            : { label: "Not configured", variant: "secondary" as const };
      case "logs":
        return { label: "Live", variant: "secondary" as const };
      case "environment":
        return envSettings.readable.ukvisajobsEmail ||
          envSettings.readable.adzunaAppId
          ? { label: "Configured", variant: "outline" as const }
          : null;
      case "display":
        return { label: "Active", variant: "secondary" as const };
      case "typst-style":
        return typstStyle.bodyFont.effective ||
          typstStyle.headingFont.effective ||
          typstStyle.primaryColor.effective ||
          typstStyle.textColor.effective ||
          typstStyle.backgroundColor.effective ||
          typstStyle.secondaryBackgroundColor.effective
          ? { label: "Customized", variant: "outline" as const }
          : { label: "Using defaults", variant: "secondary" as const };
      case "backup":
        return backup.backupEnabled.effective
          ? { label: "Scheduled", variant: "outline" as const }
          : { label: "Manual only", variant: "secondary" as const };
      default:
        return { label: "Ready", variant: "outline" as const };
    }
  };

  const selectedSectionBadge = getSectionBadge(activeSection);
  const dirtySectionCount = visibleNavGroups
    .flatMap((group) => group.items)
    .filter((item) => sectionHasDirtyState(item.id)).length;
  const activeSectionIsDirty = sectionHasDirtyState(activeSection);
  const showSettingsActions =
    activeSection !== "logs" && activeSection !== "billing";

  let activeSectionContent: React.ReactNode;
  switch (activeSection) {
    case "billing":
      activeSectionContent = (
        <BillingSettingsSection
          status={billingQuery.data}
          isLoading={billingQuery.isLoading}
          isBusy={isBillingBusy}
          onUpgrade={() => void openStripe(api.createBillingCheckout)}
          onManage={() => void openStripe(api.createBillingPortal)}
        />
      );
      break;
    case "model":
      activeSectionContent = (
        <ModelSettingsSection
          values={model}
          isLoading={isLoading}
          isSaving={isSaving}
          layoutMode="panel"
        />
      );
      break;
    case "chat":
      activeSectionContent = (
        <ChatSettingsSection
          values={chat}
          isLoading={isLoading}
          isSaving={isSaving}
          layoutMode="panel"
        />
      );
      break;
    case "prompt-templates":
      activeSectionContent = (
        <PromptTemplatesSection
          values={promptTemplates}
          isLoading={isLoading}
          isSaving={isSaving}
          layoutMode="panel"
        />
      );
      break;
    case "investigator":
      activeSectionContent = (
        <InvestigatorSettingsSection
          values={investigator}
          isLoading={isLoading}
          isSaving={isSaving}
          layoutMode="panel"
        />
      );
      break;
    case "scoring":
      activeSectionContent = (
        <ScoringSettingsSection
          values={scoring}
          isLoading={isLoading}
          isSaving={isSaving}
          layoutMode="panel"
        />
      );
      break;
    case "reactive-resume":
      activeSectionContent = (
        <ReactiveResumeSection
          rxResumeBaseResumeIdDraft={rxResumeBaseResumeIdDraft}
          setRxResumeBaseResumeIdDraft={(value) => {
            setBaseResumeId(value);
            setRxResumeBaseResumeIdDraft(value);
            setValue("rxresumeBaseResumeId", value, { shouldDirty: true });
          }}
          hasRxResumeAccess={hasRxResumeAccess}
          onCredentialFieldEdit={clearRxResumeValidationFeedback}
          validationStatus={rxresumeValidationStatus}
          profileProjects={effectiveProfileProjects}
          lockedCount={lockedCount}
          maxProjectsTotal={effectiveMaxProjectsTotal}
          isProjectsLoading={isFetchingRxResumeProjects}
          isLoading={isLoading}
          isSaving={isSaving}
          layoutMode="panel"
        />
      );
      break;
    case "web-search":
      activeSectionContent = (
        <WebSearchSettingsSection
          values={webSearch}
          isLoading={isLoading}
          isSaving={isSaving}
          layoutMode="panel"
        />
      );
      break;
    case "webhooks":
      activeSectionContent = (
        <WebhooksSection
          pipelineWebhook={pipelineWebhook}
          jobCompleteWebhook={jobCompleteWebhook}
          webhookSecretHint={envSettings.private.webhookSecretHint}
          isLoading={isLoading}
          isSaving={isSaving}
          layoutMode="panel"
        />
      );
      break;
    case "tracer-links":
      activeSectionContent = (
        <TracerLinksSettingsSection
          readiness={tracerReadiness}
          isLoading={isLoading || isTracerReadinessLoading}
          isChecking={isTracerReadinessChecking}
          onVerifyNow={handleVerifyTracerReadiness}
          layoutMode="panel"
        />
      );
      break;
    case "logs":
      activeSectionContent = <LogSettingsSection layoutMode="panel" />;
      break;
    case "environment":
      activeSectionContent = (
        <EnvironmentSettingsSection
          values={envSettings}
          isLoading={isLoading}
          isSaving={isSaving}
          layoutMode="panel"
        />
      );
      break;
    case "display":
      activeSectionContent = (
        <DisplaySettingsSection
          values={display}
          isLoading={isLoading}
          isSaving={isSaving}
          layoutMode="panel"
        />
      );
      break;
    case "typst-style":
      activeSectionContent = (
        <TypstStyleSettingsSection
          values={typstStyle}
          isLoading={isLoading}
          isSaving={isSaving}
          layoutMode="panel"
        />
      );
      break;
    case "backup":
      activeSectionContent = (
        <BackupSettingsSection
          values={backup}
          backups={backups}
          nextScheduled={nextScheduled}
          isLoading={isLoading || isLoadingBackups}
          isSaving={isSaving}
          onCreateBackup={handleCreateBackup}
          onDeleteBackup={handleDeleteBackup}
          isCreatingBackup={isCreatingBackup}
          isDeletingBackup={isDeletingBackup}
          layoutMode="panel"
        />
      );
      break;
    case "danger-zone":
      activeSectionContent = (
        <DangerZoneSection
          statusesToClear={statusesToClear}
          toggleStatusToClear={toggleStatusToClear}
          handleClearByStatuses={handleClearByStatuses}
          handleClearDatabase={
            currentUserQuery.data?.isSystemAdmin
              ? handleClearDatabase
              : undefined
          }
          handleClearByScore={handleClearByScore}
          isLoading={isLoading}
          isSaving={isSaving}
          layoutMode="panel"
        />
      );
      break;
    default:
      activeSectionContent = null;
  }

  return (
    <FormProvider {...methods}>
      <PageHeader
        icon={Settings}
        title="Settings"
        subtitle="Configure AI, scoring, integrations, and recovery from one focused workspace."
      />

      <main className="container mx-auto px-4 py-6 pb-12">
        <div className="grid gap-6 lg:grid-cols-[300px_minmax(0,1fr)]">
          <SectionWorkspaceNav
            groups={filteredNavGroups}
            activeSectionId={activeSection}
            openGroupIds={openGroups}
            onOpenGroupIdsChange={setOpenGroups}
            onSectionSelect={setActiveSection}
            searchValue={settingsSearch}
            onSearchValueChange={setSettingsSearch}
            searchPlaceholder="Search settings"
            searchEmptyLabel="No settings matched"
          />

          <SectionWorkspacePanel
            groupLabel={activeGroup.label}
            sectionLabel={activeSectionMeta.label}
            sectionDescription={activeSectionMeta.description}
            badge={selectedSectionBadge}
            secondaryBadge={
              dirtySectionCount > 0
                ? {
                    label: `${dirtySectionCount} unsaved section${dirtySectionCount !== 1 ? "s" : ""}`,
                    variant: "secondary",
                  }
                : null
            }
            actions={
              showSettingsActions ? (
                <>
                  {activeSectionIsDirty ? (
                    <Button
                      type="button"
                      variant="outline"
                      className="whitespace-nowrap"
                      onClick={handleDiscardChanges}
                      disabled={isLoading || isSaving || !isDirty}
                    >
                      Discard changes
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    variant="outline"
                    className="whitespace-nowrap"
                    onClick={handleReset}
                    disabled={isLoading || isSaving || !settings}
                  >
                    Reset to defaults
                  </Button>
                  <Button
                    type="button"
                    className="whitespace-nowrap"
                    onClick={handleSubmit(onSave)}
                    disabled={isLoading || isSaving || !canSave}
                  >
                    {isSaving ? "Saving..." : "Save changes"}
                  </Button>
                </>
              ) : null
            }
            footer={
              showSettingsActions && Object.keys(errors).length > 0 ? (
                <div className="rounded-xl border border-destructive/30 bg-destructive/[0.03] px-4 py-3 text-sm text-destructive">
                  Please fix the highlighted errors before saving.
                </div>
              ) : null
            }
          >
            {activeSectionContent}
          </SectionWorkspacePanel>
        </div>
      </main>
    </FormProvider>
  );
};
